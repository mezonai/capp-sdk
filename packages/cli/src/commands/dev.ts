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
const sandboxFrameEl = window.frameElement;
let expectedHostOrigin = null;
try {
  const qs = new URLSearchParams(window.location.search);
  const ho = qs.get("hostOrigin");
  if (ho) expectedHostOrigin = new URL(ho).origin;
} catch {}
window.addEventListener("message", (ev) => {
  if (ev.source !== window.parent) return;
  if (expectedHostOrigin && ev.origin !== expectedHostOrigin) return;
  if (!ev.data || ev.data.type !== "mezon:eval" || typeof ev.data.code !== "string") return;
  try {
    const blob = new Blob([ev.data.code], { type: "application/javascript" });
    const blobUrl = URL.createObjectURL(blob);
    const s = document.createElement("script");
    s.src = blobUrl;
    s.onload = () => {
      URL.revokeObjectURL(blobUrl);
      window.parent.postMessage({ type: "mezon:ready" }, expectedHostOrigin || ev.origin);
    };
    s.onerror = () => {
      URL.revokeObjectURL(blobUrl);
      window.parent.postMessage({ type: "mezon:error", error: "Failed to load sandbox script blob" }, expectedHostOrigin || ev.origin);
    };
    document.body.appendChild(s);
  } catch (err) {
    window.parent.postMessage({ type: "mezon:error", error: String(err) }, expectedHostOrigin || ev.origin);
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
      if (reqUrl.pathname === "/bundle.js") {
        built = await buildProject(projectDir);
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end(fs.readFileSync(built.bundleJsPath, "utf8"));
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
  <head><meta charset="utf-8"><title>Mezon Dev Simulator — ${built.manifest.id}</title></head>
  <body>
    <h1>Mezon Dev Simulator (${built.manifest.id}@${built.manifest.version})</h1>
    <div>
      <label>Viewport: <select id="vp"><option>regular</option><option>compact</option></select></label>
      <label>Theme: <select id="theme"><option>light</option><option>dark</option><option>high-contrast</option></select></label>
      <label>Dir: <select id="dir"><option>ltr</option><option>rtl</option></select></label>
      <label>Bridge Latency (ms): <input id="lat" type="number" value="0" min="0" max="500" /></label>
    </div>
    <iframe id="sandbox" sandbox="allow-scripts" src="${sandboxUrl}/" style="display:none"></iframe>
    <div id="mount"></div>
    <pre id="inspector">Retained Tree & Wire Patch Inspector ready</pre>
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
