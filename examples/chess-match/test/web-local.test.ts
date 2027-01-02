import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { openMza, packMza, type BundleInputFile } from "@mezon/capp-bundle";
import { buildProject } from "@mezon/capp-cli";
import { SANDBOX_CSP, buildSandboxIframeHtml } from "@mezon/capp-host-web";
import { generateMezonWebAppData } from "@mezon/capp-sdk/auth";
import { createChessServer } from "../server/chess-server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const exampleDir = path.resolve(here, "../..");
const repoRoot = path.resolve(exampleDir, "../..");

function findChromeBinary(): string {
  const candidates = [
    process.env.CHROME_BIN,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter((x): x is string => Boolean(x));
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error(`No Chromium/Chrome binary found in: ${candidates.join(", ")}`);
}

interface RoomMemberState {
  userId: string;
  displayName: string;
  micEnabled: boolean;
  cameraEnabled: boolean;
  screenEnabled: boolean;
}

test("Web local E2E: headless Chrome runs built Chess .mza through Scholar's Mate, Rematch, Spectator, and Private Voice Room", async () => {
  const chromeBin = findChromeBinary();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-chess-web-local-"));
  const chromeProfileDir = path.join(tmpDir, "chrome-profile");
  fs.mkdirSync(chromeProfileDir, { recursive: true });

  const appToken = "local-chess-app-token";
  const chessServer = createChessServer({
    appToken,
    playersByUserId: {
      "user-white": "white",
      "user-black": "black",
    },
  });

  // In-memory private Capp SFU room router scoped by "capp:<appId>:<roomKey>".
  const privateRooms = new Map<string, Map<string, RoomMemberState>>();
  const getPrivateRoom = (scopedRoom: string): Map<string, RoomMemberState> => {
    let rm = privateRooms.get(scopedRoom);
    if (!rm) {
      rm = new Map<string, RoomMemberState>();
      privateRooms.set(scopedRoom, rm);
    }
    return rm;
  };
  const snapshotForUser = (scopedRoom: string | null, userId: string) => {
    if (!scopedRoom) {
      return {
        session: {
          state: "disconnected",
          roomKey: null,
          localMicEnabled: false,
          localCameraEnabled: false,
          localScreenEnabled: false,
          participants: [],
        },
        remoteVideo: { callActive: false, tracks: [] },
      };
    }
    const rm = getPrivateRoom(scopedRoom);
    const local = rm.get(userId);
    if (!local) {
      return snapshotForUser(null, userId);
    }
    const rawKey = scopedRoom.split(":").slice(2).join(":");
    const participants = Array.from(rm.values()).map((m) => ({
      participantScopedId: m.userId,
      displayName: m.displayName,
      micEnabled: m.micEnabled,
      cameraEnabled: m.cameraEnabled,
      screenEnabled: m.screenEnabled,
    }));
    const tracks: Array<{
      trackId: string;
      participantScopedId: string;
      displayName: string;
      source: "camera" | "screen";
      enabled: boolean;
      muted: boolean;
    }> = [];
    for (const m of rm.values()) {
      if (m.userId === userId) continue;
      if (m.cameraEnabled) {
        tracks.push({
          trackId: `cam-${m.userId}`,
          participantScopedId: m.userId,
          displayName: m.displayName,
          source: "camera",
          enabled: true,
          muted: false,
        });
      }
      if (m.screenEnabled) {
        tracks.push({
          trackId: `screen-${m.userId}`,
          participantScopedId: m.userId,
          displayName: m.displayName,
          source: "screen",
          enabled: true,
          muted: false,
        });
      }
    }
    return {
      session: {
        state: "connected",
        roomKey: rawKey,
        localMicEnabled: local.micEnabled,
        localCameraEnabled: local.cameraEnabled,
        localScreenEnabled: local.screenEnabled,
        participants,
      },
      remoteVideo: { callActive: true, tracks },
    };
  };

  let sandboxServer: http.Server | null = null;
  let hostServer: http.Server | null = null;
  let chromeProc: ReturnType<typeof spawn> | null = null;

  try {
    await chessServer.listen(0);

    const built = await buildProject(exampleDir, path.join(tmpDir, "chess.compressed.mza"));
    const compressedReader = openMza(built.mzaBytes, {
      requireDeveloperSig: false,
      requireRegistrySig: false,
    });
    const rawFiles: BundleInputFile[] = compressedReader.listPaths().map((filePath) => ({
      path: filePath,
      data: compressedReader.readFile(filePath),
      compress: false,
    }));
    const browserMzaBytes = packMza(built.manifest, rawFiles);

    const hostAppCode = `
import { BrowserCappHost, parseMzaBrowser } from "@mezon/capp-host-web/browser";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(predicate, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await sleep(20);
  }
  const msg = typeof label === "function" ? label() : label;
  throw new Error("Timed out waiting for: " + msg);
}

const activeHosts = [];

async function pollPrivateVoiceState() {
  for (const p of activeHosts) {
    if (!p.currentScopedRoom) continue;
    const resp = await fetch("/api/private-voice/state?scopedRoom=" + encodeURIComponent(p.currentScopedRoom) + "&userId=" + encodeURIComponent(p.userId));
    if (!resp.ok) continue;
    const data = await resp.json();
    p.host.setVoiceSession(data.session);
    p.host.setRemoteVideoTracks(data.remoteVideo);
  }
}

async function mountPlayer(opts) {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.src = opts.sandboxUrl + "/";
  iframe.style.display = "none";
  document.body.appendChild(iframe);

  const postedCards = [];
  const runtimeErrors = [];
  let initialized = false;
  const playerState = {
    userId: opts.userId,
    currentScopedRoom: null,
    host: null,
  };

  const applyVoiceResult = async (resData) => {
    playerState.currentScopedRoom = resData.scopedRoom;
    playerState.host.setVoiceSession(resData.session);
    playerState.host.setRemoteVideoTracks(resData.remoteVideo);
    await pollPrivateVoiceState();
    return resData.session;
  };

  const host = new BrowserCappHost(
    opts.mountEl,
    opts.bundle.manifest,
    (bytes) => {
      if (iframe.contentWindow) {
        iframe.contentWindow.postMessage({ type: "mezon:capp:host-msg", payload: bytes }, "*");
      }
    },
    {
      getHostSession: async () => {
        const resp = await fetch(
          "/api/generate-hash-channel-apps?userId=" +
            encodeURIComponent(opts.userId) +
            "&displayName=" +
            encodeURIComponent(opts.displayName)
        );
        if (!resp.ok) throw new Error("GenerateHashChannelApps HTTP " + resp.status);
        const json = await resp.json();
        return String(json.web_app_data || "");
      },
      netFetch: async (url, init) => {
        const resp = await fetch("/api/net-proxy", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url, init }),
        });
        return await resp.json();
      },
      resolveRemoteVideoStream: (trackId) => new MediaStream(),
      onRequestPermission: async () => ({ granted: true, mode: "always" }),
      voiceRoom: {
        join: async ({ roomKey, audio, video }) => {
          const resp = await fetch("/api/private-voice/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "join",
              appId: opts.bundle.manifest.id,
              roomKey,
              userId: opts.userId,
              displayName: opts.displayName,
              audio,
              video,
            }),
          });
          return await applyVoiceResult(await resp.json());
        },
        leave: async () => {
          const resp = await fetch("/api/private-voice/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "leave",
              scopedRoom: playerState.currentScopedRoom,
              userId: opts.userId,
            }),
          });
          const resData = await resp.json();
          const prev = playerState.currentScopedRoom;
          playerState.currentScopedRoom = null;
          host.setVoiceSession(resData.session);
          host.setRemoteVideoTracks(resData.remoteVideo);
          if (prev) await pollPrivateVoiceState();
          return resData.session;
        },
        setMicrophoneEnabled: async (enabled) => {
          const resp = await fetch("/api/private-voice/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "mic", scopedRoom: playerState.currentScopedRoom, userId: opts.userId, enabled }),
          });
          return await applyVoiceResult(await resp.json());
        },
        setCameraEnabled: async (enabled) => {
          const resp = await fetch("/api/private-voice/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "cam", scopedRoom: playerState.currentScopedRoom, userId: opts.userId, enabled }),
          });
          return await applyVoiceResult(await resp.json());
        },
        setScreenShareEnabled: async (enabled) => {
          const resp = await fetch("/api/private-voice/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "screen", scopedRoom: playerState.currentScopedRoom, userId: opts.userId, enabled }),
          });
          return await applyVoiceResult(await resp.json());
        },
      },
      postChatCard: async (card) => {
        postedCards.push(card);
      },
    }
  );
  playerState.host = host;
  activeHosts.push(playerState);

  const onMessage = (ev) => {
    if (ev.source !== iframe.contentWindow || !ev.data) return;
    const msg = ev.data;
    if (msg.type === "mezon:capp:sandbox-ready" && !initialized) {
      initialized = true;
      iframe.contentWindow.postMessage(
        {
          type: "mezon:capp:init",
          payload: {
            appId: opts.bundle.manifest.id,
            instanceId: opts.instanceId,
            hostVersion: "2.4.0",
            userId: opts.userId,
            displayName: opts.displayName,
            channelId: "chan-web-local",
            supportedFeatures: ["surface2d", "chat_card_post", "sfu_remote_video", "sfu_voice_room"],
            entryWasmBytes: opts.entryWasmBytes,
          },
        },
        "*"
      );
      return;
    }
    if (msg.type === "mezon:capp:commit" && msg.payload) {
      host.applyCommit(new Uint8Array(msg.payload));
      return;
    }
    if (msg.type === "mezon:capp:cap-call" && msg.payload) {
      void host.handleCapCallBytes(new Uint8Array(msg.payload));
      return;
    }
    if (msg.type === "mezon:capp:runtime-error") {
      runtimeErrors.push(msg.payload);
    }
  };
  window.addEventListener("message", onMessage);
  iframe.addEventListener("load", () => {
    if (!initialized && iframe.contentWindow) {
      iframe.contentWindow.postMessage({ type: "mezon:capp:ping" }, "*");
    }
  });

  const findButton = (ariaOrText) => {
    const sr = opts.mountEl.shadowRoot;
    if (!sr) return null;
    return Array.from(sr.querySelectorAll("button")).find(
      (b) => b.getAttribute("aria-label") === ariaOrText || b.textContent === ariaOrText
    ) || null;
  };
  const texts = () => {
    const sr = opts.mountEl.shadowRoot;
    if (!sr) return [];
    return Array.from(sr.querySelectorAll("span")).map((s) => s.textContent || "");
  };
  const videos = () => {
    const sr = opts.mountEl.shadowRoot;
    if (!sr) return [];
    return Array.from(sr.querySelectorAll("video"));
  };

  return { iframe, host, playerState, postedCards, findButton, texts, videos, runtimeErrors };
}

async function makeMove(player, from, to, expectedPieceAfterMove, nextTurnLabel) {
  player.findButton("square-" + from).click();
  await waitFor(() => (player.findButton("square-" + from)?.textContent || "").startsWith("["), "select " + from);
  player.findButton("square-" + to).click();
  await waitFor(
    () =>
      player.findButton("square-" + to)?.textContent === expectedPieceAfterMove &&
      player.texts().some((t) => t.includes("Turn: " + nextTurnLabel)),
    from + "->" + to + " committed"
  );
}

async function run() {
  const meta = window.__CHESS_HOST_META__;
  const mzaResp = await fetch("/app.mza");
  if (!mzaResp.ok) throw new Error("Failed to fetch /app.mza: " + mzaResp.status);
  const mzaBytes = new Uint8Array(await mzaResp.arrayBuffer());
  const bundle = parseMzaBrowser(mzaBytes);
  const entryWasmBytes = bundle.readFile(bundle.manifest.entry);

  const white = await mountPlayer({
    mountEl: document.getElementById("mount-white"),
    bundle,
    entryWasmBytes,
    sandboxUrl: meta.sandboxUrl,
    sandboxOrigin: meta.sandboxOrigin,
    instanceId: "chess-web-white",
    userId: "user-white",
    displayName: "Alice",
  });
  const black = await mountPlayer({
    mountEl: document.getElementById("mount-black"),
    bundle,
    entryWasmBytes,
    sandboxUrl: meta.sandboxUrl,
    sandboxOrigin: meta.sandboxOrigin,
    instanceId: "chess-web-black",
    userId: "user-black",
    displayName: "Bob",
  });
  const spectator = await mountPlayer({
    mountEl: document.getElementById("mount-spectator"),
    bundle,
    entryWasmBytes,
    sandboxUrl: meta.sandboxUrl,
    sandboxOrigin: meta.sandboxOrigin,
    instanceId: "chess-web-spectator",
    userId: "user-spectator",
    displayName: "Charlie",
  });

  // 1. Wait for auto-login AND initial board state for players + spectator
  await waitFor(() => white.texts().includes("Signed in: Alice (@alice)"), () => "white auth; texts=" + JSON.stringify(white.texts()));
  await waitFor(() => black.texts().includes("Signed in: Bob (@bob)"), () => "black auth; texts=" + JSON.stringify(black.texts()));
  await waitFor(() => spectator.texts().includes("Signed in: Charlie (@charlie)"), () => "spectator auth; texts=" + JSON.stringify(spectator.texts()));
  await waitFor(() => white.texts().some((t) => t.includes("Seq 1 | Turn: white | You: white")), () => "white seq 1");
  await waitFor(() => black.texts().some((t) => t.includes("Seq 1 | Turn: white | You: black")), () => "black seq 1");
  await waitFor(() => spectator.texts().some((t) => t.includes("Seq 1 | Turn: white | You: spectator")), () => "spectator seq 1");

  // 2. Illegal move is rejected before touching server
  white.findButton("square-e2").click();
  await waitFor(() => white.findButton("square-e2")?.textContent === "[♙]", "white select e2");
  white.findButton("square-e5").click();
  await waitFor(() => white.texts().includes("Illegal move: e2->e5"), "illegal move e2->e5 error");

  // 3. Play Scholar's Mate: 1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#
  await makeMove(white, "e2", "e4", "♙", "black");

  black.findButton("Sync Turn").click();
  await waitFor(() => black.texts().some((t) => t.includes("Seq 2 |")), "black seq 2");
  await makeMove(black, "e7", "e5", "♟", "white");

  // Trigger 401 session expiration on White before syncing so Sync Turn auto-refreshes via host session
  await fetch("/__invalidate/white", { method: "POST" });
  white.findButton("Sync Turn").click();
  await waitFor(() => white.findButton("square-e5")?.textContent === "♟", "white 401 refresh + sync e5");

  await makeMove(white, "d1", "h5", "♕", "black");

  black.findButton("Sync Turn").click();
  await waitFor(() => black.findButton("square-h5")?.textContent === "♕", "black sync Qh5");
  await makeMove(black, "b8", "c6", "♞", "white");

  white.findButton("Sync Turn").click();
  await waitFor(() => white.findButton("square-c6")?.textContent === "♞", "white sync Nc6");
  await makeMove(white, "f1", "c4", "♗", "black");

  black.findButton("Sync Turn").click();
  await waitFor(() => black.findButton("square-c4")?.textContent === "♗", "black sync Bc4");
  await makeMove(black, "g8", "f6", "♞", "white");

  white.findButton("Sync Turn").click();
  await waitFor(() => white.findButton("square-f6")?.textContent === "♞", "white sync Nf6");
  await makeMove(white, "h5", "f7", "♕", "black");

  await waitFor(() => white.texts().includes("CHECKMATE — White wins!"), "white sees checkmate banner");

  // 4. Spectator Charlie syncs & sees checkmate position read-only
  spectator.findButton("Sync Turn").click();
  await waitFor(() => spectator.texts().includes("CHECKMATE — White wins!"), "spectator sees checkmate banner");
  const spectatorF7 = spectator.findButton("square-f7")?.textContent;
  spectator.findButton("square-d2").click();
  await waitFor(() => spectator.texts().includes("Spectating live match — moves are disabled"), "spectator read-only");

  // 5. Share Move card after checkmate
  white.findButton("Share Move").click();
  await waitFor(() => white.postedCards.length === 1, "white share move card");
  const mateCard = white.postedCards[0];

  // 6. Rematch resets board cleanly for both players
  white.findButton("Rematch").click();
  await waitFor(
    () =>
      white.texts().some((t) => t.includes("Seq 9 |")) &&
      white.findButton("square-e2")?.textContent === "♙" &&
      white.findButton("square-f7")?.textContent === "♟",
    "white rematch reset"
  );
  black.findButton("Sync Turn").click();
  await waitFor(() => black.texts().some((t) => t.includes("Seq 9 |")) && black.findButton("square-e2")?.textContent === "♙", "black rematch sync");

  // 7. Private Voice Room (invisible to outsiders): Alice & Bob join, Alice toggles Cam + Screen Share, Bob sees live videoTiles
  white.findButton("Join Voice").click();
  await waitFor(() => white.texts().includes("Voice: Connected (1 in room)"), () => "white voice join; texts=" + JSON.stringify(white.texts()));
  black.findButton("Join Voice").click();
  await waitFor(() => black.texts().includes("Voice: Connected (2 in room)"), () => "black voice join; texts=" + JSON.stringify(black.texts()));
  await pollPrivateVoiceState();
  await waitFor(() => white.texts().includes("Voice: Connected (2 in room)"), "white sees 2 in room");

  white.findButton("Cam: Off").click();
  await waitFor(() => white.findButton("Cam: On") !== null, "white cam on");
  await pollPrivateVoiceState();
  await waitFor(() => black.videos().some((v) => v.dataset.trackId === "cam-user-white"), "bob sees alice cam videoTile");

  white.findButton("Share Screen").click();
  await waitFor(() => white.findButton("Stop Screen") !== null, "white screen on");
  await pollPrivateVoiceState();
  await waitFor(
    () =>
      black.videos().some((v) => v.dataset.trackId === "cam-user-white") &&
      black.videos().some((v) => v.dataset.trackId === "screen-user-white"),
    "bob sees alice cam and screen videoTiles"
  );
  const bobTrackIds = black.videos().map((v) => v.dataset.trackId);

  const outsiderResp = await fetch("/api/private-voice/state?scopedRoom=" + encodeURIComponent("capp:ai.mezon.chess-match:other-room") + "&userId=outsider");
  const outsiderJson = await outsiderResp.json();

  white.findButton("Leave Voice").click();
  black.findButton("Leave Voice").click();
  await waitFor(() => white.findButton("Join Voice") !== null && black.findButton("Join Voice") !== null, "both left voice");

  await fetch("/__test_result", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ok: true,
      mateCard,
      spectatorF7,
      bobTrackIds,
      outsiderParticipants: outsiderJson.session.participants,
    }),
  });
}

run().catch(async (err) => {
  await fetch("/__test_result", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ok: false, error: err && err.stack ? String(err.stack) : String(err) }),
  });
});
`;

    const bundledHost = await esbuild.build({
      stdin: {
        contents: hostAppCode,
        resolveDir: exampleDir,
        loader: "ts",
      },
      nodePaths: [path.join(repoRoot, "node_modules")],
      bundle: true,
      format: "iife",
      platform: "browser",
      target: "es2022",
      write: false,
    });
    const hostBundleJs = bundledHost.outputFiles[0]!.text;

    const sandboxBootstrapJs = `
(function () {
  let initialized = false;
  let wasmExports = null;
  const pendingMsgs = [];
  const timers = new Map();
  const enc = new TextEncoder();
  const t0 = performance.now();

  function post(type, payload) { window.parent.postMessage({ type, payload }, "*"); }
  function readBytes(ptr, len, max) {
    if (ptr < 0 || len < 0 || len > max) return null;
    if (len === 0) return new Uint8Array(0);
    const buf = wasmExports.memory.buffer;
    if (ptr + len > buf.byteLength) return null;
    return new Uint8Array(buf.slice(ptr, ptr + len));
  }
  function dispatchHostMsg(bytes) {
    if (!wasmExports || !bytes.byteLength) return;
    const ptr = wasmExports.capp_alloc(bytes.byteLength);
    new Uint8Array(wasmExports.memory.buffer, ptr, bytes.byteLength).set(bytes);
    wasmExports.capp_on_host_message(ptr, bytes.byteLength);
    if (wasmExports.capp_dealloc) wasmExports.capp_dealloc(ptr, bytes.byteLength);
  }

  window.addEventListener("error", (ev) => {
    post("mezon:capp:runtime-error", { message: ev && ev.message ? String(ev.message) : "Script error" });
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const r = ev && ev.reason;
    post("mezon:capp:runtime-error", { message: r && r.message ? String(r.message) : String(r || "Unhandled rejection") });
  });

  window.addEventListener("message", async (ev) => {
    if (ev.source !== window.parent || !ev.data) return;
    if (ev.data.type === "mezon:capp:ping") {
      if (!initialized) post("mezon:capp:sandbox-ready", { ok: true });
      return;
    }
    if (ev.data.type === "mezon:capp:init" && !initialized && ev.data.payload) {
      initialized = true;
      const init = ev.data.payload;
      try {
        const wasmBytes = new Uint8Array(init.entryWasmBytes);
        const mod = await WebAssembly.compile(wasmBytes);
        for (const imp of WebAssembly.Module.imports(mod)) {
          if (imp.module !== "mezon") throw new Error("Forbidden import module: " + imp.module);
        }
        const inst = await WebAssembly.instantiate(mod, {
          mezon: {
            send_commit: (p, l) => { const b = readBytes(p, l, 1048576); if (!b) return -1; post("mezon:capp:commit", b); return 0; },
            send_cap_call: (p, l) => { const b = readBytes(p, l, 2097152); if (!b) return -1; post("mezon:capp:cap-call", b); return 0; },
            send_surface_frame: (p, l) => { const b = readBytes(p, l, 262144); if (!b) return -1; post("mezon:capp:surface2d", b); return 0; },
            log: (lv, p, l) => { readBytes(p, l, 4096); },
            schedule_timer: (id, delay, rep) => {
              const prev = timers.get(id);
              if (prev) { prev.rep ? clearInterval(prev.h) : clearTimeout(prev.h); }
              const d = rep ? Math.max(50, delay) : Math.max(0, delay);
              const fire = () => {
                try {
                  if (!rep) timers.delete(id);
                  if (wasmExports && wasmExports.capp_on_timer) wasmExports.capp_on_timer(id);
                } catch (err) {
                  post("mezon:capp:runtime-error", { message: String((err && err.message) || err) });
                }
              };
              const h = rep ? setInterval(fire, d) : setTimeout(fire, d);
              timers.set(id, { h, rep });
              return 1;
            },
            cancel_timer: (id) => {
              const t = timers.get(id);
              if (t) { t.rep ? clearInterval(t.h) : clearTimeout(t.h); timers.delete(id); }
            },
            random_bytes: (p, l) => {
              if (p < 0 || l < 0 || l > 65536) return -1;
              crypto.getRandomValues(new Uint8Array(wasmExports.memory.buffer, p, l));
              return l;
            },
            now_ms: () => BigInt(Math.floor(performance.now() - t0)),
          },
        });
        wasmExports = inst.exports;
        const cfgBytes = enc.encode(JSON.stringify({
          instanceId: String(init.instanceId || init.appId || "inst"),
          platform: "web",
          hostVersion: String(init.hostVersion || "2.4.0"),
          supportedFeatures: Array.isArray(init.supportedFeatures) ? init.supportedFeatures : [],
          user: { scopedId: String(init.userId || "0"), displayName: String(init.displayName || "User") },
          channel: { scopedId: String(init.channelId || ""), type: "channel" },
        }));
        const ptr = wasmExports.capp_alloc(cfgBytes.byteLength);
        new Uint8Array(wasmExports.memory.buffer, ptr, cfgBytes.byteLength).set(cfgBytes);
        wasmExports.capp_mount(ptr, cfgBytes.byteLength);
        if (wasmExports.capp_dealloc) wasmExports.capp_dealloc(ptr, cfgBytes.byteLength);
        while (pendingMsgs.length > 0) {
          dispatchHostMsg(pendingMsgs.shift());
        }
      } catch (err) {
        post("mezon:capp:runtime-error", { message: String((err && err.message) || err) });
      }
      return;
    }
    if (ev.data.type === "mezon:capp:host-msg" && ev.data.payload) {
      const bytes = new Uint8Array(ev.data.payload);
      if (!wasmExports) {
        pendingMsgs.push(bytes);
      } else {
        try {
          dispatchHostMsg(bytes);
        } catch (err) {
          post("mezon:capp:runtime-error", { message: String((err && err.message) || err) });
        }
      }
    }
  });

  post("mezon:capp:sandbox-ready", { ok: true });
})();
`;

    sandboxServer = http.createServer((req, res) => {
      res.setHeader("Content-Security-Policy", SANDBOX_CSP);
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (req.url === "/sandbox.js") {
        res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
        res.end(sandboxBootstrapJs);
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(buildSandboxIframeHtml("/sandbox.js"));
    });
    await new Promise<void>((resolve) => sandboxServer!.listen(0, "127.0.0.1", resolve));
    const sandboxPort = (sandboxServer.address() as AddressInfo).port;
    const sandboxOrigin = `http://127.0.0.1:${sandboxPort}`;

    let resolveTestResult!: (val: Record<string, unknown>) => void;
    const testResultPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolveTestResult = resolve;
    });

    const sawCleanBundleRequests: string[] = [];
    const joinedScopedRooms = new Set<string>();
    hostServer = http.createServer(async (req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/host.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Chess Web Local Host</title></head>
  <body>
    <div id="mount-white"></div>
    <div id="mount-black"></div>
    <div id="mount-spectator"></div>
    <script>window.__CHESS_HOST_META__ = ${JSON.stringify({ sandboxUrl: sandboxOrigin, sandboxOrigin })};</script>
    <script src="/host-bundle.js"></script>
  </body>
</html>`);
        return;
      }
      if (u.pathname === "/host-bundle.js") {
        res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
        res.end(hostBundleJs);
        return;
      }
      if (u.pathname === "/app.mza") {
        sawCleanBundleRequests.push(req.url ?? "");
        assert.equal(u.searchParams.has("data"), false, "Bundle download URL must never carry ?data=");
        res.writeHead(200, { "content-type": "application/vnd.mezon.capp" });
        res.end(browserMzaBytes);
        return;
      }
      if (u.pathname === "/api/generate-hash-channel-apps") {
        const uid = u.searchParams.get("userId") ?? "user-white";
        const displayName =
          u.searchParams.get("displayName") ??
          (uid === "user-black" ? "Bob" : uid === "user-spectator" ? "Charlie" : "Alice");
        const webAppData = generateMezonWebAppData({
          user: { id: uid, username: displayName.toLowerCase(), display_name: displayName },
          appToken,
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ web_app_data: webAppData }));
        return;
      }
      if (u.pathname === "/api/private-voice/state") {
        const scopedRoom = u.searchParams.get("scopedRoom") ?? null;
        const userId = u.searchParams.get("userId") ?? "";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(snapshotForUser(scopedRoom, userId)));
        return;
      }

      const chunks: Buffer[] = [];
      for await (const ch of req) chunks.push(ch as Buffer);
      const rawBody = Buffer.concat(chunks).toString("utf8");

      if (u.pathname === "/api/private-voice/action" && req.method === "POST") {
        const payload = JSON.parse(rawBody) as {
          action: "join" | "leave" | "mic" | "cam" | "screen";
          appId?: string;
          roomKey?: string;
          scopedRoom?: string;
          userId: string;
          displayName?: string;
          audio?: boolean;
          video?: boolean;
          enabled?: boolean;
        };
        let scopedRoom = payload.scopedRoom ?? "";
        if (payload.action === "join") {
          scopedRoom = `capp:${payload.appId}:${payload.roomKey}`;
          joinedScopedRooms.add(scopedRoom);
          getPrivateRoom(scopedRoom).set(payload.userId, {
            userId: payload.userId,
            displayName: payload.displayName ?? payload.userId,
            micEnabled: payload.audio !== false,
            cameraEnabled: Boolean(payload.video),
            screenEnabled: false,
          });
        } else if (payload.action === "leave" && scopedRoom) {
          getPrivateRoom(scopedRoom).delete(payload.userId);
          scopedRoom = "";
        } else if (scopedRoom) {
          const member = getPrivateRoom(scopedRoom).get(payload.userId);
          if (member) {
            if (payload.action === "mic") member.micEnabled = Boolean(payload.enabled);
            if (payload.action === "cam") member.cameraEnabled = Boolean(payload.enabled);
            if (payload.action === "screen") member.screenEnabled = Boolean(payload.enabled);
          }
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ scopedRoom: scopedRoom || null, ...snapshotForUser(scopedRoom || null, payload.userId) }));
        return;
      }

      if (u.pathname === "/api/net-proxy" && req.method === "POST") {
        const reqPayload = JSON.parse(rawBody) as {
          url: string;
          init?: { method?: string; headers?: Record<string, string>; body?: string };
        };
        const target = new URL(reqPayload.url);
        assert.equal(target.origin, "https://chess.example.com");
        const forwarded = await fetch(`${chessServer.url}${target.pathname}${target.search}`, {
          method: reqPayload.init?.method ?? "GET",
          headers: reqPayload.init?.headers,
          body: reqPayload.init?.body,
        });
        const respText = await forwarded.text();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            status: forwarded.status,
            headers: { "content-type": forwarded.headers.get("content-type") ?? "application/json" },
            body: respText,
          })
        );
        return;
      }

      if (u.pathname === "/__invalidate/white" && req.method === "POST") {
        chessServer.invalidateColor("white");
        res.writeHead(204);
        res.end();
        return;
      }

      if (u.pathname === "/__test_result" && req.method === "POST") {
        res.writeHead(204);
        res.end();
        resolveTestResult(JSON.parse(rawBody) as Record<string, unknown>);
        return;
      }

      res.writeHead(404);
      res.end("Not found");
    });
    await new Promise<void>((resolve) => hostServer!.listen(0, "127.0.0.1", resolve));
    const hostPort = (hostServer.address() as AddressInfo).port;
    const hostUrl = `http://127.0.0.1:${hostPort}`;

    const chromeLogs: string[] = [];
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
        `--user-data-dir=${chromeProfileDir}`,
        `${hostUrl}/host.html`,
      ],
      { cwd: tmpDir, env: chromeEnv, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] }
    );
    chromeProc.stdout?.on("data", (d: Buffer) => chromeLogs.push(d.toString("utf8")));
    chromeProc.stderr?.on("data", (d: Buffer) => chromeLogs.push(d.toString("utf8")));

    const result = await Promise.race([
      testResultPromise,
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`Timed out waiting for headless Chrome test result. Logs:\n${chromeLogs.join("")}`)),
          25_000
        )
      ),
    ]);

    assert.equal(result.ok, true, `Browser E2E failed: ${JSON.stringify(result)}`);
    assert.deepEqual(sawCleanBundleRequests, ["/app.mza"]);
    assert.equal(result.spectatorF7, "♕");
    assert.deepEqual(result.bobTrackIds, ["cam-user-white", "screen-user-white"]);
    assert.deepEqual(result.outsiderParticipants, []);
    assert.equal(joinedScopedRooms.size, 1);
    const [scopedRoomName] = Array.from(joinedScopedRooms);
    assert.match(scopedRoomName!, /^capp:ai\.mezon\.chess-match:match-[a-f0-9]+$/);
    assert.deepEqual(result.mateCard, {
      title: "Chess Match (#8)",
      subtitle: "Turn: black · Alice (white)",
      body: "CHECKMATE — White wins! · Last move: h5->f7",
    });

    const stats = chessServer.getStats();
    assert.equal(stats.loginCount, 4);
    const room = stats.getGame("chan-web-local");
    assert.equal(room?.seq, 9);
    assert.equal(room?.turn, "white");
    assert.equal(room?.outcome, "playing");
  } finally {
    if (chromeProc && chromeProc.exitCode === null && chromeProc.signalCode === null) {
      const exitPromise = new Promise<void>((resolve) => chromeProc!.once("exit", () => resolve()));
      if (process.platform !== "win32" && typeof chromeProc.pid === "number") {
        try {
          process.kill(-chromeProc.pid, "SIGKILL");
        } catch {
          chromeProc.kill("SIGKILL");
        }
      } else {
        chromeProc.kill("SIGKILL");
      }
      await exitPromise;
    }
    await Promise.all([
      chessServer.close().catch(() => undefined),
      sandboxServer
        ? (() => {
            sandboxServer!.closeAllConnections?.();
            return new Promise<void>((resolve) => sandboxServer!.close(() => resolve()));
          })()
        : Promise.resolve(),
      hostServer
        ? (() => {
            hostServer!.closeAllConnections?.();
            return new Promise<void>((resolve) => hostServer!.close(() => resolve()));
          })()
        : Promise.resolve(),
    ]);
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 25, retryDelay: 50 });
  }
});
