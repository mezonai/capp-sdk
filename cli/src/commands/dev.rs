use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use sha2::{Digest, Sha256};

use crate::commands::build::{build_project, BuildResult};
use crate::commands::init::strip_windows_verbatim_prefix;
use crate::manifest::{canonicalize_bundle_path, CappManifest};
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

#[derive(Debug, Clone, Default)]
pub struct DevServerConfig {
    pub app_token: Option<String>,
    pub web_app_data: Option<String>,
    pub default_user_id: Option<String>,
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        let h = Sha256::digest(key);
        k[..32].copy_from_slice(&h);
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(data);
    let inner_digest = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_digest);
    let out = outer.finalize();
    let mut res = [0u8; 32];
    res.copy_from_slice(&out);
    res
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn encode_go_query(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        let unreserved = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')');
        if unreserved {
            out.push(b as char);
        } else if b == b' ' {
            out.push('+');
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
    }
    out
}

fn percent_decode_form(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
            out.push(bytes[i]);
            i += 1;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_query_params(query: Option<&str>) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let Some(q) = query else {
        return map;
    };
    for part in q.split('&') {
        if part.is_empty() {
            continue;
        }
        let (k, v) = match part.split_once('=') {
            Some((k, v)) => (k, v),
            None => (part, ""),
        };
        map.insert(percent_decode_form(k), percent_decode_form(v));
    }
    map
}

pub fn generate_mezon_web_app_data(
    app_token: &str,
    user_id: &str,
    username: &str,
    display_name: &str,
    auth_date: Option<u64>,
    query_id: Option<&str>,
) -> String {
    let now_sec = auth_date.unwrap_or_else(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    });
    let auth_date_str = now_sec.to_string();
    let qid = match query_id {
        Some(q) if !q.is_empty() => q.to_owned(),
        _ => {
            let mut rnd = [0u8; 8];
            let _ = getrandom::getrandom(&mut rnd);
            hex::encode(rnd)
        }
    };
    let user_json = format!(
        r#"{{"id":{},"username":{},"avatar_url":"","display_name":{}}}"#,
        serde_json::to_string(user_id).unwrap_or_else(|_| "\"\"".to_owned()),
        serde_json::to_string(username).unwrap_or_else(|_| "\"\"".to_owned()),
        serde_json::to_string(display_name).unwrap_or_else(|_| "\"\"".to_owned()),
    );

    let sig_key = hmac_sha256(app_token.as_bytes(), b"WebAppSignature");
    let sig_hex = hex::encode(hmac_sha256(&sig_key, auth_date_str.as_bytes()));
    let signature = base64_encode(sig_hex.as_bytes());

    let str_web_app_data = format!(
        "query_id={}&user={}&auth_date={}&signature={}",
        encode_go_query(&qid),
        encode_go_query(&user_json),
        auth_date_str,
        encode_go_query(&signature),
    );
    let data_key = hmac_sha256(app_token.as_bytes(), b"WebAppData");
    let hash = hex::encode(hmac_sha256(&data_key, str_web_app_data.as_bytes()));
    format!("{str_web_app_data}&hash={hash}")
}

fn parse_web_app_data_assertion(
    raw: &str,
    fallback_id: &str,
    fallback_display: &str,
) -> serde_json::Value {
    let params = parse_query_params(Some(raw));
    let query_id = params.get("query_id").cloned().unwrap_or_default();
    let auth_date = params
        .get("auth_date")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    let mut uid = String::new();
    let mut username = String::new();
    let mut display_name = String::new();
    let mut avatar_url = String::new();
    if let Some(user_str) = params.get("user") {
        if let Ok(u) = serde_json::from_str::<serde_json::Value>(user_str) {
            if let Some(v) = u.get("id") {
                if let Some(s) = v.as_str() {
                    uid = s.to_owned();
                } else if let Some(n) = v.as_i64() {
                    uid = n.to_string();
                }
            }
            if let Some(s) = u.get("username").and_then(|v| v.as_str()) {
                username = s.to_owned();
            }
            if let Some(s) = u
                .get("display_name")
                .or_else(|| u.get("displayName"))
                .and_then(|v| v.as_str())
            {
                display_name = s.to_owned();
            }
            if let Some(s) = u
                .get("avatar_url")
                .or_else(|| u.get("avatarUrl"))
                .and_then(|v| v.as_str())
            {
                avatar_url = s.to_owned();
            }
        }
    }
    if uid.is_empty() {
        uid = fallback_id.to_owned();
    }
    if username.is_empty() {
        username = uid.clone();
    }
    if display_name.is_empty() {
        display_name = if !fallback_display.is_empty() {
            fallback_display.to_owned()
        } else {
            username.clone()
        };
    }
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let expires_at_ms = if auth_date > 0 {
        auth_date * 1000 + 240_000
    } else {
        now_ms + 240_000
    };
    let mut user_obj = serde_json::json!({
        "id": uid,
        "username": username,
        "displayName": display_name,
    });
    if !avatar_url.is_empty() {
        user_obj["avatarUrl"] = serde_json::Value::String(avatar_url);
    }
    serde_json::json!({
        "webAppData": raw,
        "queryId": query_id,
        "authDate": auth_date,
        "expiresAtMs": expires_at_ms,
        "user": user_obj,
    })
}

struct HttpRequest {
    path: String,
    query: Option<String>,
    host: Option<String>,
    origin: Option<String>,
    sec_fetch_site: Option<String>,
}

fn read_http_request(stream: &mut TcpStream) -> Option<HttpRequest> {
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
    let mut lines = text.split("\r\n");
    let line = lines.next()?;
    let target = line.split_whitespace().nth(1)?;
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p.to_owned(), Some(q.to_owned())),
        None => (target.to_owned(), None),
    };
    let mut host = None;
    let mut origin = None;
    let mut sec_fetch_site = None;
    for hdr in lines {
        if hdr.is_empty() {
            break;
        }
        if let Some((k, v)) = hdr.split_once(':') {
            let k_low = k.trim().to_ascii_lowercase();
            let val = v.trim().to_owned();
            if k_low == "host" {
                host = Some(val);
            } else if k_low == "origin" {
                origin = Some(val);
            } else if k_low == "sec-fetch-site" {
                sec_fetch_site = Some(val.to_ascii_lowercase());
            }
        }
    }
    Some(HttpRequest {
        path,
        query,
        host,
        origin,
        sec_fetch_site,
    })
}

fn extract_host_only(host_port: &str) -> &str {
    let s = host_port.trim();
    if let Some(rest) = s.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            return &s[..end + 2];
        }
        return s;
    }
    match s.rsplit_once(':') {
        Some((h, port)) if port.chars().all(|c| c.is_ascii_digit()) && !port.is_empty() => h,
        _ => s,
    }
}

fn is_loopback_hostname(host: &str) -> bool {
    let h = host.trim().to_ascii_lowercase();
    h == "127.0.0.1" || h == "localhost" || h == "[::1]"
}

fn is_allowed_emu_api_request(req: &HttpRequest) -> bool {
    let Some(host_hdr) = req.host.as_deref() else {
        return false;
    };
    if !is_loopback_hostname(extract_host_only(host_hdr)) {
        return false;
    }
    if let Some(sfs) = req.sec_fetch_site.as_deref() {
        if sfs != "same-origin" && sfs != "none" {
            return false;
        }
    }
    if let Some(origin) = req.origin.as_deref() {
        let rest = origin
            .strip_prefix("http://")
            .or_else(|| origin.strip_prefix("https://"));
        let Some(authority) = rest.map(|r| r.split(['/', '?', '#']).next().unwrap_or("")) else {
            return false;
        };
        if authority.contains('@') || !is_loopback_hostname(extract_host_only(authority)) {
            return false;
        }
    }
    true
}

fn read_http_path(stream: &mut TcpStream) -> Option<String> {
    read_http_request(stream).map(|r| r.path)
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
        let canon = strip_windows_verbatim_prefix(
            fs::canonicalize(target)
                .with_context(|| format!("Missing project directory or .mza file: {}", target.display()))?,
        );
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

    fn wasm_bytes(&self) -> Result<Vec<u8>> {
        match self {
            DevSource::Project { dir, cache } => {
                let build = Self::get_build(dir, cache)?;
                Ok(fs::read(&build.entry_path)?)
            }
            DevSource::Mza { path, cache } => {
                let (_, reader) = Self::get_mza(path, cache)?;
                reader.read_file(&reader.manifest.entry)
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
    start_dev_server_with_config(project_or_mza, host_port, sandbox_port, DevServerConfig::default())
}

pub fn start_dev_server_with_config(
    project_or_mza: &Path,
    host_port: u16,
    sandbox_port: u16,
    config: DevServerConfig,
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
    let host_config = config.clone();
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
            let req = read_http_request(&mut stream).unwrap_or(HttpRequest {
                path: "/".to_owned(),
                query: None,
                host: None,
                origin: None,
                sec_fetch_site: None,
            });
            let path = req.path.clone();
            let query = req.query.clone();
            let headers = [
                ("Access-Control-Allow-Origin", "*"),
                ("X-Content-Type-Options", "nosniff"),
            ];
            match path.as_str() {
                "/api/host-session" => {
                    if !is_allowed_emu_api_request(&req) {
                        let auth_headers = [
                            ("Cache-Control", "no-store"),
                            ("X-Content-Type-Options", "nosniff"),
                        ];
                        write_response(
                            &mut stream,
                            "403 Forbidden",
                            "application/json; charset=utf-8",
                            &auth_headers,
                            br#"{"error":"Forbidden cross-origin or non-loopback request"}"#,
                        );
                        continue;
                    }
                    let qp = parse_query_params(query.as_deref());
                    let fallback_uid = host_config
                        .default_user_id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("user_alice");
                    let req_uid = qp
                        .get("userId")
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                        .unwrap_or(fallback_uid);
                    let req_username = qp
                        .get("username")
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                        .unwrap_or(req_uid);
                    let req_display = qp
                        .get("displayName")
                        .map(|s| s.trim())
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Alice");

                    let static_wad = host_config
                        .web_app_data
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let app_token = host_config
                        .app_token
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty());

                    let payload = if let Some(raw_wad) = static_wad {
                        let mut v = parse_web_app_data_assertion(raw_wad, req_uid, req_display);
                        v["signed"] = serde_json::Value::Bool(true);
                        v["mode"] = serde_json::Value::String("static_web_app_data".to_owned());
                        v
                    } else if let Some(token) = app_token {
                        let raw_wad = generate_mezon_web_app_data(
                            token,
                            req_uid,
                            req_username,
                            req_display,
                            None,
                            None,
                        );
                        let mut v = parse_web_app_data_assertion(&raw_wad, req_uid, req_display);
                        v["signed"] = serde_json::Value::Bool(true);
                        v["mode"] = serde_json::Value::String("signed_app_token".to_owned());
                        v
                    } else {
                        serde_json::json!({
                            "signed": false,
                            "mode": "mock",
                        })
                    };
                    let body = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());
                    let auth_headers = [
                        ("Cache-Control", "no-store"),
                        ("X-Content-Type-Options", "nosniff"),
                    ];
                    write_response(
                        &mut stream,
                        "200 OK",
                        "application/json; charset=utf-8",
                        &auth_headers,
                        &body,
                    );
                }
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
