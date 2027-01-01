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

function encodeUleb(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    out.push(b);
  } while (v);
  return out;
}

function encodeName(s: string): number[] {
  const b = Array.from(new TextEncoder().encode(s));
  return [...encodeUleb(b.length), ...b];
}

function wasmSec(id: number, body: number[]): number[] {
  return [id, ...encodeUleb(body.length), ...body];
}

test("CLI init (rust & c) -> build -> keygen -> sign -> doctor -> dev end-to-end", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-cli-test-"));
  const rustDir = path.join(tmpDir, "my-rust-app");
  const cDir = path.join(tmpDir, "my-c-app");

  try {
    // 1. Rust Wasm project
    initProject(rustDir, "ai.mezon.cli-demo", "rust");
    assert.ok(fs.existsSync(path.join(rustDir, "Cargo.toml")));
    assert.ok(fs.existsSync(path.join(rustDir, "src/lib.rs")));
    assert.ok(fs.existsSync(path.join(rustDir, ".gitignore")));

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

    const built = await buildProject(rustDir);
    assert.ok(fs.existsSync(built.mzaPath));
    assert.ok(fs.existsSync(built.entryPath));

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
    const wasmBytes = reader.readFile("dist/app.wasm");
    assert.deepEqual(Array.from(wasmBytes.slice(0, 4)), [0x00, 0x61, 0x73, 0x6d]);

    const okReport = runDoctor(rustDir);
    assert.equal(okReport.ok, true, JSON.stringify(okReport.findings));

    // Start dual-origin dev server & verify strict CSP ('wasm-unsafe-eval' + connect-src 'none') + /app.wasm & /app.mza
    const devHandle = await startDevServer(rustDir, 0, 0);
    try {
      assert.notEqual(new URL(devHandle.hostUrl).origin, new URL(devHandle.sandboxUrl).origin);
      const sbResp = await fetch(devHandle.sandboxUrl);
      assert.equal(sbResp.status, 200);
      const csp = sbResp.headers.get("content-security-policy") ?? "";
      assert.match(csp, /connect-src 'none'/);
      assert.match(csp, /'wasm-unsafe-eval'/);

      const mzaResp = await fetch(`${devHandle.hostUrl}/app.mza`);
      assert.equal(mzaResp.status, 200);
      assert.equal(mzaResp.headers.get("content-type"), "application/vnd.mezon.capp");
      assert.equal(mzaResp.headers.get("access-control-allow-origin"), "*");
      const mzaBytes = new Uint8Array(await mzaResp.arrayBuffer());
      assert.deepEqual(Array.from(mzaBytes.slice(0, 4)), [0x4d, 0x5a, 0x41, 0x31]);

      const wasmResp = await fetch(`${devHandle.hostUrl}/app.wasm`);
      assert.equal(wasmResp.status, 200);
      assert.equal(wasmResp.headers.get("content-type"), "application/wasm");
      const servedWasm = new Uint8Array(await wasmResp.arrayBuffer());
      assert.deepEqual(Array.from(servedWasm.slice(0, 4)), [0x00, 0x61, 0x73, 0x6d]);
    } finally {
      await devHandle.close();
    }

    // 2. C Wasm project
    initProject(cDir, "ai.mezon.cli-c-demo", "c");
    assert.ok(fs.existsSync(path.join(cDir, "src/app.c")));
    const builtC = await buildProject(cDir);
    assert.ok(fs.existsSync(builtC.mzaPath));
    const cDoctor = runDoctor(cDir);
    assert.equal(cDoctor.ok, true, JSON.stringify(cDoctor.findings));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("CLI doctor and build enforce Wasm import/export rules, wasm_compute, WebView stage, and remote video caps", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-cli-wasm-rules-"));
  const badWasmDir = path.join(tmpDir, "bad-wasm-app");
  const webviewDir = path.join(tmpDir, "webview-stage-app");
  const videoDir = path.join(tmpDir, "video-app");

  try {
    // 1. Entry Wasm with forbidden non-"mezon" import and missing exports
    initProject(badWasmDir, "ai.mezon.bad-wasm", "c");
    const badEntryWasm = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      ...wasmSec(1, [1, 0x60, 0, 0]),
      ...wasmSec(2, [1, ...encodeName("wasi_snapshot_preview1"), ...encodeName("fd_write"), 0, 0]),
    ]);
    fs.mkdirSync(path.join(badWasmDir, "dist"), { recursive: true });
    fs.writeFileSync(path.join(badWasmDir, "dist/app.wasm"), badEntryWasm);
    const badEntryReport = runDoctor(badWasmDir);
    assert.equal(badEntryReport.ok, false);
    assert.ok(badEntryReport.findings.some((f) => f.code === "BANNED_WASM_IMPORT"));
    assert.ok(badEntryReport.findings.some((f) => f.code === "MISSING_WASM_EXPORT"));

    // 2. wasm_compute validation (bad magic + non-zero imports + valid zero-import)
    const manifestPath = path.join(badWasmDir, "mezon.app.json");
    const mJson = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    mJson.integrity = { hash_algorithm: "sha256", wasm_compute: "dist/sim.wasm" };
    fs.writeFileSync(manifestPath, JSON.stringify(mJson, null, 2));

    fs.writeFileSync(path.join(badWasmDir, "dist/sim.wasm"), new Uint8Array([1, 2, 3, 4]));
    assert.ok(runDoctor(badWasmDir).findings.some((f) => f.code === "INVALID_WASM_MAGIC"));

    fs.writeFileSync(path.join(badWasmDir, "dist/sim.wasm"), badEntryWasm);
    assert.ok(runDoctor(badWasmDir).findings.some((f) => f.code === "BANNED_COMPUTE_WASM_IMPORT"));

    const validComputeWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    fs.writeFileSync(path.join(badWasmDir, "dist/sim.wasm"), validComputeWasm);
    fs.unlinkSync(path.join(badWasmDir, "dist/app.wasm"));
    assert.equal(runDoctor(badWasmDir).ok, true);

    const builtWithCompute = await buildProject(badWasmDir);
    const computeReader = openMza(builtWithCompute.mzaBytes, {
      requireDeveloperSig: false,
      requireRegistrySig: false,
    });
    assert.deepEqual(Array.from(computeReader.readFile("dist/sim.wasm")), Array.from(validComputeWasm));

    // 3. WebView Stage app stays supported with HTML entry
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
    assert.equal(runDoctor(webviewDir).ok, true);
    const builtWebview = await buildProject(webviewDir);
    const webviewReader = openMza(builtWebview.mzaBytes, {
      requireDeveloperSig: false,
      requireRegistrySig: false,
    });
    assert.match(webviewReader.readText("dist/index.html"), /<canvas id="game">/);

    // 4. Remote video doctor check for Rust/C source using NodeKind::VideoTile / MZA_NODE_VIDEO_TILE
    initProject(videoDir, "ai.mezon.video-demo", "c");
    fs.writeFileSync(
      path.join(videoDir, "src/app.c"),
      `#include "mezon_capp.h"\nvoid f(MzaCommit *c){ mza_create_node(c, 1, MZA_NODE_VIDEO_TILE, 0, 0); }\n`,
      "utf8"
    );
    const missingCap = runDoctor(videoDir);
    assert.equal(missingCap.ok, false);
    assert.ok(missingCap.findings.some((f) => f.code === "MISSING_SFU_REMOTE_VIDEO_CAP"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
