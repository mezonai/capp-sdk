import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { CapabilityBroker, ShadowDomRenderer, WasmCappSandbox } from "@mezon/capp-host-web";
import { generateEd25519KeyPair } from "@mezon/capp-bundle";
import { generateMezonWebAppData } from "@mezon/capp-sdk/auth";

const here = path.dirname(fileURLToPath(import.meta.url));
const exampleDir = path.resolve(here, "..");
const wasmPath = path.join(exampleDir, "dist", "app.wasm");
const manifestPath = path.join(exampleDir, "mezon.app.json");

const IMS_BASE = "https://ims-api.nccsoft.vn/api";
const FAKE_IMG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAg=";
const FAKE_FULL = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAk=";

function findButton(shadow, label) {
  return Array.from(shadow.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === label
  );
}

function shadowText(shadow) {
  return shadow.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

async function flushAsync(ms = 40) {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, ms / 6));
  }
}

async function mountHarness({ fetcher, onPickMedia, onRequestPermission, initialKv = {} }) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const wasmBytes = new Uint8Array(fs.readFileSync(wasmPath));
  const authKeys = generateEd25519KeyPair();
  const appToken = "test-ims-app-token";
  const mediaAssets = new Map();
  const postedCards = [];

  const win = new Window({ url: "https://host.mezon.test/" });
  const prevDoc = globalThis.document;
  const prevWindow = globalThis.window;
  globalThis.document = win.document;
  globalThis.window = win;

  const container = win.document.createElement("div");
  win.document.body.appendChild(container);

  let sandbox;
  let renderer;
  let broker;
  let pendingQueue = Promise.resolve();

  const dispatchCapPacket = (pkt) => {
    const copy = pkt.slice();
    pendingQueue = pendingQueue.then(async () => {
      const resp = await broker.handleCapCallBytes(copy);
      if (resp && sandbox) {
        sandbox.receiveHostMessage(resp);
      }
    });
  };

  broker = new CapabilityBroker({
    manifest,
    platform: "web",
    userId: "user-alice",
    channelId: "chan-office-1",
    authPrivateKeyHex: authKeys.privateKeyHex,
    authPublicKeyHex: authKeys.publicKeyHex,
    hostSessionAppToken: appToken,
    getHostSession: () => {
      const authDate = Math.floor(Date.now() / 1000);
      return generateMezonWebAppData({
        appToken,
        queryId: `q_${crypto.randomBytes(4).toString("hex")}`,
        authDate,
        user: {
          id: "user-alice",
          username: "alice.nguyen",
          display_name: "Alice Nguyen",
          avatar_url: "",
        },
      });
    },
    netDeps: {
      dnsLookup: async () => ["203.0.113.10"],
      fetcher,
    },
    onRequestPermission:
      onRequestPermission ??
      (async ({ scope }) => ({
        granted: scope === "camera",
        mode: "always",
      })),
    onPickMedia: async (req) => {
      const res = await onPickMedia(req);
      if (res?.assetToken && res?.dataUrl) {
        mediaAssets.set(res.assetToken, res.dataUrl);
      }
      return res;
    },
    onPostCard: (card) => postedCards.push(card),
    onControlMessage: (bytes) => sandbox?.receiveHostMessage(bytes),
  });

  for (const [k, v] of Object.entries(initialKv)) {
    broker.kv.set(k, v);
  }

  renderer = new ShadowDomRenderer(container, {
    sendControlMessage: (bytes) => sandbox.receiveHostMessage(bytes),
    mintGestureToken: () => broker.gestures.mint(),
    resolveMediaToken: (token) => mediaAssets.get(token) ?? null,
    theme: "dark",
    dir: "ltr",
  });

  sandbox = await WasmCappSandbox.create(wasmBytes, {
    onCommit: (pkt) => renderer.applyCommit(pkt),
    onCapCall: (pkt) => dispatchCapPacket(pkt),
  });

  sandbox.mount({
    instanceId: "inst-ims-1",
    platform: "web",
    hostVersion: "2.4.0",
    supportedFeatures: ["chat_card_post"],
    user: { scopedId: "user-alice", displayName: "Alice Nguyen" },
    channel: { scopedId: "chan-office-1", type: "text" },
  });

  const settle = async () => {
    for (let i = 0; i < 8; i++) {
      await pendingQueue;
      await flushAsync(20);
    }
    await pendingQueue;
  };

  await settle();

  const shadow = container.shadowRoot;
  const cleanup = () => {
    sandbox.unmount();
    win.close();
    globalThis.document = prevDoc;
    globalThis.window = prevWindow;
  };

  return { shadow, broker, postedCards, mediaAssets, settle, cleanup };
}

test("IMS check-in: auto-login, profile, camera capture (media://), high-confidence check-in, and chat card", async () => {
  const calls = [];
  const captureReqs = [];
  const h = await mountHarness({
    fetcher: async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers ?? {}, body: init.body });
      if (url === `${IMS_BASE}/auth/login-mezon` && init.method === "POST") {
        const parsed = JSON.parse(init.body);
        assert.ok(typeof parsed.web_app_data === "string" && parsed.web_app_data.includes("%"), "web_app_data must be percent-encoded");
        const decoded = decodeURIComponent(parsed.web_app_data);
        assert.ok(decoded.includes("user="), "decoded web_app_data should contain user=");
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ accessToken: "tok_1", refreshToken: "ref_1" }),
        };
      }
      if (url === `${IMS_BASE}/user/profile` && init.method === "GET") {
        assert.equal(init.headers.Authorization, "Bearer tok_1");
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            userName: "alice.nguyen",
            surname: "Nguyen",
            name: "Alice",
            emailAddress: "alice@ncc.asia",
          }),
        };
      }
      if (url === `${IMS_BASE}/face-id/check-in` && init.method === "POST") {
        assert.equal(init.headers.Authorization, "Bearer tok_1");
        const parsed = JSON.parse(init.body);
        assert.equal(parsed.img, FAKE_IMG);
        assert.equal(parsed.fullImg, FAKE_FULL);
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            facialRecognitionStatus: "VERIFIED",
            probability: 0.94,
            firstName: "Alice",
            lastName: "Nguyen",
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${init.method} ${url}`);
    },
    onPickMedia: (req) => {
      captureReqs.push(req);
      return {
        assetToken: "cam_tok_1",
        mimeType: "image/jpeg",
        width: 640,
        height: 480,
        byteSize: 4096,
        dataUrl: FAKE_IMG,
        fullDataUrl: FAKE_FULL,
      };
    },
  });

  try {
    assert.equal(h.broker.kv.get("ims_access_token"), "tok_1");
    assert.equal(h.broker.kv.get("ims_refresh_token"), "ref_1");
    assert.match(shadowText(h.shadow), /Signed in: Nguyen Alice \(alice@ncc\.asia\)/);

    findButton(h.shadow, "Open Camera & Capture").click();
    await h.settle();

    assert.equal(captureReqs.length, 1);
    assert.equal(captureReqs[0].source, "camera");
    assert.equal(captureReqs[0].maxWidth, 640);
    assert.equal(captureReqs[0].maxHeight, 480);

    const previewImgs = Array.from(h.shadow.querySelectorAll("img"));
    assert.ok(previewImgs.some((img) => img.src === FAKE_IMG), "Captured media:// preview must resolve to JPEG dataUrl");

    assert.match(shadowText(h.shadow), /Check In Success: Nguyen Alice/);
    assert.match(h.broker.kv.get("ims_last_checkin"), /Checked in: Nguyen Alice \(94%\)/);

    const shareBtn = findButton(h.shadow, "Share to Chat");
    assert.equal(shareBtn.disabled, false);
    shareBtn.click();
    await h.settle();

    assert.equal(h.postedCards.length, 1);
    assert.equal(h.postedCards[0].title, "IMS Face Check-in");
    assert.match(h.postedCards[0].subtitle, /Nguyen Alice/);
  } finally {
    h.cleanup();
  }
});

test("IMS check-in: low-confidence PENDING opens modal; Confirm and Cancel call PUT confirm-check-in-is-me", async () => {
  const confirmBodies = [];
  const h = await mountHarness({
    initialKv: { ims_access_token: "tok_cached", ims_refresh_token: "ref_cached" },
    fetcher: async (url, init) => {
      if (url === `${IMS_BASE}/user/profile`) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ surname: "Nguyen", name: "Alice", emailAddress: "alice@ncc.asia" }),
        };
      }
      if (url === `${IMS_BASE}/face-id/check-in`) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            facialRecognitionStatus: "PENDING",
            probability: 0.52,
            imageVerifyId: "verify-img-98765",
            firstName: "Alice",
            lastName: "Nguyen",
          }),
        };
      }
      if (url === `${IMS_BASE}/face-id/confirm-check-in-is-me` && init.method === "PUT") {
        confirmBodies.push(JSON.parse(init.body));
        return { status: 200, headers: {}, body: JSON.stringify({ ok: true }) };
      }
      throw new Error(`Unexpected fetch: ${init.method} ${url}`);
    },
    onPickMedia: () => ({
      assetToken: "cam_tok_2",
      mimeType: "image/jpeg",
      width: 640,
      height: 480,
      byteSize: 2048,
      dataUrl: FAKE_IMG,
      fullDataUrl: FAKE_FULL,
    }),
  });

  try {
    // 1. Capture -> low confidence modal opens -> Cancel (reject)
    findButton(h.shadow, "Open Camera & Capture").click();
    await h.settle();

    const modal = h.shadow.querySelector("[role='dialog']");
    assert.ok(modal, "Confirmation modal should exist");
    assert.equal(modal.style.display, "flex", "Modal should open on PENDING <= 0.6");
    assert.match(shadowText(modal), /Confirm is this you\?/);
    assert.match(shadowText(modal), /Are you Nguyen Alice\?/);
    assert.match(shadowText(modal), /52%/);

    findButton(modal, "Cancel").click();
    await h.settle();
    assert.equal(modal.style.display, "none", "Modal should close after Cancel");
    assert.deepEqual(confirmBodies[0], { verifiedImageId: "verify-img-98765", isAccept: false, isReject: true });
    assert.match(shadowText(h.shadow), /Check-in match rejected/);

    // 2. Capture again -> Confirm (accept)
    findButton(h.shadow, "Open Camera & Capture").click();
    await h.settle();
    assert.equal(modal.style.display, "flex");

    findButton(modal, "Confirm").click();
    await h.settle();
    assert.equal(modal.style.display, "none");
    assert.deepEqual(confirmBodies[1], { verifiedImageId: "verify-img-98765", isAccept: true, isReject: false });
    assert.match(shadowText(h.shadow), /Check In Success: Nguyen Alice/);
  } finally {
    h.cleanup();
  }
});

test("IMS check-in: 401 triggers GET /auth/refresh and replays POST /face-id/check-in", async () => {
  let checkinAttempts = 0;
  let refreshed = false;
  const h = await mountHarness({
    initialKv: { ims_access_token: "expired_tok", ims_refresh_token: "valid_ref" },
    fetcher: async (url, init) => {
      if (url === `${IMS_BASE}/user/profile`) {
        return { status: 200, headers: {}, body: JSON.stringify({ firstName: "Bob", lastName: "Tran" }) };
      }
      if (url === `${IMS_BASE}/face-id/check-in`) {
        checkinAttempts += 1;
        if (checkinAttempts === 1) {
          assert.equal(init.headers.Authorization, "Bearer expired_tok");
          return { status: 401, headers: {}, body: JSON.stringify({ detail: { message: "Token expired" } }) };
        }
        assert.equal(init.headers.Authorization, "Bearer fresh_tok");
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ facialRecognitionStatus: "VERIFIED", probability: 0.91, firstName: "Bob", lastName: "Tran" }),
        };
      }
      if (url === `${IMS_BASE}/auth/refresh` && init.method === "GET") {
        assert.equal(init.headers.Authorization, "Bearer valid_ref");
        refreshed = true;
        return { status: 200, headers: {}, body: JSON.stringify({ accessToken: "fresh_tok", refreshToken: "fresh_ref" }) };
      }
      throw new Error(`Unexpected fetch: ${init.method} ${url}`);
    },
    onPickMedia: () => ({
      assetToken: "cam_tok_3",
      mimeType: "image/jpeg",
      width: 640,
      height: 480,
      byteSize: 2048,
      dataUrl: FAKE_IMG,
      fullDataUrl: FAKE_FULL,
    }),
  });

  try {
    findButton(h.shadow, "Open Camera & Capture").click();
    await h.settle();
    assert.equal(refreshed, true, "Should call /auth/refresh on 401");
    assert.equal(checkinAttempts, 2, "Should replay /face-id/check-in after refresh");
    assert.equal(h.broker.kv.get("ims_access_token"), "fresh_tok");
    assert.equal(h.broker.kv.get("ims_refresh_token"), "fresh_ref");
    assert.match(shadowText(h.shadow), /Check In Success: Tran Bob/);
  } finally {
    h.cleanup();
  }
});

test("IMS check-in: API errors surface BadGatewayException message and ValidationPipe arrays", async () => {
  let errCase = 0;
  const h = await mountHarness({
    initialKv: { ims_access_token: "tok_ok", ims_refresh_token: "ref_ok" },
    fetcher: async (url) => {
      if (url === `${IMS_BASE}/user/profile`) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ surname: "Nguyen", name: "Alice", emailAddress: "alice@ncc.asia" }),
        };
      }
      if (url === `${IMS_BASE}/face-id/check-in`) {
        errCase += 1;
        if (errCase === 1) {
          return {
            status: 502,
            headers: {},
            body: JSON.stringify({
              statusCode: 502,
              message: "CHECKIN IMS is allowed only for approved WFH!",
            }),
          };
        }
        return {
          status: 400,
          headers: {},
          body: JSON.stringify({
            statusCode: 400,
            message: ["img should not be empty", "img must be a string"],
            error: "Bad Request",
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
    onPickMedia: () => ({
      assetToken: "cam_tok_4",
      mimeType: "image/jpeg",
      width: 640,
      height: 480,
      byteSize: 2048,
      dataUrl: FAKE_IMG,
      fullDataUrl: FAKE_FULL,
    }),
  });

  try {
    findButton(h.shadow, "Open Camera & Capture").click();
    await h.settle();
    assert.match(shadowText(h.shadow), /Check In Failed: CHECKIN IMS is allowed only for approved WFH!/);

    findButton(h.shadow, "Open Camera & Capture").click();
    await h.settle();
    assert.match(shadowText(h.shadow), /Check In Failed: img should not be empty; img must be a string/);
  } finally {
    h.cleanup();
  }
});

test("IMS check-in: denied camera permission blocks capture without invoking onPickMedia", async () => {
  let pickerCalls = 0;
  const h = await mountHarness({
    initialKv: { ims_access_token: "tok_ok", ims_refresh_token: "ref_ok" },
    fetcher: async (url) => {
      if (url === `${IMS_BASE}/user/profile`) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ surname: "Nguyen", name: "Alice", emailAddress: "alice@ncc.asia" }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
    onRequestPermission: async () => ({ granted: false }),
    onPickMedia: () => {
      pickerCalls += 1;
      return {
        assetToken: "should_not_exist",
        mimeType: "image/jpeg",
        width: 640,
        height: 480,
        byteSize: 2048,
        dataUrl: FAKE_IMG,
        fullDataUrl: FAKE_FULL,
      };
    },
  });

  try {
    findButton(h.shadow, "Open Camera & Capture").click();
    await h.settle();
    assert.equal(pickerCalls, 0, "onPickMedia must not run when camera permission is denied");
    assert.match(shadowText(h.shadow), /Camera permission denied/i);
  } finally {
    h.cleanup();
  }
});
