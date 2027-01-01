import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { SANDBOX_CSP, buildSandboxIframeHtml } from "@mezon/capp-host-web";
import { buildProject } from "./build.js";

export interface DevServerHandle {
  hostUrl: string;
  sandboxUrl: string;
  close: () => Promise<void>;
}

export async function startDevServer(
  projectDir: string,
  hostPort = 0,
  sandboxPort = 0
): Promise<DevServerHandle> {
  let built = await buildProject(projectDir);

  const sandboxBootstrapJs = `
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
`;

  const sandboxServer = http.createServer((req, res) => {
    res.setHeader("Content-Security-Policy", SANDBOX_CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.url === "/sandbox.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(sandboxBootstrapJs);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(buildSandboxIframeHtml("/sandbox.js"));
  });

  await new Promise<void>((resolve) => sandboxServer.listen(sandboxPort, "127.0.0.1", resolve));
  const actualSandboxPort = (sandboxServer.address() as AddressInfo).port;
  const sandboxUrl = `http://127.0.0.1:${actualSandboxPort}`;

  const hostServer = http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    try {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (reqUrl.pathname === "/app.wasm") {
        built = await buildProject(projectDir);
        res.writeHead(200, { "Content-Type": "application/wasm" });
        res.end(fs.readFileSync(built.entryPath));
        return;
      }
      if (reqUrl.pathname === "/app.mza") {
        built = await buildProject(projectDir);
        res.writeHead(200, { "Content-Type": "application/vnd.mezon.capp" });
        res.end(built.mzaBytes);
        return;
      }
      if (reqUrl.pathname === "/manifest.json") {
        built = await buildProject(projectDir);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(built.manifest, null, 2));
        return;
      }
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`Build failed: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Mezon Wasm Dev Simulator — ${built.manifest.id}</title></head>
  <body>
    <h1>Mezon Wasm Dev Simulator (${built.manifest.id}@${built.manifest.version})</h1>
    <div>
      <label>Viewport: <select id="vp"><option>regular</option><option>compact</option></select></label>
      <label>Theme: <select id="theme"><option>light</option><option>dark</option><option>high-contrast</option></select></label>
      <label>Dir: <select id="dir"><option>ltr</option><option>rtl</option></select></label>
      <label>Bridge Latency (ms): <input id="lat" type="number" value="0" min="0" max="500" /></label>
    </div>
    <iframe id="sandbox" sandbox="allow-scripts" src="${sandboxUrl}/" style="display:none"></iframe>
    <div id="mount"></div>
    <pre id="inspector">Retained Tree &amp; Wire Patch Inspector ready (Wasm guest: /app.wasm)</pre>
  </body>
</html>`);
  });

  await new Promise<void>((resolve) => hostServer.listen(hostPort, "127.0.0.1", resolve));
  const actualHostPort = (hostServer.address() as AddressInfo).port;
  const hostUrl = `http://127.0.0.1:${actualHostPort}`;

  return {
    hostUrl,
    sandboxUrl,
    close: async () => {
      await Promise.all([
        new Promise<void>((resolve) => hostServer.close(() => resolve())),
        new Promise<void>((resolve) => sandboxServer.close(() => resolve())),
      ]);
    },
  };
}
