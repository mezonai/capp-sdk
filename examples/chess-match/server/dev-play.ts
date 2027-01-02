import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { openMza, packMza, signMza, generateEd25519KeyPair, type BundleInputFile } from "@mezon/capp-bundle";
import { buildProject, runDoctor } from "@mezon/capp-cli";
import { SANDBOX_CSP, buildSandboxIframeHtml } from "@mezon/capp-host-web";
import { generateMezonWebAppData } from "@mezon/capp-sdk/auth";
import { createChessServer } from "./chess-server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const exampleDir = path.resolve(here, "../..");
const repoRoot = path.resolve(exampleDir, "../..");

interface RoomMemberState {
  userId: string;
  displayName: string;
  micEnabled: boolean;
  cameraEnabled: boolean;
  screenEnabled: boolean;
}

function parseCliArgs(): { port: number; host: string } {
  let port = Number(process.env.PORT ?? 4320);
  let host = process.env.HOST ?? "127.0.0.1";
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--port" && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if (a === "--host" && argv[i + 1]) {
      host = argv[++i]!;
    }
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    port = 4320;
  }
  return { port, host };
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const SANDBOX_BOOTSTRAP_JS = `
(function () {
  let initialized = false;
  let wasmExports = null;
  const pendingMsgs = [];
  const timers = new Map();
  const enc = new TextEncoder();
  const dec = new TextDecoder("utf-8", { fatal: false });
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

const PLAYGROUND_CLIENT_TS = `
import { BrowserCappHost, parseMzaBrowser } from "@mezon/capp-host-web/browser";

const streamCache = new Map();
const activePlayers = [];
let currentTheme = "light";
let loadedBundle = null;
let loadedEntryWasmBytes = null;

function getOrCreateSimulatedStream(trackId) {
  const cached = streamCache.get(trackId);
  if (cached) return cached;

  const isScreen = trackId.startsWith("screen-");
  const owner = trackId.includes("white") ? "Alice (White)" : trackId.includes("black") ? "Bob (Black)" : "Charlie";
  const canvas = document.createElement("canvas");
  canvas.width = isScreen ? 480 : 320;
  canvas.height = isScreen ? 270 : 180;

  let stream = null;
  if (typeof canvas.captureStream === "function") {
    const ctx2d = canvas.getContext("2d");
    let tick = 0;
    const draw = () => {
      if (!ctx2d) return;
      tick += 1;
      const w = canvas.width;
      const h = canvas.height;
      ctx2d.fillStyle = isScreen ? "#0f172a" : "#1e293b";
      ctx2d.fillRect(0, 0, w, h);

      if (isScreen) {
        ctx2d.fillStyle = "#334155";
        ctx2d.fillRect(16, 16, w - 32, h - 32);
        const sq = 22;
        for (let r = 0; r < 6; r++) {
          for (let c = 0; c < 6; c++) {
            ctx2d.fillStyle = (r + c) % 2 === 0 ? "#e2e8f0" : "#64748b";
            ctx2d.fillRect(32 + c * sq, 48 + r * sq, sq, sq);
          }
        }
        ctx2d.fillStyle = "#38bdf8";
        ctx2d.font = "bold 15px sans-serif";
        ctx2d.fillText("SCREEN SHARE: " + owner, 190, 84);
        ctx2d.fillStyle = "#94a3b8";
        ctx2d.font = "13px monospace";
        ctx2d.fillText("Live frame #" + tick, 190, 114);
      } else {
        const pulse = 36 + Math.sin(tick * 0.25) * 6;
        ctx2d.fillStyle = trackId.includes("white") ? "#2563eb" : "#7c3aed";
        ctx2d.beginPath();
        ctx2d.arc(w / 2, h / 2 - 12, pulse, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.fillStyle = "#f8fafc";
        ctx2d.font = "bold 16px sans-serif";
        ctx2d.textAlign = "center";
        ctx2d.fillText(owner, w / 2, h / 2 - 7);
        ctx2d.textAlign = "left";
        ctx2d.fillStyle = "#4ade80";
        ctx2d.font = "12px monospace";
        ctx2d.fillText("CAM LIVE #" + tick, 14, h - 16);
      }
    };
    draw();
    setInterval(draw, 120);
    stream = canvas.captureStream(15);
  } else {
    stream = new MediaStream();
  }
  streamCache.set(trackId, stream);
  return stream;
}

function appendChatCard(card, senderName) {
  const feed = document.getElementById("chat-cards-feed");
  const emptyHint = document.getElementById("chat-cards-empty");
  if (!feed) return;
  if (emptyHint) emptyHint.remove();

  const item = document.createElement("div");
  item.className = "chat-card-item";
  const now = new Date().toLocaleTimeString();

  const titleEl = document.createElement("div");
  titleEl.className = "chat-card-title";
  titleEl.textContent = String(card.title || "Chess Card") + " · " + now;

  const subEl = document.createElement("div");
  subEl.className = "chat-card-subtitle";
  subEl.textContent = String(card.subtitle || senderName);

  const bodyEl = document.createElement("div");
  bodyEl.className = "chat-card-body";
  bodyEl.textContent = String(card.body || "");

  item.appendChild(titleEl);
  item.appendChild(subEl);
  item.appendChild(bodyEl);
  feed.prepend(item);
}

async function pollAllVoiceStates() {
  for (const p of activePlayers) {
    if (!p.currentScopedRoom) continue;
    try {
      const resp = await fetch(
        "/api/private-voice/state?scopedRoom=" +
          encodeURIComponent(p.currentScopedRoom) +
          "&userId=" +
          encodeURIComponent(p.userId)
      );
      if (!resp.ok) continue;
      const data = await resp.json();
      p.host.setVoiceSession(data.session);
      p.host.setRemoteVideoTracks(data.remoteVideo);
    } catch {
      // Ignore transient poll hiccup
    }
  }
}

async function mountChessPlayer(opts) {
  const hostMount = document.createElement("div");
  opts.containerEl.replaceChildren(hostMount);

  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.src = opts.sandboxUrl + "/";
  iframe.style.display = "none";
  document.body.appendChild(iframe);

  const state = {
    userId: opts.userId,
    currentScopedRoom: null,
    host: null,
    iframe,
    mountEl: hostMount,
    cleanup: null,
  };

  const applyVoiceResult = async (resData) => {
    state.currentScopedRoom = resData.scopedRoom;
    state.host.setVoiceSession(resData.session);
    state.host.setRemoteVideoTracks(resData.remoteVideo);
    await pollAllVoiceStates();
    return resData.session;
  };

  const host = new BrowserCappHost(
    hostMount,
    loadedBundle.manifest,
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
      resolveRemoteVideoStream: (trackId) => getOrCreateSimulatedStream(trackId),
      voiceRoom: {
        join: async ({ roomKey, audio, video }) => {
          const resp = await fetch("/api/private-voice/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "join",
              appId: loadedBundle.manifest.id,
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
              scopedRoom: state.currentScopedRoom,
              userId: opts.userId,
            }),
          });
          const resData = await resp.json();
          const prev = state.currentScopedRoom;
          state.currentScopedRoom = null;
          host.setVoiceSession(resData.session);
          host.setRemoteVideoTracks(resData.remoteVideo);
          if (prev) await pollAllVoiceStates();
          return resData.session;
        },
        setMicrophoneEnabled: async (enabled) => {
          const resp = await fetch("/api/private-voice/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "mic",
              scopedRoom: state.currentScopedRoom,
              userId: opts.userId,
              enabled,
            }),
          });
          return await applyVoiceResult(await resp.json());
        },
        setCameraEnabled: async (enabled) => {
          const resp = await fetch("/api/private-voice/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "cam",
              scopedRoom: state.currentScopedRoom,
              userId: opts.userId,
              enabled,
            }),
          });
          return await applyVoiceResult(await resp.json());
        },
        setScreenShareEnabled: async (enabled) => {
          const resp = await fetch("/api/private-voice/action", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              action: "screen",
              scopedRoom: state.currentScopedRoom,
              userId: opts.userId,
              enabled,
            }),
          });
          return await applyVoiceResult(await resp.json());
        },
      },
      postChatCard: async (card) => {
        appendChatCard(card, opts.displayName);
      },
    }
  );
  host.renderer.setTheme(currentTheme);
  state.host = host;
  activePlayers.push(state);

  let initialized = false;
  const onMessage = (ev) => {
    if (ev.source !== iframe.contentWindow || !ev.data) return;
    const msg = ev.data;
    if (msg.type === "mezon:capp:sandbox-ready" && !initialized) {
      initialized = true;
      iframe.contentWindow.postMessage(
        {
          type: "mezon:capp:init",
          payload: {
            appId: loadedBundle.manifest.id,
            instanceId: opts.instanceId,
            hostVersion: "2.4.0",
            userId: opts.userId,
            displayName: opts.displayName,
            channelId: "chan-playground",
            supportedFeatures: ["surface2d", "sfu_remote_video", "sfu_voice_room"],
            entryWasmBytes: loadedEntryWasmBytes,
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
    if (msg.type === "mezon:capp:surface2d" && msg.payload) {
      try {
        host.renderer.applySurface2dPacket(new Uint8Array(msg.payload));
      } catch (err) {
        console.warn("surface2d frame error:", err);
      }
      return;
    }
    if (msg.type === "mezon:capp:cap-call" && msg.payload) {
      void host.handleCapCallBytes(new Uint8Array(msg.payload));
      return;
    }
    if (msg.type === "mezon:capp:runtime-error" && msg.payload) {
      const statusEl = document.getElementById("playground-status");
      if (statusEl) statusEl.textContent = "Sandbox error (" + opts.displayName + "): " + msg.payload.message;
    }
  };
  window.addEventListener("message", onMessage);
  iframe.addEventListener("load", () => {
    if (!initialized && iframe.contentWindow) {
      iframe.contentWindow.postMessage({ type: "mezon:capp:ping" }, "*");
    }
  });

  state.cleanup = () => {
    window.removeEventListener("message", onMessage);
    if (state.currentScopedRoom) {
      void fetch("/api/private-voice/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "leave",
          scopedRoom: state.currentScopedRoom,
          userId: opts.userId,
        }),
      }).then(() => pollAllVoiceStates());
    }
    iframe.remove();
    const idx = activePlayers.indexOf(state);
    if (idx >= 0) activePlayers.splice(idx, 1);
    hostMount.remove();
  };

  return state;
}

async function bootPlayground() {
  const meta = window.__CHESS_DEV_PLAY__;
  const statusEl = document.getElementById("playground-status");
  if (statusEl) statusEl.textContent = "Fetching /app.mza bundle...";

  const resp = await fetch("/app.mza");
  if (!resp.ok) throw new Error("Failed to fetch /app.mza: HTTP " + resp.status);
  const mzaBytes = new Uint8Array(await resp.arrayBuffer());
  loadedBundle = parseMzaBrowser(mzaBytes);
  loadedEntryWasmBytes = loadedBundle.readFile(loadedBundle.manifest.entry);

  await mountChessPlayer({
    containerEl: document.getElementById("mount-white"),
    sandboxUrl: meta.sandboxUrl,
    instanceId: "dev-play-white",
    userId: "user-white",
    displayName: "Alice",
  });
  await mountChessPlayer({
    containerEl: document.getElementById("mount-black"),
    sandboxUrl: meta.sandboxUrl,
    instanceId: "dev-play-black",
    userId: "user-black",
    displayName: "Bob",
  });

  if (statusEl) {
    statusEl.textContent =
      "Ready — " +
      loadedBundle.manifest.id +
      " v" +
      loadedBundle.manifest.version +
      " mounted in 2 sandboxed iframes (auto-login active)";
  }

  setInterval(() => {
    void pollAllVoiceStates();
  }, 1000);

  const themeBtn = document.getElementById("btn-toggle-theme");
  themeBtn?.addEventListener("click", () => {
    currentTheme = currentTheme === "light" ? "dark" : "light";
    document.body.dataset.theme = currentTheme;
    for (const p of activePlayers) {
      p.host.renderer.setTheme(currentTheme);
    }
    themeBtn.textContent = currentTheme === "light" ? "Dark Theme" : "Light Theme";
  });

  const invalidateBtn = document.getElementById("btn-expire-white");
  invalidateBtn?.addEventListener("click", async () => {
    await fetch("/api/invalidate/white", { method: "POST" });
    if (statusEl) {
      statusEl.textContent = "Expired Alice token — next Sync Turn or move will auto-refresh via host session.";
    }
  });

  let spectatorState = null;
  const specBtn = document.getElementById("btn-toggle-spectator");
  const specPanel = document.getElementById("panel-spectator");
  specBtn?.addEventListener("click", async () => {
    if (spectatorState) {
      spectatorState.cleanup();
      spectatorState = null;
      if (specPanel) specPanel.hidden = true;
      specBtn.textContent = "+ Mount Spectator (Charlie)";
    } else {
      if (specPanel) specPanel.hidden = false;
      spectatorState = await mountChessPlayer({
        containerEl: document.getElementById("mount-spectator"),
        sandboxUrl: meta.sandboxUrl,
        instanceId: "dev-play-spectator",
        userId: "user-spectator",
        displayName: "Charlie",
      });
      specBtn.textContent = "Remove Spectator (Charlie)";
    }
  });
}

bootPlayground().catch((err) => {
  const statusEl = document.getElementById("playground-status");
  if (statusEl) statusEl.textContent = "Playground failed: " + String(err);
});
`;

async function main(): Promise<void> {
  const { port, host } = parseCliArgs();
  const report = runDoctor(exampleDir);
  if (!report.ok) {
    console.error("Doctor findings detected:", JSON.stringify(report.findings, null, 2));
    process.exit(1);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-chess-dev-play-"));
  const compressedMzaPath = path.join(tmpDir, "chess.compressed.mza");
  const built = await buildProject(exampleDir, compressedMzaPath);

  const kp = generateEd25519KeyPair();
  const signedMzaBytes = signMza(built.mzaBytes, {
    developerPrivateKeyHex: kp.privateKeyHex,
    developerPublicKeyHex: kp.publicKeyHex,
  });

  const reader = openMza(built.mzaBytes, {
    requireDeveloperSig: false,
    requireRegistrySig: false,
  });
  const rawFiles: BundleInputFile[] = reader.listPaths().map((filePath) => ({
    path: filePath,
    data: reader.readFile(filePath),
    compress: false,
  }));
  const browserMzaBytes = packMza(built.manifest, rawFiles);

  const bundledClient = await esbuild.build({
    stdin: {
      contents: PLAYGROUND_CLIENT_TS,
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
  const playgroundClientJs = bundledClient.outputFiles[0]!.text;

  const appToken = "local-dev-play-chess-token";
  const chessServer = createChessServer({
    appToken,
    playersByUserId: {
      "user-white": "white",
      "user-black": "black",
    },
    initialVoiceRooms: {
      "user-white": { channelId: "voice-chess-1", channelLabel: "Voice Chess #1" },
      "user-black": { channelId: "voice-chess-1", channelLabel: "Voice Chess #1" },
    },
  });
  await chessServer.listen(0);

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
    if (!rm.has(userId)) return snapshotForUser(null, userId);
    const local = rm.get(userId)!;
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

  const sandboxServer = http.createServer((req, res) => {
    res.setHeader("Content-Security-Policy", SANDBOX_CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.url === "/sandbox.js") {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
      res.end(SANDBOX_BOOTSTRAP_JS);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(buildSandboxIframeHtml("/sandbox.js"));
  });
  await new Promise<void>((resolve) => sandboxServer.listen(0, host, resolve));
  const sandboxPort = (sandboxServer.address() as AddressInfo).port;
  const sandboxUrl = `http://${host}:${sandboxPort}`;

  const hostServer = http.createServer(async (req, res) => {
    const u = new URL(req.url ?? "/", `http://${host}`);
    if (u.pathname === "/health" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, id: built.manifest.id, chessServerUrl: chessServer.url }));
      return;
    }
    if (u.pathname === "/" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Mezon Chess Capp — Local Interactive Playground</title>
  <style>
    :root { --bg: #f1f5f9; --card: #ffffff; --text: #0f172a; --muted: #475569; --border: #cbd5e1; --accent: #2563eb; }
    body[data-theme="dark"] { --bg: #020617; --card: #0f172a; --text: #f8fafc; --muted: #94a3b8; --border: #334155; --accent: #3b82f6; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); }
    header { padding: 14px 20px; border-bottom: 1px solid var(--border); background: var(--card); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
    header h1 { margin: 0; font-size: 18px; }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .btn { padding: 7px 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--card); color: var(--text); cursor: pointer; font-weight: 600; font-size: 13px; text-decoration: none; }
    .btn.primary { background: var(--accent); color: #fff; border-color: transparent; }
    .status-bar { padding: 8px 20px; font-size: 13px; color: var(--muted); border-bottom: 1px solid var(--border); background: var(--card); }
    main { padding: 16px 20px; display: grid; grid-template-columns: repeat(auto-fit, minmax(430px, 1fr)); gap: 16px; align-items: start; }
    .player-panel { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 12px; }
    .panel-title { font-weight: 700; font-size: 14px; margin-bottom: 8px; color: var(--muted); }
    .chat-sidebar { margin: 0 20px 20px; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 12px; }
    .chat-card-item { border: 1px solid var(--border); border-radius: 8px; padding: 10px; margin-top: 8px; }
    .chat-card-title { font-weight: 700; font-size: 14px; }
    .chat-card-subtitle { font-size: 12px; color: var(--muted); margin-top: 2px; }
    .chat-card-body { font-size: 13px; margin-top: 4px; }
  </style>
</head>
<body data-theme="light">
  <header>
    <div>
      <h1>Mezon Chess Capp — Local Interactive Playground (${escapeHtml(built.manifest.id)})</h1>
    </div>
    <div class="toolbar">
      <button id="btn-toggle-theme" class="btn">Dark Theme</button>
      <button id="btn-toggle-spectator" class="btn">+ Mount Spectator (Charlie)</button>
      <button id="btn-expire-white" class="btn">Simulate 401 Token Expiry</button>
      <a class="btn primary" href="/download/chess.signed.mza" download="${escapeHtml(built.manifest.id)}.signed.mza">Download Signed .mza</a>
      <a class="btn" href="/download/chess.mza" download="${escapeHtml(built.manifest.id)}.mza">Unsigned .mza</a>
    </div>
  </header>
  <div id="playground-status" class="status-bar">Initializing browser hosts...</div>
  <main>
    <section class="player-panel">
      <div class="panel-title">Player 1 — Alice (White) · Web Shadow DOM + Sandbox Iframe</div>
      <div id="mount-white"></div>
    </section>
    <section class="player-panel">
      <div class="panel-title">Player 2 — Bob (Black) · Web Shadow DOM + Sandbox Iframe</div>
      <div id="mount-black"></div>
    </section>
    <section id="panel-spectator" class="player-panel" hidden>
      <div class="panel-title">Spectator — Charlie (Read-Only) · Private Voice Enabled</div>
      <div id="mount-spectator"></div>
    </section>
  </main>
  <section class="chat-sidebar">
    <div class="panel-title">Simulated Mezon Channel Chat Cards (via Share Move)</div>
    <div id="chat-cards-feed">
      <div id="chat-cards-empty" style="font-size:13px;color:var(--muted);">Press "Share Move" inside either board to post a live move card here.</div>
    </div>
  </section>
  <script>window.__CHESS_DEV_PLAY__ = ${JSON.stringify({ sandboxUrl })};</script>
  <script src="/playground-client.js"></script>
</body>
</html>`);
      return;
    }
    if (u.pathname === "/playground-client.js" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8" });
      res.end(playgroundClientJs);
      return;
    }
    if (u.pathname === "/app.mza" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/vnd.mezon.capp" });
      res.end(browserMzaBytes);
      return;
    }
    if (u.pathname === "/download/chess.mza" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/vnd.mezon.capp" });
      res.end(built.mzaBytes);
      return;
    }
    if (u.pathname === "/download/chess.signed.mza" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/vnd.mezon.capp" });
      res.end(signedMzaBytes);
      return;
    }
    if (u.pathname === "/api/generate-hash-channel-apps" && req.method === "GET") {
      const uid = u.searchParams.get("userId") ?? "user-white";
      const displayName = u.searchParams.get("displayName") ?? (uid === "user-black" ? "Bob" : "Alice");
      const webAppData = generateMezonWebAppData({
        user: { id: uid, username: displayName.toLowerCase(), display_name: displayName },
        appToken,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ web_app_data: webAppData }));
      return;
    }
    if (u.pathname === "/api/private-voice/state" && req.method === "GET") {
      const scopedRoom = u.searchParams.get("scopedRoom") ?? null;
      const userId = u.searchParams.get("userId") ?? "";
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(snapshotForUser(scopedRoom, userId)));
      return;
    }

    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(ch as Buffer);
    const rawBody = Buffer.concat(chunks).toString("utf8");

    if (u.pathname === "/api/invalidate/white" && req.method === "POST") {
      chessServer.invalidateColor("white");
      res.writeHead(204);
      res.end();
      return;
    }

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
      res.end(
        JSON.stringify({
          scopedRoom: scopedRoom || null,
          ...snapshotForUser(scopedRoom || null, payload.userId),
        })
      );
      return;
    }

    if (u.pathname === "/api/net-proxy" && req.method === "POST") {
      const reqPayload = JSON.parse(rawBody) as {
        url: string;
        init?: { method?: string; headers?: Record<string, string>; body?: string };
      };
      const target = new URL(reqPayload.url);
      if (target.origin !== "https://chess.example.com") {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: `Disallowed origin: ${target.origin}` }));
        return;
      }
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

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve) => hostServer.listen(port, host, resolve));
  const actualPort = (hostServer.address() as AddressInfo).port;
  const playUrl = `http://${host}:${actualPort}`;

  console.log("");
  console.log("  Mezon Chess Capp Interactive Playground");
  console.log(`  Play URL:          ${playUrl}/`);
  console.log(`  Health check:      ${playUrl}/health`);
  console.log(`  Signed .mza:       ${playUrl}/download/chess.signed.mza`);
  console.log(`  Unsigned .mza:     ${playUrl}/download/chess.mza`);
  console.log(`  Chess API server:  ${chessServer.url}`);
  console.log(`  Sandbox iframe:    ${sandboxUrl}`);
  console.log("");

  const shutdown = async () => {
    await Promise.all([
      chessServer.close().catch(() => undefined),
      new Promise<void>((resolve) => {
        sandboxServer.closeAllConnections?.();
        sandboxServer.close(() => resolve());
      }),
      new Promise<void>((resolve) => {
        hostServer.closeAllConnections?.();
        hostServer.close(() => resolve());
      }),
    ]);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
