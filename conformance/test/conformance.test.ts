import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import {
  NodeKind,
  Opcode,
  STANDARD_LIMITS,
  Surface2dOp,
  TypeTag,
  decodeSurface2dFrame,
  encodeCommit,
  encodeSurface2dFrame,
  type PatchOpInput,
} from "@mezon/capp-wire";
import {
  BundleSecurityError,
  generateEd25519KeyPair,
  openMza,
  packMza,
  signRevocationList,
  verifyRevocationList,
} from "@mezon/capp-bundle";
import { buildProject, initProject, runDoctor, signCommand } from "@mezon/capp-cli";
import {
  CapabilityBroker,
  ShadowDomRenderer,
  WasmCappSandbox,
  WasmSandboxError,
} from "@mezon/capp-host-web";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const standupDir = path.join(repoRoot, "examples/standup-bot");
const counterCDir = path.join(repoRoot, "examples/counter-c");
const conformanceRunnerBin = path.join(repoRoot, "native/build/conformance_runner");

const expectedEngineMode = process.arch === "x64" && process.platform !== "darwin" && process.platform !== "win32"
  ? "wamr-fast-jit"
  : "wamr-fast-interp";

test("End-to-End Cross-Platform Conformance: Rust standup-bot -> .mza -> Native WAMR -> Web Shadow DOM + WasmCappSandbox parity", async () => {
  const doctorReport = runDoctor(standupDir);
  assert.equal(doctorReport.ok, true, `Doctor failed: ${JSON.stringify(doctorReport.findings)}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-conf-rust-"));
  try {
    const unsignedPath = path.join(tmpDir, "standup.unsigned.mza");
    const signedPath = path.join(tmpDir, "standup.signed.mza");
    const devKeyPath = path.join(tmpDir, "dev.json");
    const regKeyPath = path.join(tmpDir, "reg.json");
    const keysJsonPath = path.join(tmpDir, "trusted-keys.json");

    await buildProject(standupDir, unsignedPath);

    const devKp = generateEd25519KeyPair();
    const regKp = generateEd25519KeyPair();
    fs.writeFileSync(devKeyPath, JSON.stringify(devKp));
    fs.writeFileSync(regKeyPath, JSON.stringify(regKp));
    fs.writeFileSync(
      keysJsonPath,
      JSON.stringify({
        developer: { [devKp.keyIdHex]: devKp.publicKeyHex },
        registry: { [regKp.keyIdHex]: regKp.publicKeyHex },
      })
    );

    signCommand({
      inputPath: unsignedPath,
      outPath: signedPath,
      devKeyPath,
      registryKeyPath: regKeyPath,
    });

    const rawOut = execFileSync(conformanceRunnerBin, [signedPath, keysJsonPath], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const nativeRes = JSON.parse(rawOut) as {
      manifest_id: string;
      wasm_engine_mode: string;
      commit_seq: number;
      node_count: number;
      kv_count: string;
      posted_cards: Array<{ title: string; subtitle: string; body?: string }>;
      layout_descriptors: Array<{ node_id: number; kind: number; text: string; rect: { width: number; height: number } }>;
      commits_b64: string[];
    };

    assert.equal(nativeRes.manifest_id, "ai.mezon.standup-bot");
    assert.equal(nativeRes.wasm_engine_mode, expectedEngineMode);
    assert.equal(nativeRes.kv_count, "1");
    assert.equal(nativeRes.posted_cards.length, 1);
    assert.equal(nativeRes.posted_cards[0]?.title, "Standup Progress");
    assert.equal(nativeRes.posted_cards[0]?.subtitle, "Nguyen: 1 items completed");
    assert.equal(nativeRes.posted_cards[0]?.body, "tiếng Việt");
    assert.ok(nativeRes.commits_b64.length >= 2);

    // Replay exact Native WAMR binary commit stream onto Web ShadowDomRenderer
    const win = new Window();
    const doc = win.document as unknown as Document;
    const mountEl = doc.createElement("div");
    doc.body.appendChild(mountEl);

    const signedReader = openMza(new Uint8Array(fs.readFileSync(signedPath)), {
      trustedDeveloperKeys: new Map([[devKp.keyIdHex, devKp.publicKeyHex]]),
      trustedRegistryKeys: new Map([[regKp.keyIdHex, regKp.publicKeyHex]]),
    });

    const replayRenderer = new ShadowDomRenderer(mountEl, {
      sendControlMessage: () => {},
      bundleReader: signedReader,
    });
    for (const b64 of nativeRes.commits_b64) {
      replayRenderer.applyCommit(new Uint8Array(Buffer.from(b64, "base64")));
    }

    assert.equal(replayRenderer.getHostTree().commitSeq, nativeRes.commit_seq);
    assert.equal(replayRenderer.getHostTree().nodeCount, nativeRes.node_count);

    const counterDesc = nativeRes.layout_descriptors.find(
      (d) => d.kind === NodeKind.TEXT && d.text.startsWith("Count:")
    );
    assert.ok(counterDesc);
    assert.equal(counterDesc.text, "Count: 1");
    assert.equal(replayRenderer.getElement(counterDesc.node_id)?.textContent, "Count: 1");
    assert.ok(counterDesc.rect.width > 0 && counterDesc.rect.height > 0);

    // Also run the exact same .wasm inside Web WasmCappSandbox + CapabilityBroker and confirm parity
    const webMountEl = doc.createElement("div");
    doc.body.appendChild(webMountEl);
    const webCards: Array<Record<string, unknown>> = [];
    const authKeys = generateEd25519KeyPair();
    const webBroker = new CapabilityBroker({
      manifest: signedReader.manifest,
      userId: "user-nguyen",
      channelId: "chan-general",
      authPrivateKeyHex: authKeys.privateKeyHex,
      authPublicKeyHex: authKeys.publicKeyHex,
      onPostCard: (card) => webCards.push(card),
    });
    let webSandbox!: WasmCappSandbox;
    const webRenderer = new ShadowDomRenderer(webMountEl, {
      bundleReader: signedReader,
      mintGestureToken: () => webBroker.gestures.mint(),
      sendControlMessage: (b) => webSandbox.receiveHostMessage(b),
    });
    webSandbox = await WasmCappSandbox.create(signedReader.readFile("dist/app.wasm"), {
      onCommit: (pkt) => webRenderer.applyCommit(pkt),
      onCapCall: (callBytes) => {
        void webBroker.handleCapCallBytes(callBytes).then((res) => {
          if (res) webSandbox.receiveHostMessage(res);
        });
      },
    });
    try {
      webSandbox.mount({
        instanceId: "conf-web-1",
        platform: "web",
        hostVersion: "2.4.0",
        supportedFeatures: ["surface2d", "chat_card_post"],
        user: { scopedId: "user-nguyen", displayName: "Nguyen" },
        channel: { scopedId: "chan-general", type: "channel" },
      });
      await new Promise((r) => setTimeout(r, 20));
      const buttons = Array.from(webRenderer.getShadowRoot().querySelectorAll("button")) as unknown as HTMLButtonElement[];
      const incBtn = buttons.find((b) => b.textContent?.includes("Cleared Blockers"));
      const shareBtn = buttons.find((b) => b.textContent === "Share to Chat");
      const inp = webRenderer.getShadowRoot().querySelector("input[type='text']") as unknown as HTMLInputElement;
      assert.ok(incBtn && shareBtn && inp);
      incBtn.click();
      inp.value = "tiếng Việt";
      inp.dispatchEvent(new win.Event("input") as unknown as Event);
      shareBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(webBroker.kv.get("count"), "1");
      assert.equal(webCards.length, 1);
      assert.equal(webCards[0]?.title, "Standup Progress");
      assert.equal(webCards[0]?.subtitle, "Nguyen: 1 items completed");
      assert.equal(webCards[0]?.body, "tiếng Việt");
      assert.equal(webRenderer.getHostTree().nodeCount, nativeRes.node_count);
    } finally {
      webSandbox.unmount();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("End-to-End Cross-Platform Conformance: C counter-c -> .mza -> Native WAMR -> Web Shadow DOM + WasmCappSandbox parity", async () => {
  const doctorReport = runDoctor(counterCDir);
  assert.equal(doctorReport.ok, true, `Doctor failed: ${JSON.stringify(doctorReport.findings)}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-conf-c-"));
  try {
    const unsignedPath = path.join(tmpDir, "counter-c.unsigned.mza");
    const signedPath = path.join(tmpDir, "counter-c.signed.mza");
    const devKeyPath = path.join(tmpDir, "dev.json");
    const regKeyPath = path.join(tmpDir, "reg.json");
    const keysJsonPath = path.join(tmpDir, "trusted-keys.json");

    await buildProject(counterCDir, unsignedPath);

    const devKp = generateEd25519KeyPair();
    const regKp = generateEd25519KeyPair();
    fs.writeFileSync(devKeyPath, JSON.stringify(devKp));
    fs.writeFileSync(regKeyPath, JSON.stringify(regKp));
    fs.writeFileSync(
      keysJsonPath,
      JSON.stringify({
        developer: { [devKp.keyIdHex]: devKp.publicKeyHex },
        registry: { [regKp.keyIdHex]: regKp.publicKeyHex },
      })
    );

    signCommand({
      inputPath: unsignedPath,
      outPath: signedPath,
      devKeyPath,
      registryKeyPath: regKeyPath,
    });

    const rawOut = execFileSync(conformanceRunnerBin, ["--verify-counter-c", signedPath, keysJsonPath], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const nativeRes = JSON.parse(rawOut) as {
      manifest_id: string;
      wasm_engine_mode: string;
      commit_seq: number;
      node_count: number;
      kv_count: string;
      posted_cards: Array<{ title: string; subtitle: string }>;
      commits_b64: string[];
    };

    assert.equal(nativeRes.manifest_id, "ai.mezon.counter-c");
    assert.equal(nativeRes.wasm_engine_mode, expectedEngineMode);
    assert.equal(nativeRes.kv_count, "2");
    assert.equal(nativeRes.posted_cards.length, 1);
    assert.equal(nativeRes.posted_cards[0]?.title, "Counter Update");
    assert.equal(nativeRes.posted_cards[0]?.subtitle, "Nguyen: 2");

    const win = new Window();
    const doc = win.document as unknown as Document;
    const mountEl = doc.createElement("div");
    doc.body.appendChild(mountEl);

    const signedReader = openMza(new Uint8Array(fs.readFileSync(signedPath)), {
      trustedDeveloperKeys: new Map([[devKp.keyIdHex, devKp.publicKeyHex]]),
      trustedRegistryKeys: new Map([[regKp.keyIdHex, regKp.publicKeyHex]]),
    });

    const replayRenderer = new ShadowDomRenderer(mountEl, {
      sendControlMessage: () => {},
      bundleReader: signedReader,
    });
    for (const b64 of nativeRes.commits_b64) {
      replayRenderer.applyCommit(new Uint8Array(Buffer.from(b64, "base64")));
    }
    assert.equal(replayRenderer.getHostTree().commitSeq, nativeRes.commit_seq);
    assert.equal(replayRenderer.getHostTree().nodeCount, nativeRes.node_count);

    // Parity check inside WasmCappSandbox
    const webMount = doc.createElement("div");
    doc.body.appendChild(webMount);
    const webCards: Array<Record<string, unknown>> = [];
    const authKeys = generateEd25519KeyPair();
    const broker = new CapabilityBroker({
      manifest: signedReader.manifest,
      userId: "user-nguyen",
      channelId: "chan-general",
      authPrivateKeyHex: authKeys.privateKeyHex,
      authPublicKeyHex: authKeys.publicKeyHex,
      onPostCard: (card) => webCards.push(card),
    });
    let sandbox!: WasmCappSandbox;
    const webRenderer = new ShadowDomRenderer(webMount, {
      bundleReader: signedReader,
      mintGestureToken: () => broker.gestures.mint(),
      sendControlMessage: (b) => sandbox.receiveHostMessage(b),
    });
    sandbox = await WasmCappSandbox.create(signedReader.readFile("dist/app.wasm"), {
      onCommit: (pkt) => webRenderer.applyCommit(pkt),
      onCapCall: (callBytes) => {
        void broker.handleCapCallBytes(callBytes).then((res) => {
          if (res) sandbox.receiveHostMessage(res);
        });
      },
    });
    try {
      sandbox.mount({
        instanceId: "conf-counter-c-web",
        platform: "web",
        hostVersion: "2.4.0",
        supportedFeatures: ["surface2d", "chat_card_post"],
        user: { scopedId: "user-nguyen", displayName: "Nguyen" },
        channel: { scopedId: "chan-general", type: "channel" },
      });
      await new Promise((r) => setTimeout(r, 15));
      const buttons = Array.from(webRenderer.getShadowRoot().querySelectorAll("button")) as unknown as HTMLButtonElement[];
      const incBtn = buttons.find((b) => b.textContent?.includes("Increment"));
      const shareBtn = buttons.find((b) => b.textContent?.includes("Share Count"));
      assert.ok(incBtn && shareBtn);
      incBtn.click();
      incBtn.click();
      shareBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(broker.kv.get("count"), "2");
      assert.equal(webCards.length, 1);
      assert.equal(webCards[0]?.subtitle, "Nguyen: 2");
    } finally {
      sandbox.unmount();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Adversarial conformance matrix: revocation kill-switch, wire fuzzing, and forbidden Wasm imports", async () => {
  const devKp = generateEd25519KeyPair();
  const regKp = generateEd25519KeyPair();
  const manifest = JSON.parse(fs.readFileSync(path.join(standupDir, "mezon.app.json"), "utf8"));
  const minimalWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const signed = packMza(
    manifest,
    [{ path: "dist/app.wasm", data: minimalWasm }],
    {
      developerPrivateKeyHex: devKp.privateKeyHex,
      developerPublicKeyHex: devKp.publicKeyHex,
      registryPrivateKeyHex: regKp.privateKeyHex,
      registryPublicKeyHex: regKp.publicKeyHex,
    }
  );
  const trustedReg = new Map([[regKp.keyIdHex, regKp.publicKeyHex]]);
  const trustedDev = new Map([[devKp.keyIdHex, devKp.publicKeyHex]]);

  // Kill-switch revokes version_code 12
  const revList = signRevocationList(
    {
      version: 1,
      issued_at: 1000,
      entries: [{ app_id: "ai.mezon.standup-bot", max_revoked_version_code: 12, reason: "Quarantined" }],
    },
    regKp.keyIdHex,
    regKp.privateKeyHex
  );
  const revEntries = verifyRevocationList(revList, trustedReg);
  assert.throws(
    () => openMza(signed, { trustedDeveloperKeys: trustedDev, trustedRegistryKeys: trustedReg, revocations: revEntries }),
    BundleSecurityError
  );

  // Wire fuzzing: > maxNodes rejected atomically
  const win = new Window();
  const doc = win.document as unknown as Document;
  const el = doc.createElement("div");
  const renderer = new ShadowDomRenderer(el, { sendControlMessage: () => {} });
  const ops: PatchOpInput[] = [];
  for (let i = 1; i <= STANDARD_LIMITS.maxNodes + 5; i++) {
    ops.push({ op: Opcode.CREATE_NODE, nodeId: i, kind: NodeKind.TEXT, parentId: 0, index: i - 1 });
  }
  assert.throws(() => renderer.applyCommit(encodeCommit(1, 0, ops)));
  assert.equal(renderer.getHostTree().nodeCount, 1);
  assert.equal(TypeTag.BOOL, 1);

  // Non-"mezon" Wasm import rejected before instantiation
  // (module (import "wasi_snapshot_preview1" "fd_write" (func (param i32))))
  const badImportWasm = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x05, 0x01, 0x60, 0x01, 0x7f, 0x00,
    0x02, 0x23, 0x01,
    0x16, ...Buffer.from("wasi_snapshot_preview1"),
    0x08, ...Buffer.from("fd_write"),
    0x00, 0x00,
  ]);
  await assert.rejects(() => WasmCappSandbox.create(badImportWasm), WasmSandboxError);
});

test("Cross-Platform Surface2D MZ2D Binary Conformance: TS <-> Native C/C++ round-trip", () => {
  const frameBytes = encodeSurface2dFrame({
    nodeId: 42,
    frameSeq: 7,
    commands: [
      { op: Surface2dOp.CLEAR, colorRgba: 0x101218ff },
      { op: Surface2dOp.SAVE },
      { op: Surface2dOp.TRANSFORM, a: 1, b: 0, c: 0, d: 1, tx: 12, ty: 8 },
      {
        op: Surface2dOp.FILL_RECT,
        x: 4,
        y: 6,
        w: 120,
        h: 32,
        radius: 6,
        colorRgba: 0x5865f2ff,
      },
      {
        op: Surface2dOp.DRAW_TEXT,
        x: 10,
        y: 26,
        sizeDp: 14,
        colorRgba: 0xffffffff,
        text: "Tiếng Việt MZ2D!",
      },
      { op: Surface2dOp.RESTORE },
    ],
  });

  const rawOut = execFileSync(
    conformanceRunnerBin,
    ["--verify-surface2d-b64", Buffer.from(frameBytes).toString("base64")],
    { cwd: repoRoot, encoding: "utf8" }
  );

  const nativeOut = JSON.parse(rawOut) as {
    node_id: number;
    frame_seq: number;
    command_count: number;
    reencoded_b64: string;
  };
  assert.equal(nativeOut.node_id, 42);
  assert.equal(nativeOut.frame_seq, 7);
  assert.equal(nativeOut.command_count, 6);

  const roundTripped = decodeSurface2dFrame(new Uint8Array(Buffer.from(nativeOut.reencoded_b64, "base64")));
  assert.equal(roundTripped.nodeId, 42);
  assert.equal(roundTripped.frameSeq, 7);
  assert.equal(roundTripped.commands.length, 6);
  assert.equal(roundTripped.commands[0]?.op, Surface2dOp.CLEAR);
  assert.equal(roundTripped.commands[3]?.op, Surface2dOp.FILL_RECT);
  assert.equal(roundTripped.commands[4]?.op, Surface2dOp.DRAW_TEXT);
  if (roundTripped.commands[4]?.op === Surface2dOp.DRAW_TEXT) {
    assert.equal(roundTripped.commands[4].text, "Tiếng Việt MZ2D!");
  }
});

test("Cross-Platform Remote Video Conformance: C Wasm Capp -> .mza -> Native WAMR -> Web Shadow DOM replay", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-conf-video-"));
  try {
    const appDir = path.join(tmpDir, "chess-video-app");
    initProject(appDir, "ai.mezon.conf-chess-video", "c");
    const manifestPath = path.join(appDir, "mezon.app.json");
    const manifestJson = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, any>;
    manifestJson.capabilities.sfu_remote_video = true;
    fs.writeFileSync(manifestPath, JSON.stringify(manifestJson, null, 2));

    fs.writeFileSync(
      path.join(appDir, "src/app.c"),
      `#include "mezon_capp.h"

static uint32_t g_commit_seq = 1;
static int32_t g_has_tile = 0;
static MzaCommit g_commit;

static int contains_str(const char *hay, uint32_t hlen, const char *needle) {
    uint32_t nlen = mza_cstr_len(needle);
    if (nlen == 0 || nlen > hlen) return 0;
    for (uint32_t i = 0; i + nlen <= hlen; ++i) {
        uint32_t ok = 1;
        for (uint32_t j = 0; j < nlen; ++j) {
            if (hay[i + j] != needle[j]) { ok = 0; break; }
        }
        if (ok) return 1;
    }
    return 0;
}

static void apply_video_json(const char *json, uint32_t len) {
    char track_id[64];
    int32_t has_tid = mza_json_extract_string(json, len, "trackId", track_id, sizeof(track_id));
    int32_t active = (has_tid > 0) &&
        contains_str(json, len, "\\"callActive\\":true") &&
        contains_str(json, len, "\\"enabled\\":true") &&
        !contains_str(json, len, "\\"muted\\":true");
    if (active == g_has_tile) return;
    g_has_tile = active;

    mza_commit_init(&g_commit, g_commit_seq++, 0);
    if (active) {
        mza_set_text(&g_commit, 2, "Camera Live", 0);
        mza_create_node(&g_commit, 3, MZA_NODE_VIDEO_TILE, 1, 1);
        mza_patch_begin(&g_commit, 3);
        mza_prop_str(&g_commit, MZA_PROP_TRACK_ID, track_id);
        mza_prop_i32(&g_commit, MZA_PROP_VIDEO_FIT, MZA_VIDEO_FIT_CONTAIN);
        mza_prop_bool(&g_commit, MZA_PROP_MIRROR, 1);
        mza_prop_i32(&g_commit, MZA_PROP_VIDEO_QUALITY, MZA_VIDEO_QUALITY_HIGH);
        mza_prop_size_dp(&g_commit, MZA_PROP_WIDTH, 240.0f);
        mza_prop_size_dp(&g_commit, MZA_PROP_HEIGHT, 135.0f);
        mza_patch_end(&g_commit);
    } else {
        mza_set_text(&g_commit, 2, "No Video", 0);
        mza_destroy_subtree(&g_commit, 3);
    }
    mza_commit_send(&g_commit);
}

__attribute__((export_name("capp_mount")))
void capp_mount(int32_t cfg_ptr, int32_t cfg_len) {
    (void)cfg_ptr;
    (void)cfg_len;
    mza_commit_init(&g_commit, g_commit_seq++, 0);
    mza_create_node(&g_commit, 1, MZA_NODE_COLUMN, 0, 0);
    mza_patch_begin(&g_commit, 1);
    mza_prop_token(&g_commit, MZA_PROP_GAP, MZA_TOKEN_SPACE_SM);
    mza_prop_size_fill(&g_commit, MZA_PROP_WIDTH);
    mza_patch_end(&g_commit);

    mza_create_node(&g_commit, 2, MZA_NODE_TEXT, 1, 0);
    mza_set_text(&g_commit, 2, "No Video", 0);
    mza_commit_send(&g_commit);

    mza_cap_call(1, MZA_CAP_MEDIA, 4, 0, "{}");
}

__attribute__((export_name("capp_on_host_message")))
void capp_on_host_message(int32_t msg_ptr, int32_t msg_len) {
    MzaHostMsg msg;
    if (mza_parse_host_msg((const uint8_t *)(uintptr_t)msg_ptr, (uint32_t)msg_len, &msg) != 0) {
        return;
    }
    if ((msg.type == MZA_MSG_CAP_STREAM_CHUNK || msg.type == MZA_MSG_CAP_RESULT) &&
        msg.req_id == 1 && msg.payload && msg.payload_len > 0) {
        apply_video_json((const char *)msg.payload, msg.payload_len);
    }
}
`,
      "utf8"
    );

    const doctor = runDoctor(appDir);
    assert.equal(doctor.ok, true, JSON.stringify(doctor.findings));

    const built = await buildProject(appDir);
    const rawOut = execFileSync(conformanceRunnerBin, ["--verify-remote-video", built.mzaPath], {
      cwd: repoRoot,
      encoding: "utf8",
    });

    const nativeOut = JSON.parse(rawOut) as {
      manifest_id: string;
      wasm_engine_mode: string;
      commit_seq: number;
      node_count: number;
      bindings_active: Array<{
        nodeId: number;
        trackId: string | null;
        authorized: boolean;
        fit: string;
        mirror: boolean;
        quality: string;
        rect: { width: number; height: number };
      }>;
      bindings_disabled: Array<unknown>;
      commits_b64: string[];
    };

    assert.equal(nativeOut.manifest_id, "ai.mezon.conf-chess-video");
    assert.equal(nativeOut.wasm_engine_mode, expectedEngineMode);
    assert.equal(nativeOut.bindings_active.length, 1);
    assert.equal(nativeOut.bindings_active[0]?.trackId, "track-cam-1");
    assert.equal(nativeOut.bindings_active[0]?.authorized, true);
    assert.equal(nativeOut.bindings_active[0]?.fit, "contain");
    assert.equal(nativeOut.bindings_active[0]?.mirror, true);
    assert.equal(nativeOut.bindings_active[0]?.quality, "high");
    assert.ok((nativeOut.bindings_active[0]?.rect.width ?? 0) > 0);
    assert.ok((nativeOut.bindings_active[0]?.rect.height ?? 0) > 0);
    assert.equal(nativeOut.bindings_disabled.length, 0);
    assert.ok(nativeOut.commits_b64.length >= 3);

    const win = new Window();
    const doc = win.document as unknown as Document;
    const mountEl = doc.createElement("div");
    doc.body.appendChild(mountEl);

    const streamObj = new win.MediaStream();
    const renderer = new ShadowDomRenderer(mountEl, {
      sendControlMessage: () => {},
      limits: STANDARD_LIMITS,
      sfuRemoteVideoEnabled: true,
      resolveRemoteVideoStream: (tid) => (tid === "track-cam-1" ? streamObj : null),
    });

    renderer.setAuthorizedRemoteVideoTracks(["track-cam-1"]);
    renderer.applyCommit(new Uint8Array(Buffer.from(nativeOut.commits_b64[0]!, "base64")));
    renderer.applyCommit(new Uint8Array(Buffer.from(nativeOut.commits_b64[1]!, "base64")));

    const videoEl = renderer.getElement(nativeOut.bindings_active[0]!.nodeId) as unknown as HTMLVideoElement & {
      srcObject: unknown;
    };
    assert.equal(videoEl.tagName.toLowerCase(), "video");
    assert.equal(videoEl.muted, true);
    assert.equal(videoEl.dataset.trackId, "track-cam-1");
    assert.equal(videoEl.dataset.videoFit, "contain");
    assert.equal(videoEl.dataset.mirror, "true");
    assert.equal(videoEl.dataset.videoQuality, "high");
    assert.equal(videoEl.dataset.videoState, "active");
    assert.equal(videoEl.srcObject, streamObj);

    renderer.setAuthorizedRemoteVideoTracks([]);
    for (let i = 2; i < nativeOut.commits_b64.length; i++) {
      renderer.applyCommit(new Uint8Array(Buffer.from(nativeOut.commits_b64[i]!, "base64")));
    }
    assert.equal(renderer.getHostTree().commitSeq, nativeOut.commit_seq);
    assert.equal(renderer.getHostTree().nodeCount, nativeOut.node_count);
    assert.equal(renderer.getBoundVideoTiles().length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Cross-Platform Turn-Based Chess Conformance: 2x Native WAMR (Rust chess-match) -> Web Shadow DOM", async () => {
  const chessDir = path.join(repoRoot, "examples/chess-match");
  const doctor = runDoctor(chessDir);
  assert.equal(doctor.ok, true, JSON.stringify(doctor.findings));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-conf-chess-"));
  try {
    const built = await buildProject(chessDir, path.join(tmpDir, "chess.mza"));
    const rawOut = execFileSync(conformanceRunnerBin, ["--verify-chess-turns", built.mzaPath], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const res = JSON.parse(rawOut) as {
      manifest_id: string;
      wasm_engine_mode: string;
      final_seq: number;
      final_turn: string;
      last_move: string;
      white_commit_seq: number;
      black_commit_seq: number;
      white_node_count: number;
      white_posted_cards: Array<{ title: string; subtitle: string; body?: string }>;
      white_video_bindings: Array<{ nodeId: number; trackId: string | null; authorized: boolean }>;
      white_commits_b64: string[];
    };

    assert.equal(res.manifest_id, "ai.mezon.chess-match");
    assert.equal(res.wasm_engine_mode, expectedEngineMode);
    assert.equal(res.final_seq, 3);
    assert.equal(res.final_turn, "white");
    assert.equal(res.last_move, "e7->e5");
    assert.ok(res.white_commit_seq >= 4);
    assert.ok(res.black_commit_seq >= 4);
    assert.equal(res.white_posted_cards.length, 1);
    assert.equal(res.white_posted_cards[0]?.title, "Chess Match (#3)");
    assert.equal(res.white_posted_cards[0]?.body, "Last move: e7->e5");
    assert.equal(res.white_video_bindings.length, 1);
    assert.equal(res.white_video_bindings[0]?.trackId, "cam-black");
    assert.equal(res.white_video_bindings[0]?.authorized, true);

    const win = new Window();
    const doc = win.document as unknown as Document;
    const mountEl = doc.createElement("div");
    doc.body.appendChild(mountEl);

    const streamObj = new win.MediaStream();
    const renderer = new ShadowDomRenderer(mountEl, {
      sendControlMessage: () => {},
      limits: STANDARD_LIMITS,
      sfuRemoteVideoEnabled: true,
      resolveRemoteVideoStream: (tid) => (tid === "cam-black" ? streamObj : null),
    });
    renderer.setAuthorizedRemoteVideoTracks(["cam-black"]);

    for (const b64 of res.white_commits_b64) {
      renderer.applyCommit(new Uint8Array(Buffer.from(b64, "base64")));
    }

    assert.equal(renderer.getHostTree().commitSeq, res.white_commit_seq);
    assert.equal(renderer.getHostTree().nodeCount, res.white_node_count);

    const buttons = Array.from(renderer.getShadowRoot().querySelectorAll("button")) as unknown as HTMLButtonElement[];
    const sqE4 = buttons.find((b) => b.getAttribute("aria-label") === "square-e4");
    const sqE5 = buttons.find((b) => b.getAttribute("aria-label") === "square-e5");
    assert.equal(sqE4?.textContent, "\u2659");
    assert.equal(sqE5?.textContent, "\u265F");

    const videos = Array.from(renderer.getShadowRoot().querySelectorAll("video")) as unknown as HTMLVideoElement[];
    assert.equal(videos.length, 1);
    assert.equal(videos[0]?.dataset.trackId, "cam-black");
    assert.equal(videos[0]?.muted, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
