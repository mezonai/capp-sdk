import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateEd25519KeyPair, openMza } from "@mezon/capp-bundle";
import { buildProject } from "@mezon/capp-cli";
import { decodeMezonApp } from "../src/mezon-rpc.js";
import { createStudioServer } from "../src/studio-server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const examplesDir = path.join(repoRoot, "examples");

function findChromeBinary(): string | null {
  const candidates = [
    process.env.CHROME_BIN,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((x): x is string => Boolean(x));
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function encodeVarint(v: number | bigint): number[] {
  let n = typeof v === "bigint" ? v : BigInt(v >>> 0);
  const out: number[] = [];
  while (n >= 0x80n) {
    out.push(Number(n & 0x7fn) | 0x80);
    n >>= 7n;
  }
  out.push(Number(n));
  return out;
}

function encodeString(fieldNum: number, s: string): number[] {
  const bytes = new TextEncoder().encode(s);
  return [...encodeVarint((fieldNum << 3) | 2), ...encodeVarint(bytes.length), ...bytes];
}

function encodeAppProtoResponse(fields: {
  id: bigint;
  appname: string;
  token: string;
  appUrl: string;
}): Uint8Array {
  const out: number[] = [
    ...encodeVarint((1 << 3) | 0),
    ...encodeVarint(fields.id),
    ...encodeString(2, fields.appname),
    ...encodeString(8, fields.token),
    ...encodeString(11, fields.appUrl),
  ];
  return new Uint8Array(out);
}

test("Studio server builds & signs templates cleanly without mutating workspace templates, signs uploads, and registers AddApp", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-studio-test-"));
  const origChessManifest = fs.readFileSync(path.join(examplesDir, "chess-match", "mezon.app.json"), "utf8");
  const origChessApp = fs.readFileSync(path.join(examplesDir, "chess-match", "src", "lib.rs"), "utf8");

  let receivedAddAppReq: { appname: string; appUrl: string; about: string; authHeader: string } | null = null;
  const mockMezonApi = http.createServer(async (req, res) => {
    if (req.url === "/mezon.api.Mezon/AddApp" && req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const bodyBytes = new Uint8Array(Buffer.concat(chunks));
      const decodedReq = decodeMezonApp(bodyBytes);
      // AddAppRequest field 6 (`app_url`) is field 6 (not 11), so decode directly from wire:
      let pos = 0;
      let appname = "";
      let appUrl = "";
      let about = "";
      const dec = new TextDecoder();
      const readV = () => {
        let v = 0n;
        let shift = 0n;
        while (pos < bodyBytes.length) {
          const b = bodyBytes[pos++]!;
          v |= BigInt(b & 0x7f) << shift;
          if ((b & 0x80) === 0) return Number(v);
          shift += 7n;
        }
        return Number(v);
      };
      while (pos < bodyBytes.length) {
        const tag = readV();
        const fn = tag >> 3;
        const wt = tag & 7;
        if (wt === 2) {
          const l = readV();
          const s = dec.decode(bodyBytes.subarray(pos, pos + l));
          pos += l;
          if (fn === 1) appname = s;
          else if (fn === 6) appUrl = s;
          else if (fn === 8) about = s;
        } else if (wt === 0) {
          readV();
        }
      }
      void decodedReq;
      receivedAddAppReq = {
        appname,
        appUrl,
        about,
        authHeader: req.headers.authorization ?? "",
      };
      const respBytes = encodeAppProtoResponse({
        id: 1840998877665544n,
        appname,
        token: "mezon-app-token-xyz",
        appUrl,
      });
      res.writeHead(200, { "content-type": "application/proto" });
      res.end(respBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockMezonApi.listen(0, "127.0.0.1", resolve));
  const mockMezonPort = (mockMezonApi.address() as AddressInfo).port;
  const mockMezonUrl = `http://127.0.0.1:${mockMezonPort}`;

  const studio = createStudioServer({
    dataDir: path.join(tmpDir, "studio-data"),
    examplesDir,
    allowPrivateApiUrl: true,
  });

  try {
    const studioUrl = await studio.listen(0, "127.0.0.1");

    // 1. State does NOT expose private keys
    const stateResp = await fetch(`${studioUrl}/api/state`);
    assert.equal(stateResp.status, 200);
    const stateText = await stateResp.text();
    assert.equal(stateText.includes("privateKeyHex"), false, "State endpoint must never expose private keys");
    const stateJson = JSON.parse(stateText) as {
      templates: Array<{ name: string }>;
      keys: { dev: { keyIdHex: string; publicKeyHex: string }; registry: null };
    };
    assert.ok(stateJson.templates.some((t) => t.name === "chess-match"));

    // 2. Build & dual-sign chess-match with overridden API origin
    const buildResp = await fetch(`${studioUrl}/api/build-and-sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        template: "chess-match",
        displayName: "Chess Production",
        id: "ai.mezon.chess-prod",
        version: "1.2.3",
        versionCode: 7,
        apiOrigin: "https://chess-prod.example.org",
        includeRegistrySig: true,
      }),
    });
    assert.equal(buildResp.status, 200);
    const builtJson = (await buildResp.json()) as {
      bundle: { slug: string; sha256Hex: string; devKeyIdHex: string; registryKeyIdHex: string };
      mzaUrl: string;
      qrUrl: string;
      qrSvg: string;
    };
    assert.match(builtJson.qrUrl, /^https:\/\/mezon\.ai\/capp\/install\?/);
    assert.ok(builtJson.qrSvg.startsWith("<svg "));

    // Verify original template files in workspace were untouched
    assert.equal(fs.readFileSync(path.join(examplesDir, "chess-match", "mezon.app.json"), "utf8"), origChessManifest);
    assert.equal(fs.readFileSync(path.join(examplesDir, "chess-match", "src", "lib.rs"), "utf8"), origChessApp);

    // 3. Download hosted .signed.mza with CORS header and verify both Ed25519 signatures + modified origin
    const dlResp = await fetch(`${studioUrl}/bundles/${builtJson.bundle.slug}.signed.mza`);
    assert.equal(dlResp.status, 200);
    assert.equal(dlResp.headers.get("access-control-allow-origin"), "*");
    const dlBytes = new Uint8Array(await dlResp.arrayBuffer());

    const postState = (await (await fetch(`${studioUrl}/api/state`)).json()) as {
      keys: {
        dev: { keyIdHex: string; publicKeyHex: string };
        registry: { keyIdHex: string; publicKeyHex: string };
      };
    };
    const opened = openMza(dlBytes, {
      trustedDeveloperKeys: new Map([[postState.keys.dev.keyIdHex, postState.keys.dev.publicKeyHex]]),
      trustedRegistryKeys: new Map([[postState.keys.registry.keyIdHex, postState.keys.registry.publicKeyHex]]),
      requireDeveloperSig: true,
      requireRegistrySig: true,
    });
    assert.equal(opened.manifest.id, "ai.mezon.chess-prod");
    assert.equal(opened.manifest.version, "1.2.3");
    assert.equal(opened.manifest.version_code, 7);
    assert.deepEqual(opened.manifest.capabilities.network_allowlist, ["https://chess-prod.example.org"]);
    const wasmBytes = opened.readFile(opened.manifest.entry);
    assert.deepEqual(Array.from(wasmBytes.slice(0, 4)), [0x00, 0x61, 0x73, 0x6d]);
    assert.ok(Buffer.from(wasmBytes).includes(Buffer.from("https://chess-prod.example.org")));

    // 4. Upload unsigned .mza and sign it
    const unsignedBuild = await buildProject(
      path.join(examplesDir, "standup-bot"),
      path.join(tmpDir, "standup.mza")
    );
    const upResp = await fetch(`${studioUrl}/api/upload-and-sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: "standup.mza",
        mzaBase64: Buffer.from(unsignedBuild.mzaBytes).toString("base64"),
        displayName: "Uploaded Standup",
        includeRegistrySig: false,
      }),
    });
    assert.equal(upResp.status, 200);
    const upJson = (await upResp.json()) as { bundle: { slug: string } };
    const upDl = await fetch(`${studioUrl}/bundles/${upJson.bundle.slug}.signed.mza`);
    assert.equal(upDl.status, 200);
    const upVerified = openMza(new Uint8Array(await upDl.arrayBuffer()), {
      trustedDeveloperKeys: new Map([[postState.keys.dev.keyIdHex, postState.keys.dev.publicKeyHex]]),
      requireDeveloperSig: true,
      requireRegistrySig: false,
    });
    assert.equal(upVerified.manifest.id, "ai.mezon.standup-bot");

    // 5. Key import test
    const customKp = generateEd25519KeyPair();
    const impResp = await fetch(`${studioUrl}/api/keys/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "dev", keyPair: customKp }),
    });
    assert.equal(impResp.status, 200);

    // 6. Publish to mock Mezon API (AddApp RPC) & get https://mezon.ai/app/install/<id> QR
    const pubResp = await fetch(`${studioUrl}/api/bundles/${builtJson.bundle.slug}/register-mezon`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        apiUrl: mockMezonUrl,
        bearerToken: "secret-mezon-jwt",
        baseUrl: "https://cdn.example.com",
      }),
    });
    assert.equal(pubResp.status, 200);
    const pubJson = (await pubResp.json()) as {
      appId: string;
      appToken: string;
      installUrl: string;
      qrSvg: string;
    };
    assert.equal(pubJson.appId, "1840998877665544");
    assert.equal(pubJson.appToken, "mezon-app-token-xyz");
    assert.equal(pubJson.installUrl, "https://mezon.ai/app/install/1840998877665544");
    assert.ok(pubJson.qrSvg.startsWith("<svg "));
    assert.deepEqual(receivedAddAppReq, {
      appname: "Chess Production",
      appUrl: `https://cdn.example.com/bundles/${builtJson.bundle.slug}.signed.mza`,
      about: "Signed Capp ai.mezon.chess-prod v1.2.3",
      authHeader: "Bearer secret-mezon-jwt",
    });

    // 7. QR SVG endpoint
    const qrResp = await fetch(
      `${studioUrl}/api/qr.svg?data=${encodeURIComponent(pubJson.installUrl)}`
    );
    assert.equal(qrResp.status, 200);
    assert.equal(qrResp.headers.get("content-type"), "image/svg+xml; charset=utf-8");
    assert.ok((await qrResp.text()).startsWith("<svg "));

    // 7b. DNS-rebinding Host header & cross-site Sec-Fetch-Site/Origin rejected on /api/*
    const studioPort = new URL(studioUrl).port;
    const rebindStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: Number(studioPort),
          path: "/api/keys/export?kind=dev",
          method: "GET",
          headers: { host: `evil.rebind.attacker:${studioPort}` },
        },
        (r) => {
          r.resume();
          r.on("end", () => resolve(r.statusCode ?? 0));
        }
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(rebindStatus, 403);

    const crossSiteResp = await fetch(`${studioUrl}/api/keys/export?kind=dev`, {
      headers: { "sec-fetch-site": "cross-site" },
    });
    assert.equal(crossSiteResp.status, 403);

    const crossOriginResp = await fetch(`${studioUrl}/api/upload-and-sign`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: JSON.stringify({}),
    });
    assert.equal(crossOriginResp.status, 403);

    // 8. Delete bundle
    const delResp = await fetch(`${studioUrl}/api/bundles/${upJson.bundle.slug}`, { method: "DELETE" });
    assert.equal(delResp.status, 200);
    const missingDl = await fetch(`${studioUrl}/bundles/${upJson.bundle.slug}.signed.mza`);
    assert.equal(missingDl.status, 404);
  } finally {
    await studio.close();
    await new Promise<void>((resolve) => mockMezonApi.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 15, retryDelay: 50 });
  }
});

test("Studio Web UI renders in headless Chrome, builds & signs .mza, and renders live QR SVG", async () => {
  const chromeBin = findChromeBinary();
  if (!chromeBin) return;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-studio-chrome-"));
  const profileDir = path.join(tmpDir, "chrome-profile");
  fs.mkdirSync(profileDir, { recursive: true });

  const studio = createStudioServer({
    dataDir: path.join(tmpDir, "studio-data"),
    examplesDir,
    allowPrivateApiUrl: true,
  });

  // Serve a tiny test driver wrapper around Chrome OR drive Studio UI via a lightweight injected script:
  // Simpler: use Chrome --headless --dump-dom? No, Studio loads /api/state asynchronously and builds on form submit!
  // Let's launch an ephemeral HTTP proxy that injects a tiny test script only into "/" so we test the unmodified Studio UI interactively in Chrome!
  let driverServer: http.Server | null = null;
  let chromeProc: ReturnType<typeof spawn> | null = null;

  try {
    const studioUrl = await studio.listen(0, "127.0.0.1");

    let resolveTest!: (res: Record<string, unknown>) => void;
    const testDone = new Promise<Record<string, unknown>>((resolve) => {
      resolveTest = resolve;
    });

    driverServer = http.createServer(async (req, res) => {
      if (req.url === "/__chrome_done" && req.method === "POST") {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        resolveTest(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
        res.writeHead(204);
        res.end();
        return;
      }

      const upstream = await fetch(`${studioUrl}${req.url}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body:
          req.method !== "GET" && req.method !== "HEAD"
            ? new Uint8Array(await new Promise<Buffer>((r) => {
                const bufs: Buffer[] = [];
                req.on("data", (d: Buffer) => bufs.push(d));
                req.on("end", () => r(Buffer.concat(bufs)));
              }))
            : undefined,
      });
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (req.url === "/") {
        let html = buf.toString("utf8");
        const probeScript = `<script>
(async function () {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, label, ms = 10000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(30);
    }
    throw new Error("Timeout waiting for " + label);
  };
  try {
    await waitFor(() => document.getElementById("tpl-select")?.options.length > 0, "templates loaded");
    document.getElementById("btn-build-sign").click();
    await waitFor(() => document.querySelector("#qr-svg-container svg") !== null, "QR SVG rendered");
    const qrPayload = document.getElementById("qr-payload-text")?.textContent || "";
    const badge = document.getElementById("active-sig-badge")?.textContent || "";
    document.getElementById("qr-tab-appid").click();
    document.getElementById("manual-appid-input").value = "123456789012345";
    document.getElementById("btn-link-appid").click();
    await waitFor(() => (document.getElementById("qr-payload-text")?.textContent || "").includes("/app/install/123456789012345"), "app/install QR rendered");
    const appInstallPayload = document.getElementById("qr-payload-text")?.textContent || "";
    await fetch("/__chrome_done", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true, qrPayload, badge, appInstallPayload }),
    });
  } catch (err) {
    await fetch("/__chrome_done", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: false, error: String(err && err.stack ? err.stack : err) }),
    });
  }
})();
</script>`;
        html = html.replace("</body>", `${probeScript}</body>`);
        res.writeHead(upstream.status, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      res.writeHead(upstream.status, Object.fromEntries(upstream.headers.entries()));
      res.end(buf);
    });

    await new Promise<void>((resolve) => driverServer!.listen(0, "127.0.0.1", resolve));
    const driverPort = (driverServer.address() as AddressInfo).port;

    const logs: string[] = [];
    const chromeEnv = { ...process.env };
    delete chromeEnv.DBUS_SESSION_BUS_ADDRESS;
    delete chromeEnv.GNOME_KEYRING_CONTROL;
    chromeProc = spawn(
      chromeBin,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${profileDir}`,
        `http://127.0.0.1:${driverPort}/`,
      ],
      { cwd: tmpDir, env: chromeEnv, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] }
    );
    chromeProc.stdout?.on("data", (d: Buffer) => logs.push(d.toString("utf8")));
    chromeProc.stderr?.on("data", (d: Buffer) => logs.push(d.toString("utf8")));

    const result = await Promise.race([
      testDone,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Timed out waiting for Studio Chrome UI. Logs:\n${logs.join("")}`)), 20_000)
      ),
    ]);

    assert.equal(result.ok, true, `Chrome Studio test failed: ${JSON.stringify(result)}`);
    assert.match(String(result.qrPayload), /^https:\/\/mezon\.ai\/capp\/install\?/);
    assert.equal(result.badge, "Dual Ed25519 Verified");
    assert.equal(result.appInstallPayload, "https://mezon.ai/app/install/123456789012345");
  } finally {
    if (chromeProc && chromeProc.exitCode === null && chromeProc.signalCode === null) {
      const done = new Promise<void>((r) => chromeProc!.once("exit", () => r()));
      if (process.platform !== "win32" && typeof chromeProc.pid === "number") {
        try {
          process.kill(-chromeProc.pid, "SIGKILL");
        } catch {
          chromeProc.kill("SIGKILL");
        }
      } else {
        chromeProc.kill("SIGKILL");
      }
      await done;
    }
    if (driverServer) {
      driverServer.closeAllConnections?.();
      await new Promise<void>((r) => driverServer!.close(() => r()));
    }
    await studio.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 25, retryDelay: 50 });
  }
});
