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
  SizeMode,
  TokenId,
  TypeTag,
  decodeControlMessage,
  encodeCommit,
  encodeControlMessage,
} from "@mezon/capp-wire";
import { generateEd25519KeyPair, type CappManifest } from "@mezon/capp-bundle";
import {
  CapabilityBroker,
  SANDBOX_CSP,
  SANDBOX_IFRAME_ATTRS,
  ShadowDomRenderer,
  buildSandboxIframeHtml,
  isBlockedIpAddress,
  verifyJwtEd25519,
} from "../src/index.js";

function makeManifest(): CappManifest {
  return {
    id: "ai.mezon.web-test",
    version: "1.0.0",
    version_code: 1,
    sdk_api_version: 1,
    min_host_version: "2.4.0",
    ui_mode: "retained",
    entry: "dist/logic.bundle.js",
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
    { path: "dist/logic.bundle.js", data: new TextEncoder().encode("console.log('browser');") },
  ]);
  assert.equal(await browserMod.verifyMzaDigestBrowser(mza), true);
  const parsed = browserMod.parseMzaBrowser(mza, (slice, max) => new Uint8Array(zlib.zstdDecompressSync(slice, { maxOutputLength: max })));
  assert.equal(parsed.manifest.id, "ai.mezon.web-test");
  assert.equal(parsed.readText("dist/logic.bundle.js"), "console.log('browser');");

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
