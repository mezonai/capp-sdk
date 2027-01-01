use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result};

use crate::commands::build::{build_project, BuildResult};

pub const SANDBOX_CSP: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; connect-src 'none'; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none';";

const SANDBOX_HTML: &str = r#"<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Mezon Sandbox</title></head>
  <body><script src="/sandbox.js"></script></body>
</html>"#;

const SANDBOX_BOOTSTRAP_JS: &str = r#"
let expectedHostOrigin = null;
let wasmExports = null;
let clockMs = 0;
try {
  const qs = new URLSearchParams(window.location.search);
  const ho = qs.get("hostOrigin");
  if (ho) expectedHostOrigin = new URL(ho).origin;
} catch {}
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: false });
const timers = new Map();
function post(type, payload) {
  window.parent.postMessage({ type, payload }, expectedHostOrigin || "*");
}
function readBytes(ptr, len, max) {
  if (ptr < 0 || len < 0 || len > max) return null;
  if (len === 0) return new Uint8Array(0);
  const buf = wasmExports.memory.buffer;
  if (ptr + len > buf.byteLength) return null;
  return new Uint8Array(buf.slice(ptr, ptr + len));
}
window.addEventListener("message", async (ev) => {
  if (ev.source !== window.parent) return;
  if (expectedHostOrigin && ev.origin !== expectedHostOrigin) return;
  const data = ev.data;
  if (!data) return;
  if (data.type === "mezon:wasm-init" && data.wasmBytes) {
    try {
      const mod = await WebAssembly.compile(new Uint8Array(data.wasmBytes));
      for (const imp of WebAssembly.Module.imports(mod)) {
        if (imp.module !== "mezon") throw new Error("Forbidden import module: " + imp.module);
      }
      const inst = await WebAssembly.instantiate(mod, {
        mezon: {
          send_commit: (p, l) => { const b = readBytes(p, l, 1048576); if (!b) return -1; post("mezon:commit", b); return 0; },
          send_cap_call: (p, l) => { const b = readBytes(p, l, 2097152); if (!b) return -1; post("mezon:cap-call", b); return 0; },
          send_surface_frame: (p, l) => { const b = readBytes(p, l, 262144); if (!b) return -1; post("mezon:surface2d", b); return 0; },
          log: (lv, p, l) => { const b = readBytes(p, l, 4096); if (b) post("mezon:log", { level: lv, message: dec.decode(b) }); },
          schedule_timer: (id, delay, rep) => {
            const d = rep ? Math.max(50, delay) : Math.max(0, delay);
            const h = rep
              ? setInterval(() => wasmExports.capp_on_timer && wasmExports.capp_on_timer(id), d)
              : setTimeout(() => { timers.delete(id); wasmExports.capp_on_timer && wasmExports.capp_on_timer(id); }, d);
            timers.set(id, { h, rep });
            return 1;
          },
          cancel_timer: (id) => {
            const t = timers.get(id);
            if (t) { t.rep ? clearInterval(t.h) : clearTimeout(t.h); timers.delete(id); }
          },
          random_bytes: (p, l) => {
            if (p < 0 || l < 0 || l > 65536) return -1;
            const view = new Uint8Array(wasmExports.memory.buffer, p, l);
            crypto.getRandomValues(view);
            return l;
          },
          now_ms: () => BigInt(Math.floor(performance.now() - clockMs)),
        },
      });
      wasmExports = inst.exports;
      const cfgBytes = enc.encode(JSON.stringify(data.config || {}));
      const ptr = wasmExports.capp_alloc(cfgBytes.byteLength);
      new Uint8Array(wasmExports.memory.buffer, ptr, cfgBytes.byteLength).set(cfgBytes);
      wasmExports.capp_mount(ptr, cfgBytes.byteLength);
      if (wasmExports.capp_dealloc) wasmExports.capp_dealloc(ptr, cfgBytes.byteLength);
      post("mezon:ready", { ok: true });
    } catch (err) {
      post("mezon:error", String(err));
    }
    return;
  }
  if (data.type === "mezon:host-msg" && wasmExports && data.bytes) {
    const bytes = new Uint8Array(data.bytes);
    const ptr = wasmExports.capp_alloc(bytes.byteLength);
    new Uint8Array(wasmExports.memory.buffer, ptr, bytes.byteLength).set(bytes);
    wasmExports.capp_on_host_message(ptr, bytes.byteLength);
    if (wasmExports.capp_dealloc) wasmExports.capp_dealloc(ptr, bytes.byteLength);
  }
});
"#;

pub struct DevServerHandle {
    pub host_url: String,
    pub sandbox_url: String,
    host_addr: SocketAddr,
    sandbox_addr: SocketAddr,
    shutdown: Arc<AtomicBool>,
    host_thread: Option<JoinHandle<()>>,
    sandbox_thread: Option<JoinHandle<()>>,
}

impl DevServerHandle {
    pub fn close(mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.host_addr);
        let _ = TcpStream::connect(self.sandbox_addr);
        if let Some(t) = self.host_thread.take() {
            let _ = t.join();
        }
        if let Some(t) = self.sandbox_thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for DevServerHandle {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.host_addr);
        let _ = TcpStream::connect(self.sandbox_addr);
        if let Some(t) = self.host_thread.take() {
            let _ = t.join();
        }
        if let Some(t) = self.sandbox_thread.take() {
            let _ = t.join();
        }
    }
}

fn read_http_path(stream: &mut TcpStream) -> Option<String> {
    let mut buf = [0u8; 4096];
    let mut total = 0usize;
    loop {
        match stream.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(n) => {
                total += n;
                if buf[..total].windows(4).any(|w| w == b"\r\n\r\n") || total == buf.len() {
                    break;
                }
            }
            Err(_) => return None,
        }
    }
    let text = std::str::from_utf8(&buf[..total]).ok()?;
    let line = text.lines().next()?;
    let target = line.split_whitespace().nth(1)?;
    let path = target.split('?').next().unwrap_or("/");
    Some(path.to_owned())
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    extra_headers: &[(&str, &str)],
    body: &[u8],
) {
    let mut head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

struct CachedBuild {
    fingerprint: (u64, Option<SystemTime>),
    result: BuildResult,
}

fn dir_fingerprint(path: &Path, count: &mut u64, max_mtime: &mut Option<SystemTime>) {
    let Ok(meta) = fs::metadata(path) else {
        return;
    };
    if meta.is_file() {
        *count += 1;
        if let Ok(mt) = meta.modified() {
            if max_mtime.is_none_or(|prev| mt > prev) {
                *max_mtime = Some(mt);
            }
        }
        return;
    }
    if meta.is_dir() {
        let Ok(entries) = fs::read_dir(path) else {
            return;
        };
        for ent in entries.flatten() {
            dir_fingerprint(&ent.path(), count, max_mtime);
        }
    }
}

fn project_fingerprint(project_dir: &Path, entry_rel: Option<&str>) -> (u64, Option<SystemTime>) {
    let mut count = 0u64;
    let mut max_mtime = None;
    for rel in ["mezon.app.json", "Cargo.toml", "src", "assets"] {
        dir_fingerprint(&project_dir.join(rel), &mut count, &mut max_mtime);
    }
    if let Some(entry) = entry_rel {
        if !project_dir.join("Cargo.toml").is_file()
            && !project_dir.join("src/app.c").is_file()
            && !project_dir.join("src/app.cpp").is_file()
            && !project_dir.join("src/app.cc").is_file()
        {
            dir_fingerprint(&project_dir.join(entry), &mut count, &mut max_mtime);
        }
    }
    (count, max_mtime)
}

fn get_or_rebuild(
    project_dir: &Path,
    cache: &Mutex<CachedBuild>,
) -> Result<BuildResult> {
    let mut guard = cache.lock().unwrap();
    let fp = project_fingerprint(project_dir, Some(&guard.result.manifest.entry));
    if fp != guard.fingerprint {
        let fresh = build_project(project_dir, None)?;
        guard.fingerprint = project_fingerprint(project_dir, Some(&fresh.manifest.entry));
        guard.result = fresh;
    }
    Ok(guard.result.clone())
}

pub fn start_dev_server(
    project_dir: &Path,
    host_port: u16,
    sandbox_port: u16,
) -> Result<DevServerHandle> {
    let project_dir = fs::canonicalize(project_dir)
        .with_context(|| format!("Missing project directory: {}", project_dir.display()))?;
    let initial_build = build_project(&project_dir, None)?;
    let initial_id = initial_build.manifest.id.clone();
    let initial_version = initial_build.manifest.version.clone();
    let initial_fp = project_fingerprint(&project_dir, Some(&initial_build.manifest.entry));
    let build_cache = Arc::new(Mutex::new(CachedBuild {
        fingerprint: initial_fp,
        result: initial_build,
    }));

    let sandbox_listener = TcpListener::bind(("127.0.0.1", sandbox_port))
        .with_context(|| format!("Failed to bind sandbox port {sandbox_port}"))?;
    let sandbox_addr = sandbox_listener.local_addr()?;
    let sandbox_url = format!("http://127.0.0.1:{}", sandbox_addr.port());

    let host_listener = TcpListener::bind(("127.0.0.1", host_port))
        .with_context(|| format!("Failed to bind host port {host_port}"))?;
    let host_addr = host_listener.local_addr()?;
    let host_url = format!("http://127.0.0.1:{}", host_addr.port());

    let shutdown = Arc::new(AtomicBool::new(false));

    let sb_shutdown = Arc::clone(&shutdown);
    let sandbox_thread = thread::spawn(move || {
        for incoming in sandbox_listener.incoming() {
            if sb_shutdown.load(Ordering::SeqCst) {
                break;
            }
            let Ok(mut stream) = incoming else {
                continue;
            };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
            let path = read_http_path(&mut stream).unwrap_or_else(|| "/".to_owned());
            let headers = [
                ("Content-Security-Policy", SANDBOX_CSP),
                ("X-Content-Type-Options", "nosniff"),
            ];
            if path == "/sandbox.js" {
                write_response(
                    &mut stream,
                    "200 OK",
                    "application/javascript; charset=utf-8",
                    &headers,
                    SANDBOX_BOOTSTRAP_JS.as_bytes(),
                );
            } else {
                write_response(
                    &mut stream,
                    "200 OK",
                    "text/html; charset=utf-8",
                    &headers,
                    SANDBOX_HTML.as_bytes(),
                );
            }
        }
    });

    let host_shutdown = Arc::clone(&shutdown);
    let host_sandbox_url = sandbox_url.clone();
    let host_thread = thread::spawn(move || {
        for incoming in host_listener.incoming() {
            if host_shutdown.load(Ordering::SeqCst) {
                break;
            }
            let Ok(mut stream) = incoming else {
                continue;
            };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));
            let path = read_http_path(&mut stream).unwrap_or_else(|| "/".to_owned());
            let headers = [("Access-Control-Allow-Origin", "*")];
            match path.as_str() {
                "/app.wasm" => match get_or_rebuild(&project_dir, &build_cache)
                    .and_then(|b| fs::read(&b.entry_path).map_err(anyhow::Error::from))
                {
                    Ok(bytes) => {
                        write_response(&mut stream, "200 OK", "application/wasm", &headers, &bytes);
                    }
                    Err(err) => {
                        let msg = format!("Build failed: {err}");
                        write_response(
                            &mut stream,
                            "500 Internal Server Error",
                            "text/plain; charset=utf-8",
                            &headers,
                            msg.as_bytes(),
                        );
                    }
                },
                "/app.mza" => match get_or_rebuild(&project_dir, &build_cache) {
                    Ok(b) => {
                        write_response(
                            &mut stream,
                            "200 OK",
                            "application/vnd.mezon.capp",
                            &headers,
                            &b.mza_bytes,
                        );
                    }
                    Err(err) => {
                        let msg = format!("Build failed: {err}");
                        write_response(
                            &mut stream,
                            "500 Internal Server Error",
                            "text/plain; charset=utf-8",
                            &headers,
                            msg.as_bytes(),
                        );
                    }
                },
                "/manifest.json" => match get_or_rebuild(&project_dir, &build_cache)
                    .and_then(|b| serde_json::to_vec_pretty(&b.manifest).map_err(anyhow::Error::from))
                {
                    Ok(bytes) => {
                        write_response(
                            &mut stream,
                            "200 OK",
                            "application/json; charset=utf-8",
                            &headers,
                            &bytes,
                        );
                    }
                    Err(err) => {
                        let msg = format!("Build failed: {err}");
                        write_response(
                            &mut stream,
                            "500 Internal Server Error",
                            "text/plain; charset=utf-8",
                            &headers,
                            msg.as_bytes(),
                        );
                    }
                },
                _ => {
                    let html = format!(
                        r#"<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Mezon Wasm Dev Simulator — {initial_id}</title></head>
  <body>
    <h1>Mezon Wasm Dev Simulator ({initial_id}@{initial_version})</h1>
    <div>
      <label>Viewport: <select id="vp"><option>regular</option><option>compact</option></select></label>
      <label>Theme: <select id="theme"><option>light</option><option>dark</option><option>high-contrast</option></select></label>
      <label>Dir: <select id="dir"><option>ltr</option><option>rtl</option></select></label>
      <label>Bridge Latency (ms): <input id="lat" type="number" value="0" min="0" max="500" /></label>
    </div>
    <iframe id="sandbox" sandbox="allow-scripts" src="{host_sandbox_url}/" style="display:none"></iframe>
    <div id="mount"></div>
    <pre id="inspector">Retained Tree &amp; Wire Patch Inspector ready (Wasm guest: /app.wasm)</pre>
  </body>
</html>"#
                    );
                    write_response(
                        &mut stream,
                        "200 OK",
                        "text/html; charset=utf-8",
                        &headers,
                        html.as_bytes(),
                    );
                }
            }
        }
    });

    Ok(DevServerHandle {
        host_url,
        sandbox_url,
        host_addr,
        sandbox_addr,
        shutdown,
        host_thread: Some(host_thread),
        sandbox_thread: Some(sandbox_thread),
    })
}
