import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import {
  CapId,
  CapStatus,
  ControlMsgType,
  EventKind,
  NodeKind,
  Opcode,
  PropId,
  STANDARD_LIMITS,
  SizeMode,
  Surface2dOp,
  TokenId,
  TypeTag,
  VideoFit,
  VideoQuality,
  decodeControlMessage,
  encodeCommit,
  encodeControlMessage,
  encodeSurface2dFrame,
} from "@mezon/capp-wire";
import { generateEd25519KeyPair, type CappManifest } from "@mezon/capp-bundle";
import {
  CapabilityBroker,
  CoreWasmComputeRunner,
  SANDBOX_CSP,
  SANDBOX_IFRAME_ATTRS,
  ShadowDomRenderer,
  WasmCappSandbox,
  WasmSandboxError,
  buildSandboxCsp,
  buildSandboxIframeHtml,
  isBlockedIpAddress,
  verifyJwtEd25519,
} from "../src/index.js";
import { BrowserCappHost, validateManifestBrowser } from "../src/browser.js";

function makeManifest(): CappManifest {
  return {
    id: "ai.mezon.web-test",
    version: "1.0.0",
    version_code: 1,
    sdk_api_version: 1,
    min_host_version: "2.4.0",
    ui_mode: "retained",
    entry: "dist/app.wasm",
    requested_tier: "standard",
    capabilities: {
      kv_local_quota_mb: 1,
      auth_audiences: ["https://api.example.com"],
      network_allowlist: ["https://api.example.com"],
      image_proxy_allowlist: ["https://cdn.example.com"],
      chat_card_post: true,
      sfu_audio_meter: false,
      payments: false,
    },
  };
}

test("ShadowDomRenderer renders inside Shadow DOM, handles RTL & IME-safe input, and skips React", () => {
  const win = new Window();
  const doc = win.document as unknown as Document;
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  const outbound: Uint8Array[] = [];
  const renderer = new ShadowDomRenderer(container, {
    sendControlMessage: (b) => outbound.push(b),
    mintGestureToken: () => 0x5555n,
    imageProxyAllowlist: ["https://cdn.example.com"],
  });

  // 1. Render container + text + input + button + image (one allowed, one blocked)
  renderer.applyCommit(
    encodeCommit(1, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.COLUMN, parentId: 0, index: 0 },
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 1,
        props: [
          { propId: PropId.WIDTH, value: { tag: TypeTag.SIZE_SPEC, mode: SizeMode.FILL } },
          { propId: PropId.PADDING_START, value: { tag: TypeTag.TOKEN_ID, value: TokenId.SPACE_LG } },
          { propId: PropId.SURFACE, value: { tag: TypeTag.TOKEN_ID, value: TokenId.SURFACE_CARD } },
        ],
      },
      { op: Opcode.CREATE_NODE, nodeId: 2, kind: NodeKind.INPUT, parentId: 1, index: 0 },
      { op: Opcode.BIND_HANDLER, nodeId: 2, eventKind: EventKind.CHANGE, handlerId: 10 },
      { op: Opcode.CREATE_NODE, nodeId: 3, kind: NodeKind.BUTTON, parentId: 1, index: 1 },
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 3,
        props: [{ propId: PropId.LABEL, value: { tag: TypeTag.STRING_REF, value: "Send" } }],
      },
      { op: Opcode.BIND_HANDLER, nodeId: 3, eventKind: EventKind.PRESS, handlerId: 11 },
      { op: Opcode.CREATE_NODE, nodeId: 4, kind: NodeKind.IMAGE, parentId: 1, index: 2 },
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 4,
        props: [
          { propId: PropId.SRC, value: { tag: TypeTag.STRING_REF, value: "https://tracker.evil/pixel.png" } },
        ],
      },
    ])
  );

  // Encapsulated inside Shadow DOM
  assert.ok(renderer.getShadowRoot());
  assert.equal(container.children.length, 0);
  assert.equal(renderer.getElement(1)?.style.paddingInlineStart, "16px");
  // Unlisted image blocked
  assert.equal(renderer.getElement(4)?.getAttribute("src"), null);

  // Switch theme & RTL
  renderer.setTheme("dark");
  renderer.setDir("rtl");
  assert.equal(container.getAttribute("data-theme"), "dark");
  assert.equal(container.getAttribute("dir"), "rtl");

  // Vietnamese Telex IME composition test
  const inputEl = renderer.getElement(2) as unknown as HTMLInputElement;
  inputEl.dispatchEvent(new win.Event("compositionstart") as unknown as Event);
  inputEl.value = "tiee";
  inputEl.dispatchEvent(new win.Event("input") as unknown as Event);
  // While composing, no CHANGE event should fire yet, and stale SET_TEXT must be dropped
  const eventsBeforeCommit = outbound.filter((b) => decodeControlMessage(b).type === ControlMsgType.UI_EVENT);
  assert.equal(eventsBeforeCommit.length, 0);

  renderer.applyCommit(
    encodeCommit(2, 0, [{ op: Opcode.SET_TEXT, nodeId: 2, text: "stale", expectedRevision: 0 }])
  );
  assert.equal(inputEl.value, "tiee");

  inputEl.value = "tiếng";
  inputEl.dispatchEvent(new win.Event("compositionend") as unknown as Event);
  const changeEvents = outbound
    .map((b) => decodeControlMessage(b))
    .filter((m) => m.type === ControlMsgType.UI_EVENT && m.eventKind === EventKind.CHANGE);
  assert.equal(changeEvents.length, 1);

  // Button click mints gesture token
  renderer.getElement(3)?.click();
  const pressEv = outbound
    .map((b) => decodeControlMessage(b))
    .find((m) => m.type === ControlMsgType.UI_EVENT && m.eventKind === EventKind.PRESS);
  assert.ok(pressEv && pressEv.type === ControlMsgType.UI_EVENT);
  assert.equal(pressEv.userGestureToken, 0x5555n);
});

test("CapabilityBroker enforces auth JWT, SSRF/3xx redirect blocking, KV encryption/quota, and gesture gating", async () => {
  const authKeys = generateEd25519KeyPair();
  const postedCards: Array<Record<string, unknown>> = [];

  const broker = new CapabilityBroker({
    manifest: makeManifest(),
    userId: "user-123",
    channelId: "chan-456",
    authPrivateKeyHex: authKeys.privateKeyHex,
    authPublicKeyHex: authKeys.publicKeyHex,
    onPostCard: (card) => postedCards.push(card),
    netDeps: {
      dnsLookup: async (host) => {
        if (host === "api.example.com") return ["93.184.216.34"];
        if (host === "rebind.example.com") return ["127.0.0.1"];
        return ["93.184.216.34"];
      },
      fetcher: async (url): Promise<{ status: number; headers: Record<string, string>; body: string }> => {
        if (url === "https://api.example.com/ok") {
          return { status: 200, headers: {}, body: '{"hello":"world"}' };
        }
        if (url === "https://api.example.com/redir-evil") {
          return { status: 302, headers: { location: "https://evil.other/steal" }, body: "" };
        }
        if (url === "https://api.example.com/redir-loopback") {
          return { status: 302, headers: { location: "https://127.0.0.1/admin" }, body: "" };
        }
        return { status: 404, headers: {}, body: "" };
      },
    },
  });

  // 1. Auth JWT
  const authRes = await broker.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 1,
      capId: CapId.AUTH,
      methodId: 1,
      userGestureToken: 0n,
      payload: JSON.stringify({ audience: "https://api.example.com" }),
    })
  );
  const authMsg = decodeControlMessage(authRes!);
  assert.equal(authMsg.type, ControlMsgType.CAP_RESULT);
  if (authMsg.type === ControlMsgType.CAP_RESULT) {
    assert.equal(authMsg.status, CapStatus.OK);
    const jwt = JSON.parse(authMsg.payload) as string;
    const claims = verifyJwtEd25519(jwt, authKeys.publicKeyHex, "https://api.example.com");
    assert.equal(claims.app_id, "ai.mezon.web-test");
    assert.notEqual(claims.sub, "user-123"); // Pairwise scoped!
  }

  // 2. SSRF & redirect re-validation
  assert.equal(isBlockedIpAddress("127.0.0.1"), true);
  assert.equal(isBlockedIpAddress("169.254.169.254"), true);
  assert.equal(isBlockedIpAddress("::ffff:10.0.0.1"), true);
  assert.equal(isBlockedIpAddress("93.184.216.34"), false);

  const okNet = await broker.safeFetch("https://api.example.com/ok");
  assert.equal(okNet.status, 200);

  await assert.rejects(
    () => broker.safeFetch("https://api.example.com/redir-evil"),
    (e: any) => e.statusCode === CapStatus.PERMISSION_DENIED
  );
  await assert.rejects(
    () => broker.safeFetch("https://api.example.com/redir-loopback"),
    (e: any) => e.statusCode === CapStatus.PERMISSION_DENIED || e.statusCode === CapStatus.SSRF_BLOCKED
  );

  // 3. KV quota & encryption
  broker.kv.set("k1", "value-1");
  assert.equal(broker.kv.get("k1"), "value-1");
  assert.throws(() => broker.kv.set("big", "x".repeat(2 * 1024 * 1024)), /quota exceeded/);

  // 4. Chat gesture token gating (single-use)
  const noGestureRes = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 2,
        capId: CapId.CHAT,
        methodId: 2,
        userGestureToken: 0n,
        payload: JSON.stringify({ card: { title: "Spam" } }),
      })
    ))!
  );
  assert.equal(noGestureRes.type, ControlMsgType.CAP_RESULT);
  if (noGestureRes.type === ControlMsgType.CAP_RESULT) {
    assert.equal(noGestureRes.status, CapStatus.GESTURE_REQUIRED);
  }

  const tok = broker.gestures.mint();
  const validRes = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 3,
        capId: CapId.CHAT,
        methodId: 2,
        userGestureToken: tok,
        payload: JSON.stringify({ card: { title: "Legit" } }),
      })
    ))!
  );
  assert.equal(validRes.type, ControlMsgType.CAP_RESULT);
  if (validRes.type === ControlMsgType.CAP_RESULT) {
    assert.equal(validRes.status, CapStatus.OK);
  }
  // Replay of same single-use token must fail!
  const replayRes = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 4,
        capId: CapId.CHAT,
        methodId: 2,
        userGestureToken: tok,
        payload: JSON.stringify({ card: { title: "Replay" } }),
      })
    ))!
  );
  if (replayRes.type === ControlMsgType.CAP_RESULT) {
    assert.equal(replayRes.status, CapStatus.GESTURE_REQUIRED);
  }
  assert.equal(postedCards.length, 1);

  // 5. Sandbox iframe CSP verification
  assert.match(SANDBOX_CSP, /connect-src 'none'/);
  assert.equal(SANDBOX_IFRAME_ATTRS.sandbox, "allow-scripts");
  assert.match(buildSandboxIframeHtml("/sandbox.js"), /sandbox\.js/);
});

test("browser-pure host entry has zero node: imports, classifies capp URLs, and parses MZA1", async () => {
  const fs = await import("node:fs");
  const url = await import("node:url");
  const zlib = await import("node:zlib");
  const browserMod = await import("../src/browser.js");
  const { packMza } = await import("@mezon/capp-bundle");

  const browserDistPath = url.fileURLToPath(new URL("../src/browser.js", import.meta.url));
  const browserDist = fs.readFileSync(browserDistPath, "utf8");
  assert.equal(browserDist.includes("node:"), false);

  assert.equal(browserMod.isCappBundleUrl("https://cdn.mezon.ai/apps/poll.mza"), true);
  assert.equal(browserMod.isCappBundleUrl("capp://apps.mezon.ai/standup"), true);
  assert.equal(browserMod.isCappBundleUrl("https://app.mezon.ai/run?ui_mode=retained"), true);
  assert.equal(browserMod.isCappBundleUrl("https://games.example.com/index.html"), false);
  assert.equal(browserMod.resolveCappFetchUrl("capp://apps.mezon.ai/standup"), "https://apps.mezon.ai/standup");

  const mza = packMza(makeManifest(), [
    { path: "dist/app.wasm", data: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]) },
  ]);
  assert.equal(await browserMod.verifyMzaDigestBrowser(mza), true);
  const parsed = browserMod.parseMzaBrowser(mza, (slice, max) => new Uint8Array(zlib.zstdDecompressSync(slice, { maxOutputLength: max })));
  assert.equal(parsed.manifest.id, "ai.mezon.web-test");
  assert.deepEqual(
    Array.from(parsed.readFile("dist/app.wasm")),
    [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
  );

  const win = new Window();
  const doc = win.document as unknown as Document;
  const hostEl = doc.createElement("div");
  const outbound: Uint8Array[] = [];
  const host = new browserMod.BrowserCappHost(hostEl, makeManifest(), (b) => outbound.push(b));
  await host.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 9,
      capId: CapId.KV,
      methodId: 2,
      userGestureToken: 0n,
      payload: JSON.stringify({ key: "k", value: "v" }),
    })
  );
  assert.equal(outbound.length, 1);
  const res = decodeControlMessage(outbound[0]!);
  assert.equal(res.type, ControlMsgType.CAP_RESULT);
});

function buildTinyTestWasmModule(): Uint8Array {
  const sec = (id: number, body: number[]): number[] => {
    const out = [id];
    let n = body.length;
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n > 0) b |= 0x80;
      out.push(b);
    } while (n > 0);
    out.push(...body);
    return out;
  };
  const str = (s: string) => {
    const b = Array.from(Buffer.from(s, "utf8"));
    return [b.length, ...b];
  };
  const vec = (items: number[][]) => [items.length, ...items.flat()];

  const types = sec(1, vec([[0x60, 0x01, 0x7f, 0x01, 0x7f], [0x60, 0x04, 0x7f, 0x7f, 0x7f, 0x7f, 0x01, 0x7f]]));
  const funcs = sec(3, [0x02, 0x00, 0x01]);
  const memory = sec(5, [0x01, 0x00, 0x01]);
  const globals = sec(6, [0x01, 0x7f, 0x01, 0x41, 0x80, 0x08, 0x0b]);
  const exports = sec(
    7,
    vec([
      [...str("memory"), 0x02, 0x00],
      [...str("alloc"), 0x00, 0x00],
      [...str("transform_xor"), 0x00, 0x01],
    ])
  );
  // func 0: alloc(len) -> bump pointer at global 0
  const allocBody = [0x00, 0x23, 0x00, 0x23, 0x00, 0x20, 0x00, 0x6a, 0x24, 0x00, 0x0b];
  // func 1: transform_xor(inPtr, inLen, outPtr, outCap) -> XOR 0x2A
  const xorBody = [
    0x01, 0x01, 0x7f,
    0x02, 0x40,
    0x03, 0x40,
    0x20, 0x04, 0x20, 0x01, 0x4f, 0x0d, 0x01,
    0x20, 0x02, 0x20, 0x04, 0x6a,
    0x20, 0x00, 0x20, 0x04, 0x6a,
    0x2d, 0x00, 0x00, 0x41, 0x2a, 0x73,
    0x3a, 0x00, 0x00,
    0x20, 0x04, 0x41, 0x01, 0x6a, 0x21, 0x04,
    0x0c, 0x00,
    0x0b, 0x0b,
    0x20, 0x01, 0x0b,
  ];
  const code = sec(10, vec([[allocBody.length, ...allocBody], [xorBody.length, ...xorBody]]));
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...types, ...funcs, ...memory, ...globals, ...exports, ...code]);
}

test("ShadowDomRenderer surface2d canvas, CoreWasmComputeRunner, media/payments policies, and WebView manifest rejection", async () => {
  // 1. surface2d DOM & frame tick gating
  const win = new Window();
  const doc = win.document as unknown as Document;
  const hostEl = doc.createElement("div");
  const outbound: Uint8Array[] = [];
  const renderer = new ShadowDomRenderer(hostEl, {
    sendControlMessage: (b) => outbound.push(b),
  });
  renderer.applyCommit(
    encodeCommit(1, 0, [{ op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.SURFACE_2D, parentId: 0, index: 0 }])
  );
  const canvasEl = renderer.getElement(1);
  assert.equal(canvasEl?.tagName.toLowerCase(), "canvas");

  const sPacket = encodeSurface2dFrame({
    nodeId: 1,
    frameSeq: 1,
    commands: [{ op: Surface2dOp.FILL_RECT, x: 0, y: 0, w: 50, h: 50, radius: 0, colorRgba: 0xff0000ff }],
  });
  renderer.applySurface2dPacket(sPacket);
  assert.equal(renderer.getLastSurface2dFrame(1)?.frameSeq, 1);

  assert.equal(renderer.dispatchSurfaceFrameTick(1, 1000, 320, 200), true);
  assert.equal(
    outbound.some((b) => decodeControlMessage(b).type === ControlMsgType.SURFACE_FRAME_TICK),
    true
  );

  // 2. CoreWasmComputeRunner lazy load & typed-array ABI + CapabilityBroker COMPUTE, MEDIA, PAYMENTS
  let loadCalls = 0;
  const runner = new CoreWasmComputeRunner({
    loadBytes: () => {
      loadCalls += 1;
      return buildTinyTestWasmModule();
    },
  });
  assert.equal(loadCalls, 0);
  assert.equal(runner.isLoaded, false);

  const authKeys = generateEd25519KeyPair();
  const manifest: CappManifest = {
    ...makeManifest(),
    capabilities: {
      ...makeManifest().capabilities,
      sfu_audio_meter: true,
      payments: true,
    },
    integrity: { hash_algorithm: "sha256", wasm_compute: "dist/sim.wasm" },
  };
  const broker = new CapabilityBroker({
    manifest,
    platform: "ios",
    userId: "u-ios",
    channelId: "c-1",
    authPrivateKeyHex: authKeys.privateKeyHex,
    authPublicKeyHex: authKeys.publicKeyHex,
    wasmRunner: runner,
    onConfirmPayment: (req) => ({ approved: true, transactionId: `tx-${req.provider}` }),
  });

  // Invoke COMPUTE through CapabilityBroker -> triggers lazy load once
  const compMsg = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 1,
        capId: CapId.COMPUTE,
        methodId: 1,
        userGestureToken: 0n,
        payload: JSON.stringify({
          fnName: "transform_xor",
          inputBase64: Buffer.from([10, 20, 30]).toString("base64"),
        }),
      })
    ))!
  );
  assert.equal(loadCalls, 1);
  assert.equal(runner.isLoaded, true);
  assert.ok(compMsg.type === ControlMsgType.CAP_RESULT && compMsg.status === CapStatus.OK);
  if (compMsg.type === ControlMsgType.CAP_RESULT) {
    const outBytes = Buffer.from(JSON.parse(compMsg.payload).outputBase64, "base64");
    assert.deepEqual(Array.from(outBytes), [10 ^ 0x2a, 20 ^ 0x2a, 30 ^ 0x2a]);
  }

  // Subscribe & stream audio meter, then cancel
  await broker.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 2,
      capId: CapId.MEDIA,
      methodId: 1,
      userGestureToken: 0n,
      payload: "{}",
    })
  );
  const chunks = broker.pushAudioMeterSample({ levelRms: 0.4, peakDb: -6, timestampMs: 22, speaking: true });
  assert.equal(chunks.length, 1);
  await broker.handleCapCallBytes(encodeControlMessage({ type: ControlMsgType.CAP_CANCEL, reqId: 2 }));
  assert.equal(
    broker.pushAudioMeterSample({ levelRms: 0.5, peakDb: -5, timestampMs: 33, speaking: true }).length,
    0
  );

  // Payments on iOS: digital_good with external provider rejected, apple_iap approved & idempotent
  const badPay = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 3,
        capId: CapId.PAYMENTS,
        methodId: 2,
        userGestureToken: broker.gestures.mint(),
        payload: JSON.stringify({
          productId: "gems",
          amountMinor: 500,
          currency: "USD",
          kind: "digital_good",
          provider: "mezon_web_checkout",
          idempotencyKey: "k-bad",
        }),
      })
    ))!
  );
  assert.ok(badPay.type === ControlMsgType.CAP_RESULT && badPay.status === CapStatus.PERMISSION_DENIED);

  const okPay = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 4,
        capId: CapId.PAYMENTS,
        methodId: 2,
        userGestureToken: broker.gestures.mint(),
        payload: JSON.stringify({
          productId: "gems",
          amountMinor: 500,
          currency: "USD",
          kind: "digital_good",
          idempotencyKey: "k-ok",
        }),
      })
    ))!
  );
  assert.ok(okPay.type === ControlMsgType.CAP_RESULT && okPay.status === CapStatus.OK);
  if (okPay.type === ControlMsgType.CAP_RESULT) {
    assert.equal(JSON.parse(okPay.payload).provider, "apple_iap");
  }

  // 3. CSP & WebView manifest rejection
  const csp = buildSandboxCsp({ enableWasm: true });
  assert.match(csp, /'wasm-unsafe-eval'/);
  assert.match(csp, /img-src 'none'; style-src 'none';/);
  assert.throws(
    () =>
      validateManifestBrowser({
        ...makeManifest(),
        ui_mode: "webview",
        entry: "index.html",
      }),
    /ui_mode/
  );
  assert.throws(
    () =>
      validateManifestBrowser({
        ...makeManifest(),
        entry: "index.html",
      }),
    /\.wasm/
  );
  assert.throws(
    () =>
      validateManifestBrowser({
        ...makeManifest(),
        webview: { presentation: "stage" },
      }),
    /WebView mode is not supported/
  );
});

test("ShadowDomRenderer, CapabilityBroker, and BrowserCappHost enforce sfu_remote_video host-direct videoTile", async () => {
  const { BrowserCappHost } = await import("../src/browser.js");
  const win = new Window();
  const doc = win.document as unknown as Document;

  // 1. Fail-closed when sfu_remote_video is disabled
  const deniedContainer = doc.createElement("div");
  const deniedRenderer = new ShadowDomRenderer(deniedContainer, {
    sendControlMessage: () => {},
    sfuRemoteVideoEnabled: false,
  });
  deniedRenderer.applyCommit(
    encodeCommit(1, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.VIDEO_TILE, parentId: 0, index: 0 },
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 1,
        props: [{ propId: PropId.TRACK_ID, value: { tag: TypeTag.STRING_REF, value: "cam-secret" } }],
      },
    ])
  );
  const deniedVideo = deniedRenderer.getElement(1) as unknown as HTMLVideoElement;
  assert.equal(deniedVideo.tagName.toLowerCase(), "video");
  assert.equal(deniedVideo.muted, true);
  assert.equal(deniedVideo.controls, false);
  assert.equal(deniedVideo.dataset.videoState, "denied");
  assert.equal(deniedRenderer.getBoundVideoTiles()[0]?.state, "denied");
  assert.equal(deniedRenderer.getBoundVideoTiles()[0]?.trackId, null);

  // 2. ShadowDomRenderer authorized attach/detach lifecycle
  const fakeStreamA = new win.MediaStream();
  const activeContainer = doc.createElement("div");
  const renderer = new ShadowDomRenderer(activeContainer, {
    sendControlMessage: () => {},
    sfuRemoteVideoEnabled: true,
    resolveRemoteVideoStream: (trackId) => (trackId === "cam-a" ? fakeStreamA : null),
  });
  renderer.setAuthorizedRemoteVideoTracks(["cam-a"]);
  renderer.applyCommit(
    encodeCommit(1, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.VIDEO_TILE, parentId: 0, index: 0 },
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 1,
        props: [
          { propId: PropId.TRACK_ID, value: { tag: TypeTag.STRING_REF, value: "cam-a" } },
          { propId: PropId.VIDEO_FIT, value: { tag: TypeTag.I32, value: VideoFit.CONTAIN } },
          { propId: PropId.MIRROR, value: { tag: TypeTag.BOOL, value: true } },
          { propId: PropId.VIDEO_QUALITY, value: { tag: TypeTag.I32, value: VideoQuality.HIGH } },
        ],
      },
    ])
  );
  const videoEl = renderer.getElement(1) as unknown as HTMLVideoElement & { srcObject: unknown };
  assert.equal(videoEl.muted, true);
  assert.equal(videoEl.dataset.videoState, "active");
  assert.equal(videoEl.dataset.videoFit, "contain");
  assert.equal(videoEl.dataset.mirror, "true");
  assert.equal(videoEl.dataset.videoQuality, "high");
  assert.equal(videoEl.srcObject, fakeStreamA);

  // Spoofed/off track detaches immediately
  renderer.setAuthorizedRemoteVideoTracks([]);
  assert.equal(videoEl.dataset.videoState, "unavailable");
  assert.equal(videoEl.srcObject, null);

  // Re-enabled re-attaches
  renderer.setAuthorizedRemoteVideoTracks(["cam-a"]);
  assert.equal(videoEl.dataset.videoState, "active");
  assert.equal(videoEl.srcObject, fakeStreamA);

  // 3. CapabilityBroker MEDIA methods 3 & 4 + CAP_CANCEL + permission denied
  const authKeys = generateEd25519KeyPair();
  const deniedBroker = new CapabilityBroker({
    manifest: makeManifest(),
    userId: "u1",
    channelId: "c1",
    authPrivateKeyHex: authKeys.privateKeyHex,
    authPublicKeyHex: authKeys.publicKeyHex,
  });
  const deniedResp = decodeControlMessage(
    (await deniedBroker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 10,
        capId: CapId.MEDIA,
        methodId: 3,
        userGestureToken: 0n,
        payload: "{}",
      })
    ))!
  );
  assert.ok(deniedResp.type === ControlMsgType.CAP_RESULT && deniedResp.status === CapStatus.PERMISSION_DENIED);

  const videoManifest: CappManifest = {
    ...makeManifest(),
    capabilities: { ...makeManifest().capabilities, sfu_remote_video: true },
  };
  const broker = new CapabilityBroker({
    manifest: videoManifest,
    userId: "u1",
    channelId: "c1",
    authPrivateKeyHex: authKeys.privateKeyHex,
    authPublicKeyHex: authKeys.publicKeyHex,
  });
  const subRes = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 11,
        capId: CapId.MEDIA,
        methodId: 4,
        userGestureToken: 0n,
        payload: "{}",
      })
    ))!
  );
  assert.ok(subRes.type === ControlMsgType.CAP_RESULT && subRes.status === CapStatus.OK);
  const videoChunks = broker.setRemoteVideoTracks({
    callActive: true,
    tracks: [
      {
        trackId: "cam-a",
        participantScopedId: "p-1",
        displayName: "Peer",
        source: "camera",
        enabled: true,
        muted: false,
      },
    ],
  });
  assert.equal(videoChunks.length, 1);
  assert.equal(broker.isRemoteVideoTrackAuthorized("cam-a"), true);
  assert.equal(broker.isRemoteVideoTrackAuthorized("cam-spoof"), false);

  await broker.handleCapCallBytes(encodeControlMessage({ type: ControlMsgType.CAP_CANCEL, reqId: 11 }));
  assert.equal(broker.setRemoteVideoTracks({ callActive: false, tracks: [] }).length, 0);

  // 4. BrowserCappHost end-to-end stream + DOM binding + maxVideoTiles=0 when disabled
  const disabledHost = new BrowserCappHost(doc.createElement("div"), makeManifest(), () => {});
  assert.throws(
    () =>
      disabledHost.applyCommit(
        encodeCommit(1, 0, [
          { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.VIDEO_TILE, parentId: 0, index: 0 },
        ])
      ),
    /Video tile count exceeds limit 0/
  );

  const hostOutbound: Uint8Array[] = [];
  const browserStream = new win.MediaStream();
  const hostEl = doc.createElement("div");
  const browserHost = new BrowserCappHost(
    hostEl,
    videoManifest,
    (b) => hostOutbound.push(b),
    {
      resolveRemoteVideoStream: (tid) => (tid === "cam-live" ? browserStream : null),
    }
  );
  assert.equal(browserHost.renderer.getHostTree().limits.maxVideoTiles, STANDARD_LIMITS.maxVideoTiles);

  await browserHost.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 21,
      capId: CapId.MEDIA,
      methodId: 4,
      userGestureToken: 0n,
      payload: "{}",
    })
  );
  // Expect CAP_RESULT + initial CAP_STREAM_CHUNK (seq 1)
  assert.equal(hostOutbound.length, 2);
  const initChunk = decodeControlMessage(hostOutbound[1]!);
  assert.ok(initChunk.type === ControlMsgType.CAP_STREAM_CHUNK && initChunk.seq === 1);

  browserHost.applyCommit(
    encodeCommit(1, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.VIDEO_TILE, parentId: 0, index: 0 },
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 1,
        props: [{ propId: PropId.TRACK_ID, value: { tag: TypeTag.STRING_REF, value: "cam-live" } }],
      },
    ])
  );
  const hostVideo = browserHost.renderer.getElement(1) as unknown as HTMLVideoElement & { srcObject: unknown };
  assert.equal(hostVideo.dataset.videoState, "unavailable");

  browserHost.setRemoteVideoTracks({
    callActive: true,
    tracks: [
      {
        trackId: "cam-live",
        participantScopedId: "p-live",
        displayName: "Live User",
        source: "camera",
        enabled: true,
        muted: false,
      },
    ],
  });
  assert.equal(hostVideo.dataset.videoState, "active");
  assert.equal(hostVideo.srcObject, browserStream);
  assert.equal(hostOutbound.length, 4); // ACK_COMMIT + CAP_RESULT + seq 1 + seq 2
});

test("CapabilityBroker CapId.AUTH method 2 returns signed HostSessionAssertion and enforces auth_audiences", async () => {
  const manifest = makeManifest();
  const broker = new CapabilityBroker({
    manifest,
    userId: "u-host-1",
    channelId: "chan-1",
    authPrivateKeyHex: "",
    authPublicKeyHex: "",
    hostSessionAppToken: "host-web-secret",
  });

  const okRes = await broker.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 31,
      capId: CapId.AUTH,
      methodId: 2,
      userGestureToken: 0n,
      payload: JSON.stringify({ forceRefresh: true }),
    })
  );
  const okMsg = decodeControlMessage(okRes!);
  assert.ok(okMsg.type === ControlMsgType.CAP_RESULT && okMsg.status === CapStatus.OK);
  const assertion = JSON.parse(okMsg.payload) as { webAppData: string; user: { id: string } };
  assert.equal(assertion.user.id, "u-host-1");
  assert.ok(assertion.webAppData.includes("hash="));

  const emptyAuthManifest = makeManifest();
  emptyAuthManifest.capabilities.auth_audiences = [];
  const deniedBroker = new CapabilityBroker({
    manifest: emptyAuthManifest,
    userId: "u-host-1",
    channelId: "chan-1",
    authPrivateKeyHex: "",
    authPublicKeyHex: "",
    hostSessionAppToken: "host-web-secret",
  });
  const deniedRes = await deniedBroker.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 32,
      capId: CapId.AUTH,
      methodId: 2,
      userGestureToken: 0n,
      payload: "{}",
    })
  );
  const deniedMsg = decodeControlMessage(deniedRes!);
  assert.ok(deniedMsg.type === ControlMsgType.CAP_RESULT && deniedMsg.status === CapStatus.PERMISSION_DENIED);
});

test("CapabilityBroker and BrowserCappHost enforce sfu_voice_room join, gesture gating, roomKey validation, and streaming", async () => {
  const deniedBroker = new CapabilityBroker({
    manifest: makeManifest(),
    userId: "u1",
    channelId: "c1",
    authPrivateKeyHex: "",
    authPublicKeyHex: "",
  });
  const deniedJoin = decodeControlMessage(
    (await deniedBroker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 40,
        capId: CapId.MEDIA,
        methodId: 5,
        userGestureToken: deniedBroker.gestures.mint(),
        payload: JSON.stringify({ roomKey: "match-1" }),
      })
    ))!
  );
  assert.ok(deniedJoin.type === ControlMsgType.CAP_RESULT && deniedJoin.status === CapStatus.PERMISSION_DENIED);

  const voiceManifest: CappManifest = {
    ...makeManifest(),
    capabilities: { ...makeManifest().capabilities, sfu_voice_room: true },
  };
  const broker = new CapabilityBroker({
    manifest: voiceManifest,
    userId: "u1",
    channelId: "c1",
    authPrivateKeyHex: "",
    authPublicKeyHex: "",
  });

  // Join without gesture -> GESTURE_REQUIRED
  const noGestureJoin = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 41,
        capId: CapId.MEDIA,
        methodId: 5,
        userGestureToken: 0n,
        payload: JSON.stringify({ roomKey: "match-1" }),
      })
    ))!
  );
  assert.ok(noGestureJoin.type === ControlMsgType.CAP_RESULT && noGestureJoin.status === CapStatus.GESTURE_REQUIRED);

  // Invalid roomKey with .. -> INVALID_ARGS
  const badKeyJoin = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 42,
        capId: CapId.MEDIA,
        methodId: 5,
        userGestureToken: broker.gestures.mint(),
        payload: JSON.stringify({ roomKey: "../escape" }),
      })
    ))!
  );
  assert.ok(badKeyJoin.type === ControlMsgType.CAP_RESULT && badKeyJoin.status === CapStatus.INVALID_ARGS);

  // Subscribe + Join + Camera + Screen + Leave
  const subRes = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 43,
        capId: CapId.MEDIA,
        methodId: 10,
        userGestureToken: 0n,
        payload: "{}",
      })
    ))!
  );
  assert.ok(subRes.type === ControlMsgType.CAP_RESULT && subRes.status === CapStatus.OK);

  const okJoin = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 44,
        capId: CapId.MEDIA,
        methodId: 5,
        userGestureToken: broker.gestures.mint(),
        payload: JSON.stringify({ roomKey: "chess:room-1", audio: true, video: false }),
      })
    ))!
  );
  assert.ok(okJoin.type === ControlMsgType.CAP_RESULT && okJoin.status === CapStatus.OK);
  assert.equal(JSON.parse(okJoin.payload).state, "connected");
  assert.equal(JSON.parse(okJoin.payload).roomKey, "chess:room-1");

  const okScreen = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 45,
        capId: CapId.MEDIA,
        methodId: 9,
        userGestureToken: broker.gestures.mint(),
        payload: JSON.stringify({ enabled: true }),
      })
    ))!
  );
  assert.ok(okScreen.type === ControlMsgType.CAP_RESULT && okScreen.status === CapStatus.OK);
  assert.equal(JSON.parse(okScreen.payload).localScreenEnabled, true);

  const pushed = broker.setVoiceSession({
    state: "connected",
    roomKey: "chess:room-1",
    localMicEnabled: true,
    localCameraEnabled: true,
    localScreenEnabled: true,
    participants: [{ participantScopedId: "p2", displayName: "Bob", micEnabled: true, cameraEnabled: true, screenEnabled: false }],
  });
  assert.equal(pushed.length, 1);

  const okLeave = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 46,
        capId: CapId.MEDIA,
        methodId: 6,
        userGestureToken: 0n,
        payload: "{}",
      })
    ))!
  );
  assert.ok(okLeave.type === ControlMsgType.CAP_RESULT && okLeave.status === CapStatus.OK);
  assert.equal(JSON.parse(okLeave.payload).state, "disconnected");

  // BrowserCappHost allows VIDEO_TILE when only sfu_voice_room is enabled
  const out: Uint8Array[] = [];
  const bh = new BrowserCappHost(new Window().document.createElement("div") as unknown as HTMLElement, voiceManifest, (b) => out.push(b));
  assert.equal(bh.renderer.getHostTree().limits.maxVideoTiles, STANDARD_LIMITS.maxVideoTiles);
  await bh.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 47,
      capId: CapId.MEDIA,
      methodId: 10,
      userGestureToken: 0n,
      payload: "{}",
    })
  );
  assert.equal(out.length, 2);
});

test("P0/P1/P2 regressions: fzstd browser openMzaBrowser, IPv6 SSRF filters, KV AAD+key quota, concurrent payment idempotency, unset DOM styles", async () => {
  const browserMod = await import("../src/browser.js");
  const { generateEd25519KeyPair, packMza, signMza } = await import("@mezon/capp-bundle");

  // 1. parseMzaBrowser works without external zlib callback via fzstd, and openMzaBrowser verifies Ed25519 & SHA-256
  const devKp = generateEd25519KeyPair();
  const unsigned = packMza(makeManifest(), [
    { path: "dist/app.wasm", data: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), compress: true },
  ]);
  const signed = signMza(unsigned, {
    developerPrivateKeyHex: devKp.privateKeyHex,
    developerPublicKeyHex: devKp.publicKeyHex,
  });
  const parsedDefault = browserMod.parseMzaBrowser(signed);
  assert.deepEqual(
    Array.from(parsedDefault.readFile("dist/app.wasm")),
    [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
  );

  const opened = await browserMod.openMzaBrowser(signed, {
    trustedDeveloperKeys: new Map([[devKp.keyIdHex, devKp.publicKeyHex]]),
    requireDeveloperSig: true,
    requireRegistrySig: false,
  });
  assert.deepEqual(
    Array.from(opened.readFile("dist/app.wasm")),
    [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
  );

  // Default openMzaBrowser fails closed without a trusted registry countersignature
  await assert.rejects(
    browserMod.openMzaBrowser(signed, {
      trustedDeveloperKeys: new Map([[devKp.keyIdHex, devKp.publicKeyHex]]),
    }),
    /registry.*signature verification failed/i
  );

  // Untrusted key rejected
  await assert.rejects(
    browserMod.openMzaBrowser(signed, {
      trustedDeveloperKeys: new Map(),
      requireDeveloperSig: true,
    }),
    /signature verification failed/i
  );

  // 2. IPv6 SSRF filters (brackets, NAT64, 6to4, site-local, deprecated v4-compat)
  assert.equal(isBlockedIpAddress("[::1]"), true);
  assert.equal(isBlockedIpAddress("0:0:0:0:0:0:0:1"), true);
  assert.equal(isBlockedIpAddress("64:ff9b::10.0.0.1"), true);
  assert.equal(isBlockedIpAddress("2002:7f00:0001::"), true);
  assert.equal(isBlockedIpAddress("fec0::1"), true);
  assert.equal(isBlockedIpAddress("2001:4860:4860::8888"), false);

  // 3. KV AAD & key bytes quota + concurrent payment idempotency
  const kp = generateEd25519KeyPair();
  const payManifest: CappManifest = {
    ...makeManifest(),
    capabilities: { ...makeManifest().capabilities, kv_local_quota_mb: 0.0002, payments: true },
  };
  let confirmCalls = 0;
  const broker = new CapabilityBroker({
    manifest: payManifest,
    platform: "web",
    userId: "u1",
    channelId: "c1",
    authPrivateKeyHex: kp.privateKeyHex,
    authPublicKeyHex: kp.publicKeyHex,
    onConfirmPayment: async () => {
      confirmCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { approved: true, transactionId: `tx-${confirmCalls}` };
    },
  });

  // Huge key exceeds tiny quota even with empty value
  assert.throws(() => broker.kv.set("x".repeat(300), ""), /quota exceeded/i);

  const tok1 = broker.gestures.mint();
  const tok2 = broker.gestures.mint();
  const payPayload = JSON.stringify({
    productId: "pro",
    amountMinor: 500,
    currency: "USD",
    kind: "digital_good",
    idempotencyKey: "same-idem",
  });
  const [res1, res2] = await Promise.all([
    broker.handleCapCallBytes(
      encodeControlMessage({ type: ControlMsgType.CAP_CALL, reqId: 101, capId: CapId.PAYMENTS, methodId: 2, userGestureToken: tok1, payload: payPayload })
    ),
    broker.handleCapCallBytes(
      encodeControlMessage({ type: ControlMsgType.CAP_CALL, reqId: 102, capId: CapId.PAYMENTS, methodId: 2, userGestureToken: tok2, payload: payPayload })
    ),
  ]);
  assert.equal(confirmCalls, 1);
  assert.equal(decodeControlMessage(res1!).type, ControlMsgType.CAP_RESULT);
  assert.equal(decodeControlMessage(res2!).type, ControlMsgType.CAP_RESULT);

  // Mismatched params with same idempotencyKey rejected
  const mismatched = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 103,
        capId: CapId.PAYMENTS,
        methodId: 2,
        userGestureToken: broker.gestures.mint(),
        payload: JSON.stringify({ productId: "other", amountMinor: 999, currency: "USD", kind: "digital_good", idempotencyKey: "same-idem" }),
      })
    ))!
  );
  assert.ok(mismatched.type === ControlMsgType.CAP_RESULT && mismatched.status === CapStatus.INVALID_ARGS);

  // 4. ShadowDomRenderer clears UNSET props and handles destroy+create in same commit
  const win = new Window();
  const doc = win.document as unknown as Document;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const sr = new ShadowDomRenderer(container, { sendControlMessage: () => {} });
  sr.applyCommit(
    encodeCommit(1, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.COLUMN, parentId: 0, index: 0 },
      { op: Opcode.CREATE_NODE, nodeId: 2, kind: NodeKind.BUTTON, parentId: 1, index: 0 },
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 2,
        props: [
          { propId: PropId.LABEL, value: { tag: TypeTag.STRING_REF, value: "Btn" } },
          { propId: PropId.VARIANT, value: { tag: TypeTag.STRING_REF, value: "primary" } },
          { propId: PropId.DISABLED, value: { tag: TypeTag.BOOL, value: true } },
        ],
      },
      { op: Opcode.CREATE_NODE, nodeId: 3, kind: NodeKind.TEXT, parentId: 1, index: 1 },
    ])
  );
  const btnEl = sr.getElement(2) as HTMLButtonElement;
  assert.equal(btnEl.getAttribute("data-variant"), "primary");
  assert.equal(btnEl.disabled, true);

  // Unset VARIANT & DISABLED + destroy node 3 and create node 4 in same commit
  sr.applyCommit(
    encodeCommit(2, 0, [
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 2,
        props: [
          { propId: PropId.VARIANT, value: { tag: TypeTag.UNSET } },
          { propId: PropId.DISABLED, value: { tag: TypeTag.UNSET } },
        ],
      },
      { op: Opcode.DESTROY_SUBTREE, nodeId: 3 },
      { op: Opcode.CREATE_NODE, nodeId: 4, kind: NodeKind.TEXT, parentId: 1, index: 1 },
    ])
  );
  assert.equal(btnEl.hasAttribute("data-variant"), false);
  assert.equal(btnEl.disabled, false);
  const colEl = sr.getElement(1)!;
  assert.equal(colEl.children.length, 2);
  assert.equal((colEl.children[0] as HTMLElement).dataset.nodeId, "2");
  assert.equal((colEl.children[1] as HTMLElement).dataset.nodeId, "4");
});

test("WasmCappSandbox enforces mezon import isolation, runs mount/event/timer ABI, and BrowserCappHost handles CapId.COMPUTE", async () => {
  const leb = (n: number): number[] => {
    const out: number[] = [];
    let v = n >>> 0;
    do {
      let b = v & 0x7f;
      v >>>= 7;
      if (v) b |= 0x80;
      out.push(b);
    } while (v);
    return out;
  };
  const str = (s: string): number[] => {
    const b = Array.from(new TextEncoder().encode(s));
    return [...leb(b.length), ...b];
  };
  const sec = (id: number, body: number[]): number[] => [id, ...leb(body.length), ...body];

  // Minimal guest Wasm: imports mezon.log(i32, i32, i32) & mezon.schedule_timer(i32,i32,i32)->i32;
  // exports memory, capp_alloc, capp_mount, capp_on_host_message, capp_on_timer.
  const msgBytes = Array.from(new TextEncoder().encode("HELLO_WASM"));
  const wasmBytes = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...sec(1, [
      4,
      0x60, 3, 0x7f, 0x7f, 0x7f, 0,       // 0: (i32,i32,i32)->()
      0x60, 3, 0x7f, 0x7f, 0x7f, 1, 0x7f, // 1: (i32,i32,i32)->i32
      0x60, 1, 0x7f, 1, 0x7f,             // 2: (i32)->i32
      0x60, 2, 0x7f, 0x7f, 0,             // 3: (i32,i32)->()
    ]),
    ...sec(2, [
      2,
      ...str("mezon"), ...str("log"), 0, 0,
      ...str("mezon"), ...str("schedule_timer"), 0, 1,
    ]),
    ...sec(3, [4, 2, 3, 3, 0]),
    ...sec(5, [1, 0, 1]),
    ...sec(6, [1, 0x7f, 1, 0x41, 0x80, 0x08, 0x0b]), // bump global = 1024
    ...sec(7, [
      5,
      ...str("memory"), 2, 0,
      ...str("capp_alloc"), 0, 2,
      ...str("capp_mount"), 0, 3,
      ...str("capp_on_host_message"), 0, 4,
      ...str("capp_on_timer"), 0, 5,
    ]),
    ...sec(10, [
      4,
      ...leb(11).concat([0, 0x23, 0, 0x23, 0, 0x20, 0, 0x6a, 0x24, 0, 0x0b]), // capp_alloc
      ...leb(17).concat([0, 0x41, 1, 0x41, 64, 0x41, msgBytes.length, 0x10, 0, 0x41, 1, 0x41, 200, 0x41, 0, 0x10, 1, 0x1a, 0x0b]),
      ...leb(2).concat([0, 0x0b]),
      ...leb(9).concat([0, 0x41, 1, 0x41, 64, 0x41, msgBytes.length, 0x10, 0, 0x0b]),
    ]),
    ...sec(11, [1, 0, 0x41, 64, 0x0b, ...leb(msgBytes.length), ...msgBytes]),
  ]);
  // Re-encode mount length properly (19 bytes)
  const mountBody = [0, 0x41, 1, 0x41, 0xc0, 0x00, 0x41, msgBytes.length, 0x10, 0, 0x41, 1, 0x41, 0xc8, 0x01, 0x41, 0, 0x10, 1, 0x1a, 0x0b];
  const validGuestWasm = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...sec(1, [
      5,
      0x60, 3, 0x7f, 0x7f, 0x7f, 0,       // 0: log
      0x60, 3, 0x7f, 0x7f, 0x7f, 1, 0x7f, // 1: schedule_timer
      0x60, 1, 0x7f, 1, 0x7f,             // 2: capp_alloc
      0x60, 2, 0x7f, 0x7f, 0,             // 3: mount/msg
      0x60, 1, 0x7f, 0,                   // 4: on_timer
    ]),
    ...sec(2, [
      2,
      ...str("mezon"), ...str("log"), 0, 0,
      ...str("mezon"), ...str("schedule_timer"), 0, 1,
    ]),
    ...sec(3, [4, 2, 3, 3, 4]),
    ...sec(5, [1, 0, 1]),
    ...sec(6, [1, 0x7f, 1, 0x41, 0x80, 0x08, 0x0b]),
    ...sec(7, [
      5,
      ...str("memory"), 2, 0,
      ...str("capp_alloc"), 0, 2,
      ...str("capp_mount"), 0, 3,
      ...str("capp_on_host_message"), 0, 4,
      ...str("capp_on_timer"), 0, 5,
    ]),
    ...sec(10, [
      4,
      ...leb(11), 0, 0x23, 0, 0x23, 0, 0x20, 0, 0x6a, 0x24, 0, 0x0b,
      ...leb(mountBody.length), ...mountBody,
      ...leb(2), 0, 0x0b,
      ...leb(11), 0, 0x41, 1, 0x41, 0xc0, 0x00, 0x41, msgBytes.length, 0x10, 0, 0x0b,
    ]),
    ...sec(11, [1, 0, 0x41, 0xc0, 0x00, 0x0b, ...leb(msgBytes.length), ...msgBytes]),
  ]);
  void wasmBytes;

  assert.match(SANDBOX_CSP, /wasm-unsafe-eval/);

  const sandbox = await WasmCappSandbox.create(validGuestWasm);
  sandbox.mount({
    instanceId: "w-1",
    platform: "web",
    hostVersion: "2.4.0",
    supportedFeatures: ["surface2d"],
    user: { scopedId: "u-1", displayName: "Alice" },
    channel: { scopedId: "c-1", type: "channel" },
  });
  assert.equal(sandbox.logs.length, 1);
  assert.equal(sandbox.logs[0]?.message, "HELLO_WASM");
  assert.equal(sandbox.nextTimerDelayMs(), 200);
  assert.equal(sandbox.tickTimers(200), 1);
  assert.equal(sandbox.logs.length, 2);

  // Reject non-"mezon" import module
  const badImportWasm = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...sec(1, [1, 0x60, 0, 0]),
    ...sec(2, [1, ...str("env"), ...str("evil"), 0, 0]),
  ]);
  await assert.rejects(() => WasmCappSandbox.create(badImportWasm), WasmSandboxError);

  // Reject Section 8 (start section)
  const startWasm = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...sec(1, [1, 0x60, 0, 0]),
    ...sec(3, [1, 0]),
    ...sec(8, [0]),
    ...sec(10, [1, 2, 0, 0x0b]),
  ]);
  await assert.rejects(() => WasmCappSandbox.create(startWasm), /start section/);

  // Synchronous memory.grow clamping on unbounded (memory 1)
  const growMount = [0, 0x41, 0x80, 0x08, 0x40, 0x00, 0x41, 0x7f, 0x47, 0x04, 0x40, 0x00, 0x0b, 0x0b];
  const growFixed = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...sec(1, [
      2,
      0x60, 1, 0x7f, 1, 0x7f,
      0x60, 2, 0x7f, 0x7f, 0,
    ]),
    ...sec(3, [3, 0, 1, 1]),
    ...sec(5, [1, 0, 1]),
    ...sec(7, [
      4,
      ...str("memory"), 2, 0,
      ...str("capp_alloc"), 0, 0,
      ...str("capp_mount"), 0, 1,
      ...str("capp_on_host_message"), 0, 2,
    ]),
    ...sec(10, [
      3,
      ...leb(5), 0, 0x41, 0x80, 0x08, 0x0b,
      ...leb(growMount.length), ...growMount,
      ...leb(2), 0, 0x0b,
    ]),
  ]);
  const growSb = await WasmCappSandbox.create(growFixed, { maxHeapBytes: 2 * 1024 * 1024 });
  growSb.mount({
    instanceId: "g-1",
    platform: "web",
    hostVersion: "2.4.0",
    supportedFeatures: [],
    user: { scopedId: "u-1", displayName: "Alice" },
    channel: { scopedId: "c-1", type: "channel" },
  });

  // Reject capp_alloc returning 0
  const nullAllocWasm = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...sec(1, [
      2,
      0x60, 1, 0x7f, 1, 0x7f,
      0x60, 2, 0x7f, 0x7f, 0,
    ]),
    ...sec(3, [3, 0, 1, 1]),
    ...sec(5, [1, 0, 1]),
    ...sec(7, [
      4,
      ...str("memory"), 2, 0,
      ...str("capp_alloc"), 0, 0,
      ...str("capp_mount"), 0, 1,
      ...str("capp_on_host_message"), 0, 2,
    ]),
    ...sec(10, [
      3,
      ...leb(4), 0, 0x41, 0x00, 0x0b,
      ...leb(2), 0, 0x0b,
      ...leb(2), 0, 0x0b,
    ]),
  ]);
  const nullSb = await WasmCappSandbox.create(nullAllocWasm);
  assert.throws(
    () =>
      nullSb.mount({
        instanceId: "n-1",
        platform: "web",
        hostVersion: "2.4.0",
        supportedFeatures: [],
        user: { scopedId: "u-1", displayName: "Alice" },
        channel: { scopedId: "c-1", type: "channel" },
      }),
    /invalid pointer 0/
  );

  // BrowserCappHost handles CapId.COMPUTE
  const win = new Window();
  const doc = win.document as unknown as Document;
  const hostEl = doc.createElement("div");
  const outbound: Uint8Array[] = [];
  const computeManifest: CappManifest = {
    ...makeManifest(),
    integrity: { hash_algorithm: "sha256", wasm_compute: "dist/sim.wasm" },
  };
  const bHost = new BrowserCappHost(hostEl, computeManifest, (b) => outbound.push(b), {
    wasmRunner: {
      invoke: (fnName, input) => {
        assert.equal(fnName, "echo");
        return input.map((b) => b ^ 0x55);
      },
    },
  });
  await bHost.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 42,
      capId: CapId.COMPUTE,
      methodId: 1,
      userGestureToken: 0n,
      payload: JSON.stringify({ fnName: "echo", inputBase64: btoa("abc") }),
    })
  );
  const resMsg = decodeControlMessage(outbound[0]!);
  assert.equal(resMsg.type, ControlMsgType.CAP_RESULT);
  if (resMsg.type === ControlMsgType.CAP_RESULT) {
    assert.equal(resMsg.status, CapStatus.OK);
    const outBin = atob(JSON.parse(resMsg.payload).outputBase64);
    assert.deepEqual(
      Array.from(outBin, (c) => c.charCodeAt(0)),
      [97 ^ 0x55, 98 ^ 0x55, 99 ^ 0x55]
    );
  }
});

test("CapabilityBroker enforces CapId.PERMISSIONS (camera/audio/wallet) and CapId.WALLET sendToken confirmation & idempotency", async () => {
  const keys = generateEd25519KeyPair();
  const permPrompts: string[] = [];
  const walletPrompts: Array<{ recipientId: string; amount: string; token: string; idempotencyKey: string }> = [];
  let approveTransfer = true;
  let grantMode: "once" | "always" = "always";
  let allowPerm = true;

  const manifest: CappManifest = {
    ...makeManifest(),
    capabilities: {
      ...makeManifest().capabilities,
      camera: true,
      audio: false,
      wallet_send_token: true,
    },
  };

  const broker = new CapabilityBroker({
    manifest,
    platform: "android",
    userId: "u-alice",
    channelId: "c-1",
    authPrivateKeyHex: keys.privateKeyHex,
    authPublicKeyHex: keys.publicKeyHex,
    onRequestPermission: async (req) => {
      permPrompts.push(req.scope);
      return { granted: allowPerm, mode: grantMode };
    },
    onConfirmWalletTransfer: async (req) => {
      walletPrompts.push({
        recipientId: req.recipientId,
        amount: req.amount,
        token: req.token,
        idempotencyKey: req.idempotencyKey,
      });
      return { approved: approveTransfer };
    },
    onPickMedia: async () => ({
      assetToken: "cam_1",
      mimeType: "image/jpeg",
      width: 640,
      height: 480,
      byteSize: 100,
    }),
  });

  const call = async (reqId: number, capId: CapId, methodId: number, payload: unknown, gesture = 0n) => {
    const out = await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId,
        capId,
        methodId,
        userGestureToken: gesture,
        payload: JSON.stringify(payload),
      })
    );
    const decoded = decodeControlMessage(out!);
    assert.equal(decoded.type, ControlMsgType.CAP_RESULT);
    return decoded as { status: number; payload: string };
  };

  // 1. Query reflects manifest declarations
  const q1 = await call(1, CapId.PERMISSIONS, 1, { scopes: ["camera", "audio", "wallet.send_token"] });
  assert.equal(q1.status, CapStatus.OK);
  assert.deepEqual(JSON.parse(q1.payload).grants, {
    camera: "prompt",
    audio: "undeclared",
    "wallet.send_token": "prompt",
  });

  // 2. Undeclared scope rejected
  const reqAudio = await call(2, CapId.PERMISSIONS, 2, { scope: "audio" }, broker.gestures.mint());
  assert.equal(reqAudio.status, CapStatus.PERMISSION_DENIED);

  // 3. Gesture required for permission request
  const reqNoGesture = await call(3, CapId.PERMISSIONS, 2, { scope: "camera" }, 0n);
  assert.equal(reqNoGesture.status, CapStatus.GESTURE_REQUIRED);

  // 4. Camera inline prompt on media pick (source: "camera")
  allowPerm = false;
  const camDenied = await call(4, CapId.MEDIA, 2, { source: "camera" }, broker.gestures.mint());
  assert.equal(camDenied.status, CapStatus.PERMISSION_DENIED);
  assert.equal(broker.getPermissionStatus("camera"), "denied");

  // Revoke -> prompt -> grant camera
  const revCam = await call(5, CapId.PERMISSIONS, 3, { scope: "camera" });
  assert.equal(revCam.status, CapStatus.OK);
  assert.equal(broker.getPermissionStatus("camera"), "prompt");
  allowPerm = true;
  const camOk = await call(6, CapId.MEDIA, 2, { source: "camera" }, broker.gestures.mint());
  assert.equal(camOk.status, CapStatus.OK);
  assert.equal(broker.getPermissionStatus("camera"), "granted");

  // 5. Wallet enabled check
  const wEn = await call(7, CapId.WALLET, 1, {});
  assert.equal(wEn.status, CapStatus.OK);
  assert.deepEqual(JSON.parse(wEn.payload), { enabled: true, sendToken: true, permission: "prompt" });

  // 6. Invalid amount (float / zero) rejected
  const badAmt = await call(
    8,
    CapId.WALLET,
    2,
    { recipientId: "u-bob", amount: "12.5", token: "MEZON", purpose: "tip", idempotencyKey: "k-bad" },
    broker.gestures.mint()
  );
  assert.equal(badAmt.status, CapStatus.INVALID_ARGS);

  // 7. Mobile store compliance rejects digital_good via wallet on Android
  const digitalBlocked = await call(
    9,
    CapId.WALLET,
    2,
    { recipientId: "u-bob", amount: "500", token: "MEZON", purpose: "digital_good", idempotencyKey: "k-dig" },
    broker.gestures.mint()
  );
  assert.equal(digitalBlocked.status, CapStatus.PERMISSION_DENIED);

  // 8. Cancel transfer even after permission granted
  grantMode = "always";
  approveTransfer = false;
  const cancelled = await call(
    10,
    CapId.WALLET,
    2,
    { recipientId: "u-bob", amount: "50000", token: "MEZON", purpose: "tip", memo: "Coffee", idempotencyKey: "k-cancel" },
    broker.gestures.mint()
  );
  assert.equal(cancelled.status, CapStatus.PERMISSION_DENIED);
  assert.equal(broker.getPermissionStatus("wallet.send_token"), "granted");

  // 9. Approved transfer requires per-tx confirmation even when permission is already granted
  approveTransfer = true;
  const sent1 = await call(
    11,
    CapId.WALLET,
    2,
    { recipientId: "u-bob", amount: "50000", token: "MEZON", purpose: "tip", memo: "Coffee", idempotencyKey: "k-ok-1" },
    broker.gestures.mint()
  );
  assert.equal(sent1.status, CapStatus.OK);
  const receipt1 = JSON.parse(sent1.payload);
  assert.equal(receipt1.status, "confirmed");
  assert.equal(receipt1.amount, "50000");
  assert.equal(walletPrompts.length, 2);

  // 10. Idempotent replay returns cached receipt without prompting again
  const sentReplay = await call(
    12,
    CapId.WALLET,
    2,
    { recipientId: "u-bob", amount: "50000", token: "MEZON", purpose: "tip", memo: "Coffee", idempotencyKey: "k-ok-1" },
    broker.gestures.mint()
  );
  assert.equal(sentReplay.status, CapStatus.OK);
  assert.equal(JSON.parse(sentReplay.payload).transactionId, receipt1.transactionId);
  assert.equal(walletPrompts.length, 2);

  // 11. Idempotency key reuse with mismatched params fails
  const sentMismatch = await call(
    13,
    CapId.WALLET,
    2,
    { recipientId: "u-bob", amount: "99999", token: "MEZON", purpose: "tip", memo: "Coffee", idempotencyKey: "k-ok-1" },
    broker.gestures.mint()
  );
  assert.equal(sentMismatch.status, CapStatus.INVALID_ARGS);

  // 12. "once" grant is consumed on first camera capture
  grantMode = "once";
  await call(14, CapId.PERMISSIONS, 3, { scope: "camera" });
  const camOnce = await call(15, CapId.MEDIA, 2, { source: "camera" }, broker.gestures.mint());
  assert.equal(camOnce.status, CapStatus.OK);
  assert.equal(broker.getPermissionStatus("camera"), "prompt");

  // 13. Fail-closed camera when onRequestPermission is omitted and status is prompt
  const noPromptBroker = new CapabilityBroker({
    manifest,
    platform: "web",
    userId: "u-alice",
    channelId: "c-1",
    authPrivateKeyHex: keys.privateKeyHex,
    authPublicKeyHex: keys.publicKeyHex,
    onPickMedia: async () => ({ assetToken: "should_not_run", mimeType: "image/jpeg", width: 1, height: 1, byteSize: 1 }),
  });
  const camFailClosed = decodeControlMessage(
    (await noPromptBroker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 16,
        capId: CapId.MEDIA,
        methodId: 2,
        userGestureToken: noPromptBroker.gestures.mint(),
        payload: JSON.stringify({ source: "camera" }),
      })
    ))!
  );
  assert.ok(camFailClosed.type === ControlMsgType.CAP_RESULT && camFailClosed.status === CapStatus.PERMISSION_DENIED);

  // 14. Denied audio / camera blocks sfu_audio_meter and sfu_voice_room join/enable
  const mediaManifest: CappManifest = {
    ...makeManifest(),
    capabilities: {
      ...makeManifest().capabilities,
      sfu_audio_meter: true,
      sfu_voice_room: true,
    },
  };
  const deniedMediaBroker = new CapabilityBroker({
    manifest: mediaManifest,
    platform: "web",
    userId: "u-alice",
    channelId: "c-1",
    authPrivateKeyHex: keys.privateKeyHex,
    authPublicKeyHex: keys.publicKeyHex,
    initialPermissions: {
      audio: { status: "denied" },
      camera: { status: "denied" },
    },
  });
  const deniedMeter = decodeControlMessage(
    (await deniedMediaBroker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 17,
        capId: CapId.MEDIA,
        methodId: 1,
        userGestureToken: 0n,
        payload: "{}",
      })
    ))!
  );
  assert.ok(deniedMeter.type === ControlMsgType.CAP_RESULT && deniedMeter.status === CapStatus.PERMISSION_DENIED);
  const deniedVoice = decodeControlMessage(
    (await deniedMediaBroker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 18,
        capId: CapId.MEDIA,
        methodId: 5,
        userGestureToken: deniedMediaBroker.gestures.mint(),
        payload: JSON.stringify({ roomKey: "room-1", audio: true, video: false }),
      })
    ))!
  );
  assert.ok(deniedVoice.type === ControlMsgType.CAP_RESULT && deniedVoice.status === CapStatus.PERMISSION_DENIED);
});

test("BrowserCappHost enforces manifest booleans, resolveMediaToken, fail-closed camera, once grants, wallet concurrency, and iOS digital_good block", async () => {
  const { validateManifestBrowser } = await import("../src/browser.js");
  const { encodeCommit } = await import("@mezon/capp-wire");

  assert.throws(() =>
    validateManifestBrowser({
      ...makeManifest(),
      capabilities: { ...makeManifest().capabilities, camera: "yes" },
    })
  );

  const manifest: CappManifest = validateManifestBrowser({
    ...makeManifest(),
    capabilities: {
      ...makeManifest().capabilities,
      camera: true,
      audio: true,
      wallet_send_token: true,
      sfu_voice_room: true,
    },
  });
  assert.equal(manifest.capabilities.camera, true);

  const win = new Window();
  const container = win.document.createElement("div") as unknown as HTMLElement;
  const sent: Uint8Array[] = [];
  let releaseWallet!: (v: { approved: boolean; transactionId?: string }) => void;
  let confirmCalls = 0;

  const host = new BrowserCappHost(
    container,
    manifest,
    (bytes) => sent.push(bytes),
    {
      platform: "ios",
      resolveMediaToken: (token) => (token === "tok_abc" ? "data:image/jpeg;base64,AAAA" : null),
      initialPermissions: {
        camera: { status: "granted", mode: "once" },
        "wallet.send_token": { status: "granted", mode: "once" },
      },
      onPickMedia: async () => ({ assetToken: "tok_abc", mimeType: "image/jpeg", width: 10, height: 10, byteSize: 4 }),
      onConfirmWalletTransfer: async () => {
        confirmCalls += 1;
        return new Promise((resolve) => {
          releaseWallet = resolve;
        });
      },
    }
  );

  // resolveMediaToken wires through to ShadowDomRenderer
  host.applyCommit(
    encodeCommit(1, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.IMAGE, parentId: 0, index: 0 },
      {
        op: Opcode.PATCH_PROPS,
        nodeId: 1,
        props: [
          { propId: PropId.SRC, value: { tag: TypeTag.STRING_REF, value: "media://tok_abc" } },
        ],
      },
    ])
  );
  const img = (container as unknown as { shadowRoot: { querySelector: (s: string) => HTMLImageElement | null } }).shadowRoot.querySelector("img");
  assert.ok(img && img.src === "data:image/jpeg;base64,AAAA");

  const mintGesture = () => {
    const fn = (host.renderer as unknown as { opts: { mintGestureToken: () => bigint } }).opts.mintGestureToken;
    return fn();
  };

  const popLastResult = () => {
    const msg = decodeControlMessage(sent.pop()!);
    assert.equal(msg.type, ControlMsgType.CAP_RESULT);
    return msg as { reqId: number; status: number; payload: string };
  };

  // First camera capture consumes "once" grant; second fails closed without onRequestPermission
  await host.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 1,
      capId: CapId.MEDIA,
      methodId: 2,
      userGestureToken: mintGesture(),
      payload: JSON.stringify({ source: "camera" }),
    })
  );
  assert.equal(popLastResult().status, CapStatus.OK);
  assert.equal(host.getPermissionStatus("camera"), "prompt");

  await host.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 2,
      capId: CapId.MEDIA,
      methodId: 2,
      userGestureToken: mintGesture(),
      payload: JSON.stringify({ source: "camera" }),
    })
  );
  assert.equal(popLastResult().status, CapStatus.PERMISSION_DENIED);

  // iOS digital_good blocked
  await host.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 3,
      capId: CapId.WALLET,
      methodId: 2,
      userGestureToken: mintGesture(),
      payload: JSON.stringify({ recipientId: "u-bob", amount: "100", token: "MEZON", purpose: "digital_good", idempotencyKey: "k-ios" }),
    })
  );
  assert.equal(popLastResult().status, CapStatus.PERMISSION_DENIED);

  // Control char in recipientId rejected
  await host.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 4,
      capId: CapId.WALLET,
      methodId: 2,
      userGestureToken: mintGesture(),
      payload: JSON.stringify({ recipientId: "u\nbob", amount: "100", token: "MEZON", purpose: "tip", idempotencyKey: "k-ctl" }),
    })
  );
  assert.equal(popLastResult().status, CapStatus.INVALID_ARGS);

  // Concurrent in-flight wallet deduplication + mismatch rejection
  const p1 = host.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 5,
      capId: CapId.WALLET,
      methodId: 2,
      userGestureToken: mintGesture(),
      payload: JSON.stringify({ recipientId: "u-bob", amount: "500", token: "mezon", purpose: "tip", idempotencyKey: "k-conc" }),
    })
  );
  await new Promise((r) => setTimeout(r, 10));
  const pMismatch = host.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 6,
      capId: CapId.WALLET,
      methodId: 2,
      userGestureToken: mintGesture(),
      payload: JSON.stringify({ recipientId: "u-bob", amount: "999", token: "mezon", purpose: "tip", idempotencyKey: "k-conc" }),
    })
  );
  await pMismatch;
  assert.equal(popLastResult().status, CapStatus.INVALID_ARGS);

  const p2 = host.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 7,
      capId: CapId.WALLET,
      methodId: 2,
      userGestureToken: mintGesture(),
      payload: JSON.stringify({ recipientId: "u-bob", amount: "500", token: "mezon", purpose: "tip", idempotencyKey: "k-conc" }),
    })
  );
  assert.equal(confirmCalls, 1);
  releaseWallet({ approved: true, transactionId: "tx-browser-1" });
  await Promise.all([p1, p2]);
  const resA = popLastResult();
  const resB = popLastResult();
  assert.equal(resA.status, CapStatus.OK);
  assert.equal(resB.status, CapStatus.OK);
  assert.equal(JSON.parse(resA.payload).transactionId, "tx-browser-1");
  assert.equal(JSON.parse(resB.payload).transactionId, "tx-browser-1");
  assert.match(JSON.parse(resA.payload).txHash, /^0x[0-9a-f]{64}$/);
  assert.equal(host.getPermissionStatus("wallet.send_token"), "prompt");
  win.close();
});

test("security audit hardening: SVG asset blocking, Zstd window cap, Wasm table clamping, openDeepLink gesture+scheme", async () => {
  const browserMod = await import("../src/browser.js");
  const { validateAndClampWasmBinary } = await import("../src/wasm-sandbox.js");
  const { CoreWasmComputeRunner } = await import("../src/wasm-compute.js");
  const { packMza, signMza, generateEd25519KeyPair, validateZstdFrameHeader } = await import("@mezon/capp-bundle");
  const { encodeCommit, NodeKind, PropId, TypeTag, Opcode } = await import("@mezon/capp-wire");

  // 1. Zstd frame header declaring windowLog=25 (32 MiB > 8 MiB) rejected before allocation
  const badZstdFrame = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x78, 0x01, 0x00, 0x00]);
  assert.throws(() => validateZstdFrameHeader(badZstdFrame, 8 * 1024 * 1024, 4 * 1024 * 1024), /window size/i);

  // 2. Wasm Section 4 table bombs and table64 rejected; valid small tables clamped
  const pushUleb = (arr: number[], n: number) => {
    let v = n >>> 0;
    do {
      let b = v & 0x7f;
      v >>>= 7;
      if (v !== 0) b |= 0x80;
      arr.push(b);
    } while (v !== 0);
  };
  const mkWasm = (sections: Array<{ id: number; body: number[] }>) => {
    const out = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    for (const s of sections) {
      out.push(s.id);
      pushUleb(out, s.body.length);
      out.push(...s.body);
    }
    return new Uint8Array(out);
  };
  const oversizedTbl = [0x01, 0x70, 0x00];
  pushUleb(oversizedTbl, 70_000);
  assert.throws(() => validateAndClampWasmBinary(mkWasm([{ id: 4, body: oversizedTbl }]), 256), /exceeds ceiling/i);
  assert.throws(() => validateAndClampWasmBinary(mkWasm([{ id: 4, body: [0x01, 0x70, 0x04, 0x01] }]), 256), /table flags/i);
  // Compute runner rejects start section (section 8)
  const startRunner = new CoreWasmComputeRunner({
    loadBytes: () => mkWasm([{ id: 8, body: [0x00] }]),
  });
  await assert.rejects(() => startRunner.ensureLoaded(), /start section/i);

  // 3. SVG asset:// is blocked on host origin instead of minting image/svg+xml blob URL
  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const devKp = generateEd25519KeyPair();
  const regKp = generateEd25519KeyPair();
  const unsigned = packMza(makeManifest(), [
    { path: "dist/app.wasm", data: new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), compress: true },
    { path: "assets/evil.svg", data: svgBytes, compress: false },
    { path: "assets/disguised.png", data: svgBytes, compress: false },
  ]);
  const dualSigned = signMza(unsigned, {
    developerPrivateKeyHex: devKp.privateKeyHex,
    developerPublicKeyHex: devKp.publicKeyHex,
    registryPrivateKeyHex: regKp.privateKeyHex,
    registryPublicKeyHex: regKp.publicKeyHex,
  });
  const openedBundle = await browserMod.openMzaBrowser(dualSigned, {
    trustedDeveloperKeys: new Map([[devKp.keyIdHex, devKp.publicKeyHex]]),
    trustedRegistryKeys: new Map([[regKp.keyIdHex, regKp.publicKeyHex]]),
  });
  const win = new Window();
  const doc = win.document as unknown as Document;
  const hostEl = doc.createElement("div");
  const outMsgs: Uint8Array[] = [];
  const bh = new browserMod.BrowserCappHost(
    hostEl,
    openedBundle.manifest,
    (b) => outMsgs.push(b),
    {},
    openedBundle as any
  );
  bh.applyCommit(
    encodeCommit(1, 0, [
      { op: Opcode.CREATE_NODE, nodeId: 1, kind: NodeKind.IMAGE, parentId: 0, index: 0 },
      { op: Opcode.PATCH_PROPS, nodeId: 1, props: [{ propId: PropId.SRC, value: { tag: TypeTag.STRING_REF, value: "asset://assets/evil.svg" } }] },
      { op: Opcode.CREATE_NODE, nodeId: 2, kind: NodeKind.IMAGE, parentId: 0, index: 1 },
      { op: Opcode.PATCH_PROPS, nodeId: 2, props: [{ propId: PropId.SRC, value: { tag: TypeTag.STRING_REF, value: "asset://assets/disguised.png" } }] },
    ])
  );
  const img1 = bh.renderer.getElement(1) as HTMLImageElement;
  const img2 = bh.renderer.getElement(2) as HTMLImageElement;
  assert.equal(img1.getAttribute("src"), null);
  assert.equal(img1.dataset.blockedSrc, "asset://assets/evil.svg");
  assert.equal(img2.getAttribute("src"), null);
  assert.equal(img2.dataset.blockedSrc, "asset://assets/disguised.png");

  // 4. openDeepLink enforces gesture token and blocks javascript: & recursive install routes
  const popRes = () => {
    for (let i = outMsgs.length - 1; i >= 0; i--) {
      const m = decodeControlMessage(outMsgs[i]!);
      if (m.type === ControlMsgType.CAP_RESULT) return m;
    }
    throw new Error("missing cap result");
  };
  await bh.handleCapCallBytes(
    encodeControlMessage({
      type: ControlMsgType.CAP_CALL,
      reqId: 90,
      capId: CapId.CHAT,
      methodId: 4,
      userGestureToken: 0n,
      payload: JSON.stringify({ target: "https://example.com" }),
    })
  );
  assert.equal(popRes().status, CapStatus.GESTURE_REQUIRED);

  const broker = new CapabilityBroker({
    manifest: makeManifest(),
    userId: "u1",
    channelId: "c1",
    authPrivateKeyHex: devKp.privateKeyHex,
    authPublicKeyHex: devKp.publicKeyHex,
  });
  const jsDl = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 91,
        capId: CapId.CHAT,
        methodId: 4,
        userGestureToken: broker.gestures.mint(),
        payload: JSON.stringify({ target: "javascript:alert(1)" }),
      })
    ))!
  );
  assert.ok(jsDl.type === ControlMsgType.CAP_RESULT && jsDl.status === CapStatus.INVALID_ARGS);
  const instDl = decodeControlMessage(
    (await broker.handleCapCallBytes(
      encodeControlMessage({
        type: ControlMsgType.CAP_CALL,
        reqId: 92,
        capId: CapId.CHAT,
        methodId: 4,
        userGestureToken: broker.gestures.mint(),
        payload: JSON.stringify({ target: "https://mezon.ai/capp/install?url=https://evil.example/a.mza" }),
      })
    ))!
  );
  assert.ok(instDl.type === ControlMsgType.CAP_RESULT && instDl.status === CapStatus.INVALID_ARGS);
  win.close();
});
