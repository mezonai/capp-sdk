use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime};

use anyhow::{bail, Context, Result};

use crate::commands::build::{build_project, BuildResult};
use crate::manifest::{canonicalize_bundle_path, CappManifest, UiMode};
use crate::mza::{open_mza, MzaReader, OpenMzaOptions};

pub const SANDBOX_CSP: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; connect-src 'none'; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none';";

const EMULATOR_HTML: &str = include_str!("../assets/emulator.html");
const EMULATOR_JS: &str = include_str!("../assets/emulator.js");

const SANDBOX_HTML: &str = r#"<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Mezon Sandbox</title></head>
  <body><script src="/sandbox.js"></script></body>
</html>"#;

const SANDBOX_BOOTSTRAP_JS: &str = r#"
(() => {
  "use strict";
  const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];
  const WASM_PAGE_BYTES = 65536;
  const DEFAULT_MAX_WASM_BYTES = 4 * 1024 * 1024;
  const DEFAULT_MAX_HEAP_BYTES = 32 * 1024 * 1024;
  const MAX_COMMIT_BYTES = 1024 * 1024;
  const MAX_CAP_CALL_BYTES = 2 * 1024 * 1024;
  const MAX_SURFACE2D_BYTES = 256 * 1024;
  const MAX_LOG_BYTES = 4096;
  const MAX_RANDOM_BYTES = 65536;
  const MAX_BRIDGE_CALLS_PER_TICK = 128;
  const MAX_BRIDGE_BYTES_PER_TICK = 8 * 1024 * 1024;
  const MAX_LOGS_PER_TICK = 128;
  const MAX_TIMERS = 64;
  const MAX_DELAY_MS = 3600000;
  const MIN_INTERVAL_MS = 50;

  let expectedHostOrigin = null;
  try {
    const qs = new URLSearchParams(window.location.search);
    const ho = qs.get("hostOrigin");
    if (ho) expectedHostOrigin = new URL(ho).origin;
  } catch {}

  const enc = new TextEncoder();
  const dec = new TextDecoder("utf-8", { fatal: false });
  let wasmExports = null;
  let maxHeapBytes = DEFAULT_MAX_HEAP_BYTES;
  let clockBaseMs = performance.now();
  let bridgeCallsThisTick = 0;
  let bridgeBytesThisTick = 0;
  let logsThisTick = 0;
  let suspended = false;
  let disposed = false;
  const timers = new Map();

  function post(type, payload, transfer) {
    const target = expectedHostOrigin || "*";
    if (transfer && transfer.length > 0) {
      try {
        window.parent.postMessage({ type, payload }, target, transfer);
        return;
      } catch {}
    }
    window.parent.postMessage({ type, payload }, target);
  }

  function resetTickBudgets() {
    bridgeCallsThisTick = 0;
    bridgeBytesThisTick = 0;
    logsThisTick = 0;
  }

  function consumeBridgeBudget(byteLength) {
    if (
      bridgeCallsThisTick >= MAX_BRIDGE_CALLS_PER_TICK ||
      byteLength > MAX_BRIDGE_BYTES_PER_TICK - bridgeBytesThisTick
    ) {
      return false;
    }
    bridgeCallsThisTick += 1;
    bridgeBytesThisTick += byteLength;
    return true;
  }

  function checkMemoryCeiling() {
    if (wasmExports && wasmExports.memory.buffer.byteLength > maxHeapBytes) {
      throw new Error(
        `Wasm linear memory (${wasmExports.memory.buffer.byteLength}B) exceeded ceiling (${maxHeapBytes}B)`
      );
    }
  }

  function readGuestBytes(ptr, len, max) {
    if (!wasmExports || !Number.isInteger(ptr) || !Number.isInteger(len)) return null;
    if (ptr < 0 || len < 0 || len > max) return null;
    if (len === 0) return new Uint8Array(0);
    const buf = wasmExports.memory.buffer;
    if (ptr + len > buf.byteLength) return null;
    return new Uint8Array(buf.slice(ptr, ptr + len));
  }

  function clearAllTimers() {
    for (const t of timers.values()) {
      if (t.repeat) clearInterval(t.handle);
      else clearTimeout(t.handle);
    }
    timers.clear();
  }

  function unmountCurrent() {
    clearAllTimers();
    if (wasmExports && typeof wasmExports.capp_unmount === "function") {
      try { wasmExports.capp_unmount(); } catch {}
    }
    wasmExports = null;
    disposed = true;
  }

  function readUleb32(bytes, end, state) {
    let res = 0;
    let shift = 0;
    while (state.pos < end) {
      const b = bytes[state.pos++];
      if (shift >= 35) throw new Error("Wasm LEB128 overflow");
      res |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return res >>> 0;
      shift += 7;
    }
    throw new Error("Unexpected EOF while parsing Wasm LEB128");
  }

  function encodeUleb32(n) {
    const out = [];
    let v = n >>> 0;
    do {
      let b = v & 0x7f;
      v >>>= 7;
      if (v !== 0) b |= 0x80;
      out.push(b);
    } while (v !== 0);
    return out;
  }

  function validateAndClampWasmBinary(bytes, maxPages) {
    const chunks = [bytes.slice(0, 8)];
    let seenMemory = false;
    const state = { pos: 8 };
    while (state.pos < bytes.byteLength) {
      const secStart = state.pos;
      const secId = bytes[state.pos++];
      const secLen = readUleb32(bytes, bytes.byteLength, state);
      if (secLen > bytes.byteLength - state.pos) {
        throw new Error("Wasm section length exceeds binary size");
      }
      const bodyStart = state.pos;
      const secEnd = bodyStart + secLen;
      if (secId === 8) {
        throw new Error("Wasm start section (section 8) is forbidden; use capp_mount");
      }
      if (secId === 5) {
        if (seenMemory) throw new Error("Duplicate Wasm memory section");
        seenMemory = true;
        const memState = { pos: bodyStart };
        const count = readUleb32(bytes, secEnd, memState);
        if (count > 1) throw new Error("Multiple Wasm memories are not supported");
        const newBody = [...encodeUleb32(count)];
        for (let i = 0; i < count; i++) {
          if (memState.pos >= secEnd) throw new Error("Truncated Wasm memory limits");
          const flags = bytes[memState.pos++];
          if ((flags & ~0x01) !== 0) throw new Error("Unsupported Wasm memory flags");
          const initPages = readUleb32(bytes, secEnd, memState);
          let maxDecl = maxPages;
          if ((flags & 0x01) !== 0) {
            maxDecl = readUleb32(bytes, secEnd, memState);
            if (maxDecl < initPages) throw new Error("Wasm memory max pages < initial pages");
          }
          if (initPages > maxPages) {
            throw new Error(`Wasm initial memory (${initPages} pages) exceeds ceiling (${maxPages} pages)`);
          }
          const clampedMax = Math.min(maxDecl, maxPages);
          newBody.push(0x01, ...encodeUleb32(initPages), ...encodeUleb32(clampedMax));
        }
        chunks.push(new Uint8Array([5, ...encodeUleb32(newBody.length), ...newBody]));
      } else {
        chunks.push(bytes.subarray(secStart, secEnd));
      }
      state.pos = secEnd;
    }
    let total = 0;
    for (const c of chunks) total += c.byteLength;
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    return out;
  }

  function allocAndCopy(bytes) {
    if (bytes.byteLength === 0) return 0;
    const ptr = wasmExports.capp_alloc(bytes.byteLength);
    checkMemoryCeiling();
    const buf = wasmExports.memory.buffer;
    if (!Number.isInteger(ptr) || ptr <= 0 || ptr + bytes.byteLength > buf.byteLength) {
      throw new Error(`capp_alloc returned invalid pointer ${ptr}`);
    }
    new Uint8Array(buf, ptr, bytes.byteLength).set(bytes);
    return ptr;
  }

  function dealloc(ptr, len) {
    if (wasmExports && typeof wasmExports.capp_dealloc === "function" && len > 0) {
      wasmExports.capp_dealloc(ptr, len);
    }
  }

  window.addEventListener("message", async (ev) => {
    if (ev.source !== window.parent) return;
    if (expectedHostOrigin && ev.origin !== expectedHostOrigin) return;
    const data = ev.data;
    if (!data || typeof data.type !== "string") return;

    if (data.type === "mezon:lifecycle") {
      if (data.action === "unmount") {
        unmountCurrent();
      } else if (data.action === "suspend") {
        suspended = true;
      } else if (data.action === "resume") {
        suspended = false;
      }
      return;
    }

    if (data.type === "mezon:wasm-init" && data.wasmBytes) {
      try {
        unmountCurrent();
        disposed = false;
        suspended = false;
        clockBaseMs = performance.now();

        const rawBytes = new Uint8Array(data.wasmBytes);
        maxHeapBytes =
          typeof data.maxHeapBytes === "number" && data.maxHeapBytes > 0
            ? data.maxHeapBytes
            : DEFAULT_MAX_HEAP_BYTES;
        if (rawBytes.byteLength < 8 || rawBytes.byteLength > DEFAULT_MAX_WASM_BYTES) {
          throw new Error(`Invalid Wasm module size (${rawBytes.byteLength} bytes)`);
        }
        for (let i = 0; i < WASM_MAGIC.length; i++) {
          if (rawBytes[i] !== WASM_MAGIC[i]) throw new Error("Missing Core Wasm \\0asm magic header");
        }
        const version = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength).getUint32(4, true);
        if (version !== 1) throw new Error(`Unsupported Core Wasm version: ${version}`);

        const maxPages = Math.max(1, Math.floor(maxHeapBytes / WASM_PAGE_BYTES));
        const clampedBytes = validateAndClampWasmBinary(rawBytes, maxPages);
        const mod = await WebAssembly.compile(clampedBytes);

        for (const imp of WebAssembly.Module.imports(mod)) {
          if (imp.module !== "mezon" || imp.kind === "memory") {
            throw new Error(`Forbidden Wasm import '${imp.module}.${imp.name}'`);
          }
        }

        const inst = await WebAssembly.instantiate(mod, {
          mezon: {
            send_commit: (p, l) => {
              const b = readGuestBytes(p, l, MAX_COMMIT_BYTES);
              if (!b || !consumeBridgeBudget(b.byteLength)) return -1;
              post("mezon:commit", b.buffer, [b.buffer]);
              return 0;
            },
            send_cap_call: (p, l) => {
              const b = readGuestBytes(p, l, MAX_CAP_CALL_BYTES);
              if (!b || !consumeBridgeBudget(b.byteLength)) return -1;
              post("mezon:cap-call", b.buffer, [b.buffer]);
              return 0;
            },
            send_surface_frame: (p, l) => {
              const b = readGuestBytes(p, l, MAX_SURFACE2D_BYTES);
              if (!b || !consumeBridgeBudget(b.byteLength)) return -1;
              post("mezon:surface2d", b.buffer, [b.buffer]);
              return 0;
            },
            log: (lv, p, l) => {
              if (logsThisTick >= MAX_LOGS_PER_TICK) return;
              logsThisTick += 1;
              const b = readGuestBytes(p, l, MAX_LOG_BYTES);
              if (b) post("mezon:log", { level: lv, message: dec.decode(b) });
            },
            schedule_timer: (id, delay, rep) => {
              if (disposed) return 0;
              const tid = id >>> 0;
              const existing = timers.get(tid);
              if (existing) {
                if (existing.repeat) clearInterval(existing.handle);
                else clearTimeout(existing.handle);
              } else if (timers.size >= MAX_TIMERS) {
                return 0;
              }
              const repeat = rep !== 0;
              let clamped = Math.min(Math.max(0, delay | 0), MAX_DELAY_MS);
              if (repeat) clamped = Math.max(clamped, MIN_INTERVAL_MS);
              const fire = () => {
                if (disposed || suspended || !wasmExports) return;
                if (!repeat) timers.delete(tid);
                try {
                  resetTickBudgets();
                  if (typeof wasmExports.capp_on_timer === "function") {
                    wasmExports.capp_on_timer(tid);
                    checkMemoryCeiling();
                  }
                } catch (err) {
                  post("mezon:error", String(err));
                }
              };
              const handle = repeat ? setInterval(fire, clamped) : setTimeout(fire, clamped);
              timers.set(tid, { handle, repeat });
              return 1;
            },
            cancel_timer: (id) => {
              const tid = id >>> 0;
              const t = timers.get(tid);
              if (!t) return;
              if (t.repeat) clearInterval(t.handle);
              else clearTimeout(t.handle);
              timers.delete(tid);
            },
            random_bytes: (p, l) => {
              if (!wasmExports || !Number.isInteger(p) || !Number.isInteger(l)) return -1;
              if (p < 0 || l < 0 || l > MAX_RANDOM_BYTES) return -1;
              if (l === 0) return 0;
              const buf = wasmExports.memory.buffer;
              if (p + l > buf.byteLength) return -1;
              crypto.getRandomValues(new Uint8Array(buf, p, l));
              return l;
            },
            now_ms: () => BigInt(Math.floor(performance.now() - clockBaseMs)),
          },
        });

        const exports = inst.exports;
        if (!(exports.memory instanceof WebAssembly.Memory)) {
          throw new Error("Wasm module missing exported 'memory'");
        }
        if (exports.memory.buffer.byteLength > maxHeapBytes) {
          throw new Error("Wasm initial memory exceeds maxHeapBytes ceiling");
        }
        if (typeof exports.capp_alloc !== "function") {
          throw new Error("Wasm module missing required export 'capp_alloc'");
        }
        if (typeof exports.capp_mount !== "function") {
          throw new Error("Wasm module missing required export 'capp_mount'");
        }
        if (typeof exports.capp_on_host_message !== "function") {
          throw new Error("Wasm module missing required export 'capp_on_host_message'");
        }

        wasmExports = exports;
        resetTickBudgets();
        const cfgBytes = enc.encode(JSON.stringify(data.config || {}));
        const ptr = allocAndCopy(cfgBytes);
        try {
          wasmExports.capp_mount(ptr, cfgBytes.byteLength);
          checkMemoryCeiling();
        } finally {
          dealloc(ptr, cfgBytes.byteLength);
        }
        post("mezon:ready", { ok: true });
      } catch (err) {
        post("mezon:error", err instanceof Error ? err.message : String(err));
      }
      return;
    }

    if (data.type === "mezon:host-msg" && wasmExports && !disposed && data.bytes) {
      try {
        resetTickBudgets();
        const bytes = new Uint8Array(data.bytes);
        const ptr = allocAndCopy(bytes);
        try {
          wasmExports.capp_on_host_message(ptr, bytes.byteLength);
          checkMemoryCeiling();
        } finally {
          dealloc(ptr, bytes.byteLength);
        }
      } catch (err) {
        post("mezon:error", err instanceof Error ? err.message : String(err));
      }
    }
  });

  post("mezon:sandbox-ready", { ok: true });
})();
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

fn html_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode_strict(input: &str) -> Result<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                bail!("Truncated percent-encoding in asset path");
            }
            let hi = hex_val(bytes[i + 1]).context("Invalid percent-encoding")?;
            let lo = hex_val(bytes[i + 2]).context("Invalid percent-encoding")?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).context("Invalid UTF-8 in asset path")
}

fn mime_type_for_path(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".json") {
        "application/json; charset=utf-8"
    } else if lower.ends_with(".wasm") {
        "application/wasm"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".txt") {
        "text/plain; charset=utf-8"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".mp3") {
        "audio/mpeg"
    } else if lower.ends_with(".wav") {
        "audio/wav"
    } else {
        "application/octet-stream"
    }
}

struct CachedBuild {
    fingerprint: (u64, Option<SystemTime>),
    result: BuildResult,
}

struct CachedMza {
    fingerprint: (u64, Option<SystemTime>),
    bytes: Vec<u8>,
    reader: Arc<MzaReader>,
}

enum DevSource {
    Project {
        dir: PathBuf,
        cache: Mutex<CachedBuild>,
    },
    Mza {
        path: PathBuf,
        cache: Mutex<CachedMza>,
    },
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

fn file_fingerprint(path: &Path) -> (u64, Option<SystemTime>) {
    match fs::metadata(path) {
        Ok(meta) => (meta.len(), meta.modified().ok()),
        Err(_) => (0, None),
    }
}

fn open_mza_dev(bytes: &[u8]) -> Result<MzaReader> {
    open_mza(
        bytes,
        &OpenMzaOptions {
            require_developer_sig: false,
            require_registry_sig: false,
            ..Default::default()
        },
    )
}

impl DevSource {
    fn from_path(target: &Path) -> Result<(Self, CappManifest)> {
        let canon = fs::canonicalize(target)
            .with_context(|| format!("Missing project directory or .mza file: {}", target.display()))?;
        let is_mza = canon.is_file()
            && canon
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("mza"));
        if is_mza {
            let bytes = fs::read(&canon)
                .with_context(|| format!("Failed to read .mza file: {}", canon.display()))?;
            let reader = Arc::new(open_mza_dev(&bytes)?);
            let manifest = reader.manifest.clone();
            let fp = file_fingerprint(&canon);
            Ok((
                DevSource::Mza {
                    path: canon,
                    cache: Mutex::new(CachedMza {
                        fingerprint: fp,
                        bytes,
                        reader,
                    }),
                },
                manifest,
            ))
        } else if canon.is_dir() {
            let initial_build = build_project(&canon, None)?;
            let manifest = initial_build.manifest.clone();
            let initial_fp = project_fingerprint(&canon, Some(&manifest.entry));
            Ok((
                DevSource::Project {
                    dir: canon,
                    cache: Mutex::new(CachedBuild {
                        fingerprint: initial_fp,
                        result: initial_build,
                    }),
                },
                manifest,
            ))
        } else {
            bail!("Target must be a project directory or .mza bundle: {}", canon.display());
        }
    }

    fn get_build(dir: &Path, cache: &Mutex<CachedBuild>) -> Result<BuildResult> {
        let mut guard = cache.lock().unwrap();
        let fp = project_fingerprint(dir, Some(&guard.result.manifest.entry));
        if fp != guard.fingerprint {
            let fresh = build_project(dir, None)?;
            guard.fingerprint = project_fingerprint(dir, Some(&fresh.manifest.entry));
            guard.result = fresh;
        }
        Ok(guard.result.clone())
    }

    fn get_mza(path: &Path, cache: &Mutex<CachedMza>) -> Result<(Vec<u8>, Arc<MzaReader>)> {
        let mut guard = cache.lock().unwrap();
        let fp = file_fingerprint(path);
        if fp != guard.fingerprint {
            let bytes = fs::read(path)
                .with_context(|| format!("Failed to reload .mza file: {}", path.display()))?;
            let reader = Arc::new(open_mza_dev(&bytes)?);
            guard.fingerprint = fp;
            guard.bytes = bytes;
            guard.reader = reader;
        }
        Ok((guard.bytes.clone(), Arc::clone(&guard.reader)))
    }

    fn manifest(&self) -> Result<CappManifest> {
        match self {
            DevSource::Project { dir, cache } => Ok(Self::get_build(dir, cache)?.manifest),
            DevSource::Mza { path, cache } => Ok(Self::get_mza(path, cache)?.1.manifest.clone()),
        }
    }

    fn mza_bytes(&self) -> Result<Vec<u8>> {
        match self {
            DevSource::Project { dir, cache } => Ok(Self::get_build(dir, cache)?.mza_bytes),
            DevSource::Mza { path, cache } => Ok(Self::get_mza(path, cache)?.0),
        }
    }

    fn wasm_bytes(&self) -> Result<Option<Vec<u8>>> {
        match self {
            DevSource::Project { dir, cache } => {
                let build = Self::get_build(dir, cache)?;
                if build.manifest.ui_mode == UiMode::Webview {
                    return Ok(None);
                }
                Ok(Some(fs::read(&build.entry_path)?))
            }
            DevSource::Mza { path, cache } => {
                let (_, reader) = Self::get_mza(path, cache)?;
                if reader.manifest.ui_mode == UiMode::Webview {
                    return Ok(None);
                }
                Ok(Some(reader.read_file(&reader.manifest.entry)?))
            }
        }
    }

    fn webview_html(&self) -> Result<Option<Vec<u8>>> {
        match self {
            DevSource::Project { dir, cache } => {
                let build = Self::get_build(dir, cache)?;
                if build.manifest.ui_mode != UiMode::Webview {
                    return Ok(None);
                }
                Ok(Some(fs::read(&build.entry_path)?))
            }
            DevSource::Mza { path, cache } => {
                let (_, reader) = Self::get_mza(path, cache)?;
                if reader.manifest.ui_mode != UiMode::Webview {
                    return Ok(None);
                }
                Ok(Some(reader.read_file(&reader.manifest.entry)?))
            }
        }
    }

    fn read_asset(&self, canon_asset_path: &str) -> Result<Option<Vec<u8>>> {
        match self {
            DevSource::Project { dir, .. } => {
                let assets_root = dir.join("assets");
                let Ok(canon_root) = fs::canonicalize(&assets_root) else {
                    return Ok(None);
                };
                let candidate = dir.join(canon_asset_path);
                let Ok(canon_file) = fs::canonicalize(&candidate) else {
                    return Ok(None);
                };
                if !canon_file.starts_with(&canon_root) || !canon_file.is_file() {
                    return Ok(None);
                }
                Ok(Some(fs::read(&canon_file)?))
            }
            DevSource::Mza { path, cache } => {
                let (_, reader) = Self::get_mza(path, cache)?;
                if !reader.has_file(canon_asset_path)? {
                    return Ok(None);
                }
                Ok(Some(reader.read_file(canon_asset_path)?))
            }
        }
    }
}

pub fn start_dev_server(
    project_or_mza: &Path,
    host_port: u16,
    sandbox_port: u16,
) -> Result<DevServerHandle> {
    let (source, initial_manifest) = DevSource::from_path(project_or_mza)?;
    let initial_id = html_escape(&initial_manifest.id);
    let initial_version = html_escape(&initial_manifest.version);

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
    let host_sandbox_url = html_escape(&sandbox_url);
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
            let headers = [
                ("Access-Control-Allow-Origin", "*"),
                ("X-Content-Type-Options", "nosniff"),
            ];
            match path.as_str() {
                "/" | "/index.html" => {
                    let html = EMULATOR_HTML
                        .replace("__APP_ID__", &initial_id)
                        .replace("__APP_VERSION__", &initial_version)
                        .replace("__SANDBOX_URL__", &host_sandbox_url);
                    write_response(
                        &mut stream,
                        "200 OK",
                        "text/html; charset=utf-8",
                        &headers,
                        html.as_bytes(),
                    );
                }
                "/emulator.js" => {
                    write_response(
                        &mut stream,
                        "200 OK",
                        "application/javascript; charset=utf-8",
                        &headers,
                        EMULATOR_JS.as_bytes(),
                    );
                }
                "/app.wasm" => match source.wasm_bytes() {
                    Ok(Some(bytes)) => {
                        write_response(&mut stream, "200 OK", "application/wasm", &headers, &bytes);
                    }
                    Ok(None) => {
                        write_response(
                            &mut stream,
                            "404 Not Found",
                            "text/plain; charset=utf-8",
                            &headers,
                            b"WebView apps do not expose /app.wasm",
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
                "/app.mza" => match source.mza_bytes() {
                    Ok(bytes) => {
                        write_response(
                            &mut stream,
                            "200 OK",
                            "application/vnd.mezon.capp",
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
                "/manifest.json" => match source
                    .manifest()
                    .and_then(|m| serde_json::to_vec_pretty(&m).map_err(anyhow::Error::from))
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
                "/webview" => match source.webview_html() {
                    Ok(Some(bytes)) => {
                        let wv_headers = [
                            ("Access-Control-Allow-Origin", "*"),
                            ("X-Content-Type-Options", "nosniff"),
                            ("Content-Security-Policy", "sandbox allow-scripts"),
                        ];
                        write_response(
                            &mut stream,
                            "200 OK",
                            "text/html; charset=utf-8",
                            &wv_headers,
                            &bytes,
                        );
                    }
                    Ok(None) => {
                        write_response(
                            &mut stream,
                            "404 Not Found",
                            "text/plain; charset=utf-8",
                            &headers,
                            b"Not a webview app",
                        );
                    }
                    Err(err) => {
                        let msg = format!("Failed to read webview entry: {err}");
                        write_response(
                            &mut stream,
                            "500 Internal Server Error",
                            "text/plain; charset=utf-8",
                            &headers,
                            msg.as_bytes(),
                        );
                    }
                },
                p if p.starts_with("/assets/") => {
                    let raw_rel = &p["/assets/".len()..];
                    let decoded = match percent_decode_strict(raw_rel) {
                        Ok(d) => d,
                        Err(_) => {
                            write_response(
                                &mut stream,
                                "400 Bad Request",
                                "text/plain; charset=utf-8",
                                &headers,
                                b"Invalid asset path encoding",
                            );
                            continue;
                        }
                    };
                    let canon = match canonicalize_bundle_path(&format!("assets/{decoded}")) {
                        Ok(c) => c,
                        Err(_) => {
                            write_response(
                                &mut stream,
                                "400 Bad Request",
                                "text/plain; charset=utf-8",
                                &headers,
                                b"Invalid asset path",
                            );
                            continue;
                        }
                    };
                    match source.read_asset(&canon) {
                        Ok(Some(bytes)) => {
                            let mime = mime_type_for_path(&canon);
                            let asset_headers = [
                                ("Access-Control-Allow-Origin", "*"),
                                ("X-Content-Type-Options", "nosniff"),
                                ("Content-Security-Policy", "sandbox"),
                            ];
                            write_response(&mut stream, "200 OK", mime, &asset_headers, &bytes);
                        }
                        Ok(None) => {
                            write_response(
                                &mut stream,
                                "404 Not Found",
                                "text/plain; charset=utf-8",
                                &headers,
                                b"Asset not found",
                            );
                        }
                        Err(err) => {
                            let msg = format!("Asset error: {err}");
                            write_response(
                                &mut stream,
                                "500 Internal Server Error",
                                "text/plain; charset=utf-8",
                                &headers,
                                msg.as_bytes(),
                            );
                        }
                    }
                }
                _ => {
                    write_response(
                        &mut stream,
                        "404 Not Found",
                        "text/plain; charset=utf-8",
                        &headers,
                        b"Not found",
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
