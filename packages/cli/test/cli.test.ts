import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
