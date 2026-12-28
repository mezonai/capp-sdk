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
window.addEventListener("message", (ev) => {
  if (!ev.data || ev.data.type !== "mezon:eval") return;
  try {
    (0, eval)(ev.data.code);
    window.parent.postMessage({ type: "mezon:ready" }, ev.origin);
  } catch (err) {
    window.parent.postMessage({ type: "mezon:error", error: String(err) }, ev.origin);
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
    if (req.url === "/bundle.js") {
      built = await buildProject(projectDir);
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(built.bundleJsPath, "utf8"));
      return;
    }
    if (req.url === "/app.mza") {
      built = await buildProject(projectDir);
      res.writeHead(200, { "Content-Type": "application/vnd.mezon.capp" });
      res.end(built.mzaBytes);
      return;
    }
    if (req.url === "/manifest.json") {
      built = await buildProject(projectDir);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(built.manifest, null, 2));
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
