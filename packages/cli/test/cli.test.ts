import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openMza } from "@mezon/capp-bundle";
import {
  buildProject,
  initProject,
  keygenCommand,
  runDoctor,
  signCommand,
  startDevServer,
} from "../src/index.js";

test("CLI init -> build -> keygen -> sign -> doctor -> dev end-to-end", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-cli-test-"));
  const appDir = path.join(tmpDir, "my-app");

  try {
    initProject(appDir, "ai.mezon.cli-demo");
    assert.ok(fs.existsSync(path.join(appDir, "package.json")));
    assert.ok(fs.existsSync(path.join(appDir, ".gitignore")));
    const scaffoldedPkg = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8"));
    assert.equal(scaffoldedPkg.scripts.dev, "capp-cli dev .");
    assert.equal(scaffoldedPkg.scripts.build, "capp-cli build .");
    assert.equal(scaffoldedPkg.scripts.doctor, "capp-cli doctor .");
    assert.equal(scaffoldedPkg.dependencies["@mezon/capp-sdk"], "^0.1.0");
    assert.equal(scaffoldedPkg.devDependencies["@mezon/capp-cli"], "^0.1.0");

    const cliBin = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../../node_modules/.bin/capp-cli"
    );
    const cliEntry = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../src/cli.js"
    );
    const binToRun = fs.existsSync(cliBin) ? cliBin : cliEntry;
    const usageOut = execFileSync(process.execPath, [binToRun], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(usageOut, "");
    let capturedUsage = "";
    try {
      execFileSync(process.execPath, [binToRun, "--help"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch (e: unknown) {
      const err = e as { stderr?: string };
      capturedUsage = err.stderr ?? "";
    }
    assert.match(capturedUsage, /Usage: capp-cli/);
    const built = await buildProject(appDir);
    assert.ok(fs.existsSync(built.mzaPath));

    const devKeyPath = path.join(tmpDir, "dev.key.json");
    const regKeyPath = path.join(tmpDir, "reg.key.json");
    const devKp = keygenCommand(devKeyPath);
    const regKp = keygenCommand(regKeyPath);

    const signedPath = signCommand({
      inputPath: built.mzaPath,
      devKeyPath,
      registryKeyPath: regKeyPath,
    });

    const reader = openMza(new Uint8Array(fs.readFileSync(signedPath)), {
      trustedDeveloperKeys: new Map([[devKp.keyIdHex, devKp.publicKeyHex]]),
      trustedRegistryKeys: new Map([[regKp.keyIdHex, regKp.publicKeyHex]]),
    });
    assert.equal(reader.manifest.id, "ai.mezon.cli-demo");
    assert.match(reader.readText("dist/logic.bundle.js"), /__MEZON_CAPP__/);

    // Clean doctor pass
    const okReport = runDoctor(appDir);
    assert.equal(okReport.ok, true);

    // Doctor catches banned global + hardcoded color
    fs.writeFileSync(
      path.join(appDir, "src/bad.tsx"),
      `export function bad() { return window.location.href + "#ff00ff"; }\n`,
      "utf8"
    );
    const badReport = runDoctor(appDir);
    assert.equal(badReport.ok, false);
    assert.ok(badReport.findings.some((f) => f.code === "BANNED_GLOBAL_WINDOW"));
    assert.ok(badReport.findings.some((f) => f.code === "HARDCODED_COLOR"));

    // Start dual-origin dev server & verify strict CSP on sandbox origin + .mza & bundle serving
    const devHandle = await startDevServer(appDir, 0, 0);
    try {
      assert.notEqual(new URL(devHandle.hostUrl).origin, new URL(devHandle.sandboxUrl).origin);
      const sbResp = await fetch(devHandle.sandboxUrl);
      assert.equal(sbResp.status, 200);
      assert.match(sbResp.headers.get("content-security-policy") ?? "", /connect-src 'none'/);

      const mzaResp = await fetch(`${devHandle.hostUrl}/app.mza`);
      assert.equal(mzaResp.status, 200);
      assert.equal(mzaResp.headers.get("content-type"), "application/vnd.mezon.capp");
      assert.equal(mzaResp.headers.get("access-control-allow-origin"), "*");
      const mzaBytes = new Uint8Array(await mzaResp.arrayBuffer());
      assert.deepEqual(Array.from(mzaBytes.slice(0, 4)), [0x4d, 0x5a, 0x41, 0x31]);

      const jsResp = await fetch(`${devHandle.hostUrl}/bundle.js`);
      assert.equal(jsResp.status, 200);
      assert.match(await jsResp.text(), /__MEZON_CAPP__/);
    } finally {
      await devHandle.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI build and doctor support wasm_compute and WebView stage apps", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-cli-p23-"));
  const wasmDir = path.join(tmpDir, "wasm-app");
  const webviewDir = path.join(tmpDir, "webview-stage-app");

  try {
    // 1. Core Wasm compute app
    initProject(wasmDir, "ai.mezon.wasm-demo");
    const manifestPath = path.join(wasmDir, "mezon.app.json");
    const manifestJson = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    manifestJson.integrity = { hash_algorithm: "sha256", wasm_compute: "dist/sim.wasm" };
    fs.writeFileSync(manifestPath, JSON.stringify(manifestJson, null, 2));

    const wasmOutPath = path.join(wasmDir, "dist/sim.wasm");
    fs.mkdirSync(path.dirname(wasmOutPath), { recursive: true });
    fs.writeFileSync(wasmOutPath, new Uint8Array([1, 2, 3, 4]));

    const badDoctor = runDoctor(wasmDir);
    assert.equal(badDoctor.ok, false);
    assert.ok(badDoctor.findings.some((f) => f.code === "INVALID_WASM_MAGIC"));

    const validWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    fs.writeFileSync(wasmOutPath, validWasm);
    const okDoctor = runDoctor(wasmDir);
    assert.equal(okDoctor.ok, true, JSON.stringify(okDoctor.findings));

    const builtWasm = await buildProject(wasmDir);
    const wasmReader = openMza(builtWasm.mzaBytes, {
      requireDeveloperSig: false,
      requireRegistrySig: false,
    });
    assert.deepEqual(Array.from(wasmReader.readFile("dist/sim.wasm")), Array.from(validWasm));

    // 2. WebView Stage app
    fs.mkdirSync(path.join(webviewDir, "dist"), { recursive: true });
    fs.mkdirSync(path.join(webviewDir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(webviewDir, "mezon.app.json"),
      JSON.stringify(
        {
          id: "ai.mezon.webview-stage-demo",
          version: "1.0.0",
          version_code: 1,
          sdk_api_version: 1,
          min_host_version: "2.4.0",
          ui_mode: "webview",
          entry: "dist/index.html",
          requested_tier: "standard",
          capabilities: {
            kv_local_quota_mb: 4,
            auth_audiences: [],
            network_allowlist: [],
            image_proxy_allowlist: [],
            chat_card_post: false,
            sfu_audio_meter: false,
            payments: false,
          },
          webview: {
            presentation: "stage",
            webgl: true,
            webgpu: false,
            preferred_aspect_ratio: "16:9",
          },
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      path.join(webviewDir, "dist/index.html"),
      '<!doctype html><html><body><canvas id="game"></canvas></body></html>'
    );
    fs.writeFileSync(
      path.join(webviewDir, "src/game.ts"),
      "const c = document.getElementById('game'); window.requestAnimationFrame(() => void c);\n"
    );

    const webviewDoctor = runDoctor(webviewDir);
    assert.equal(webviewDoctor.ok, true, JSON.stringify(webviewDoctor.findings));

    const builtWebview = await buildProject(webviewDir);
    const webviewReader = openMza(builtWebview.mzaBytes, {
      requireDeveloperSig: false,
      requireRegistrySig: false,
    });
    assert.match(webviewReader.readText("dist/index.html"), /<canvas id="game">/);

    // 3. Remote video doctor checks: missing sfu_remote_video capability + banned WebRTC/camera globals
    const videoDir = path.join(tmpDir, "video-app");
    initProject(videoDir, "ai.mezon.video-demo");
    const initManifest = JSON.parse(fs.readFileSync(path.join(videoDir, "mezon.app.json"), "utf8"));
    assert.equal(initManifest.capabilities.sfu_remote_video, false);

    fs.writeFileSync(
      path.join(videoDir, "src/app.tsx"),
      `import { defineApp } from "@mezon/capp-sdk";
export default defineApp({
  setup() {
    return () => <videoTile trackId="cam-1" />;
  },
});\n`,
      "utf8"
    );
    const missingCapReport = runDoctor(videoDir);
    assert.equal(missingCapReport.ok, false);
    assert.ok(missingCapReport.findings.some((f) => f.code === "MISSING_SFU_REMOTE_VIDEO_CAP"));

    initManifest.capabilities.sfu_remote_video = true;
    fs.writeFileSync(path.join(videoDir, "mezon.app.json"), JSON.stringify(initManifest, null, 2));
    assert.equal(runDoctor(videoDir).ok, true);

    fs.writeFileSync(
      path.join(videoDir, "src/webrtc-leak.ts"),
      `export function leak() { return [new RTCPeerConnection(), navigator.mediaDevices.getUserMedia()]; }\n`,
      "utf8"
    );
    const leakReport = runDoctor(videoDir);
    assert.equal(leakReport.ok, false);
    assert.ok(leakReport.findings.some((f) => f.code === "BANNED_GLOBAL_RTCPEERCONNECTION"));
    assert.ok(leakReport.findings.some((f) => f.code === "BANNED_GLOBAL_GETUSERMEDIA"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
