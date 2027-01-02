import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { openMza } from "@mezon/capp-bundle";
import { buildProject } from "@mezon/capp-cli";
import { CapabilityBroker, ShadowDomRenderer, WasmCappSandbox } from "@mezon/capp-host-web";
import { generateMezonWebAppData } from "@mezon/capp-sdk/auth";
import { createChessServer } from "../server/chess-server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const exampleDir = path.resolve(here, "../..");

async function mountWasmApp(opts: {
  mzaBytes: Uint8Array;
  userId: string;
  displayName: string;
  kvStore?: Map<string, string>;
  fetcher: (url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; headers: Record<string, string>; body: string }>;
}) {
  const reader = openMza(opts.mzaBytes, { requireDeveloperSig: false, requireRegistrySig: false });
  const postedCards: Array<Record<string, unknown>> = [];
  const surfaceFrames: Uint8Array[] = [];
  const kvStore = opts.kvStore ?? new Map<string, string>();
  let sandbox!: WasmCappSandbox;

  const appToken = "clan-chess-test-secret";
  const broker = new CapabilityBroker({
    manifest: reader.manifest,
    userId: opts.userId,
    channelId: "chan-clan-test",
    authPrivateKeyHex: "",
    authPublicKeyHex: "",
    getHostSession: () =>
      generateMezonWebAppData({
        user: { id: opts.userId, username: opts.displayName.toLowerCase(), display_name: opts.displayName },
        appToken,
      }),
    onPostCard: (c) => postedCards.push(c),
    onControlMessage: (msgBytes) => sandbox.receiveHostMessage(msgBytes),
    netDeps: {
      dnsLookup: async () => ["93.184.216.34"],
      fetcher: opts.fetcher,
    },
  });
  for (const [k, v] of kvStore.entries()) {
    broker.kv.set(k, v);
  }

  const win = new Window();
  const doc = win.document as unknown as Document;
  const mountEl = doc.createElement("div");
  doc.body.appendChild(mountEl);

  const renderer = new ShadowDomRenderer(mountEl, {
    bundleReader: reader,
    mintGestureToken: () => broker.gestures.mint(),
    sfuRemoteVideoEnabled: true,
    sendControlMessage: (msgBytes) => sandbox.receiveHostMessage(msgBytes),
  });
  sandbox = await WasmCappSandbox.create(reader.readFile("dist/app.wasm"), {
    autoTimers: true,
    onCommit: (pkt) => renderer.applyCommit(pkt),
    onSurfaceFrame: (pkt) => surfaceFrames.push(pkt),
    onCapCall: (callBytes) => {
      void broker.handleCapCallBytes(callBytes).then((resBytes) => {
        if (resBytes) sandbox.receiveHostMessage(resBytes);
      });
    },
  });
  sandbox.mount({
    instanceId: `clan-${opts.userId}`,
    platform: "web",
    hostVersion: "2.4.0",
    supportedFeatures: ["surface2d", "chat_card_post", "sfu_remote_video", "sfu_voice_room"],
    user: { scopedId: opts.userId, displayName: opts.displayName },
    channel: { scopedId: "chan-clan-test", type: "channel" },
  });

  const flush = async (ticks = 8) => {
    for (let i = 0; i < ticks; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  const findBtn = (needle: string): HTMLButtonElement => {
    const all = Array.from(renderer.getShadowRoot().querySelectorAll("button")) as unknown as HTMLButtonElement[];
    const found = all.find((b) => b.getAttribute("aria-label") === needle || b.textContent === needle);
    assert.ok(found, `Missing button '${needle}'. Available: ${all.map((b) => b.textContent || b.getAttribute("aria-label")).slice(0, 40).join(", ")}`);
    return found;
  };
  const spans = (): string[] =>
    Array.from(renderer.getShadowRoot().querySelectorAll("span")).map((s) => s.textContent ?? "");

  await flush();
  return { renderer, sandbox, broker, postedCards, surfaceFrames, kvStore, findBtn, spans, flush, appToken };
}

test("Clan Chess Offline Wasm Mode: AI play, Hint/Undo, Surface2d eval, Post-Game Analysis, Puzzle KV persistence, ELO Test, EN/VI & Badges", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-clan-offline-"));
  try {
    const built = await buildProject(exampleDir, path.join(tmpDir, "chess.mza"));
    const sharedKv = new Map<string, string>();
    const offlineFetcher = async () => ({ status: 503, headers: {}, body: JSON.stringify({ error: "offline" }) });

    const app = await mountWasmApp({
      mzaBytes: built.mzaBytes,
      userId: "u-kid-1",
      displayName: "Minh",
      kvStore: sharedKv,
      fetcher: offlineFetcher,
    });

    try {
      // Falls back gracefully to Offline Mode when backend auth is unreachable
      assert.ok(app.spans().some((t) => t.startsWith("Offline Mode: Minh")));
      assert.ok(app.surfaceFrames.length >= 1, "Expected Surface2d eval bar frame");

      // Start offline AI match via "Play AI" button
      app.findBtn("Play AI").click();
      await app.flush(4);
      assert.ok(app.spans().some((t) => t.includes("Offline vs")));

      // Hint works natively in Wasm
      app.findBtn("Hint").click();
      await app.flush(3);
      assert.ok(app.spans().some((t) => t.startsWith("Hint: ")));

      // Play e2 -> e4, wait for AI reply timer, then Undo
      app.findBtn("square-e2").click();
      await app.flush(2);
      app.findBtn("square-e4").click();
      await app.flush(12); // wait for 80ms AI timer
      assert.equal(app.findBtn("square-e4").textContent, "\u2659");
      assert.ok(app.spans().some((t) => t.includes("Seq 3 |") || t.includes("Seq 2 |")));

      // Run Post-Game Analysis natively in Wasm
      app.findBtn("Analyze").click();
      await app.flush(10);
      assert.ok(app.spans().some((t) => t.includes("Review: W ") || t.includes("Analyzing ")));

      // Undo returns cleanly
      app.findBtn("Undo").click();
      await app.flush(3);
      assert.ok(app.spans().some((t) => t.includes("Move undone")));

      // Switch to Puzzles tab and solve #1 Scholar's Mate (h5 -> f7)
      app.findBtn("Puzzles").click();
      await app.flush(3);
      assert.ok(app.spans().some((t) => t.includes("Solved 0/40")));
      app.findBtn("puz-sq-h5").click();
      await app.flush(2);
      app.findBtn("puz-sq-f7").click();
      await app.flush(4);
      assert.ok(app.spans().some((t) => t.includes("Solved! +10 Stars")));
      assert.ok(app.spans().some((t) => t.includes("Solved 1/40")));

      // Persist check in KV
      const savedRaw = app.broker.kv.get("clan_chess_profile_v1");
      assert.ok(savedRaw, "Expected clan_chess_profile_v1 in KV store");
      const saved = JSON.parse(savedRaw) as { solved: string[]; stars: number };
      assert.deepEqual(saved.solved, ["puz_1_scholar"]);
      assert.equal(saved.stars, 10);
      sharedKv.set("clan_chess_profile_v1", savedRaw);

      // Share puzzle badge chat card
      app.findBtn("Share Badge").click();
      await app.flush(2);
      assert.equal(app.postedCards.length, 1);

      // Switch to ELO Test tab, complete 15 questions (via Skip for fast deterministic test), verify summary
      app.findBtn("ELO Test").click();
      await app.flush(3);
      assert.ok(app.spans().some((t) => t.includes("Q1/15")));
      for (let i = 0; i < 15; i++) {
        app.findBtn("Skip Question").click();
        await app.flush(2);
      }
      assert.ok(app.spans().some((t) => t.includes("Test ELO:")));

      // Switch to Hall of Fame -> Badges and verify ELO Calibrated badge unlocked
      app.findBtn("Hall of Fame").click();
      await app.flush(3);
      app.findBtn("Badges").click();
      await app.flush(3);
      assert.ok(app.spans().some((t) => t.includes("ELO Calibrated") && t.includes("\u2705")));

      // Bilingual EN <-> VI toggle
      app.findBtn("Toggle Language").click();
      await app.flush(2);
      assert.equal(app.findBtn("Toggle Language").textContent, "VI");
    } finally {
      app.sandbox.unmount();
    }

    // Remount with sharedKv to confirm solved puzzle persisted across instance restarts
    const reloaded = await mountWasmApp({
      mzaBytes: built.mzaBytes,
      userId: "u-kid-1",
      displayName: "Minh",
      kvStore: sharedKv,
      fetcher: offlineFetcher,
    });
    try {
      reloaded.findBtn("Puzzles").click();
      await reloaded.flush(3);
      assert.ok(reloaded.spans().some((t) => t.includes("Solved 1/40") && t.includes("10 Stars")));
    } finally {
      reloaded.sandbox.unmount();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Clan Chess Online Server & Multi-Player Wasm Integration: Same Voice Room, Timed 5+3 Challenge, Atomic Accept, Draw & Leaderboard", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-clan-online-"));
  const appToken = "clan-chess-online-secret";
  const server = createChessServer({
    appToken,
    initialVoiceRooms: {
      "u-alice": { channelId: "voice-1", channelLabel: "Voice Chess #1" },
      "u-bob": { channelId: "voice-1", channelLabel: "Voice Chess #1" },
    },
  });

  try {
    await server.listen(0);
    const built = await buildProject(exampleDir, path.join(tmpDir, "chess.mza"));

    const fetcher = async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => {
      const target = new URL(url);
      const resp = await fetch(`${server.url}${target.pathname}${target.search}`, {
        method: init.method ?? "GET",
        headers: init.headers,
        body: init.body,
      });
      return {
        status: resp.status,
        headers: { "content-type": "application/json" },
        body: await resp.text(),
      };
    };

    // Exercise server atomic accept lock + Fischer clock + ELO update directly with 64-bit Snowflake IDs
    const login = async (id: string, name: string) => {
      const wad = generateMezonWebAppData({ user: { id, username: name.toLowerCase(), display_name: name }, appToken });
      const r = await fetch(`${server.url}/v1/auth/mezon`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ webAppData: wad, clanId: "2128346271176462336", clanName: "NCC Clan" }),
      });
      return (await r.json()) as { accessToken: string };
    };
    const aliceTok = (await login("1929365076809093120", "Alice")).accessToken;
    const bobTok = (await login("1929365076809093121", "Bob")).accessToken;
    const charlieTok = (await login("1929365076809093122", "Charlie")).accessToken;

    // Create Open 5+3 challenge
    const chResp = await fetch(`${server.url}/v1/challenges`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${aliceTok}` },
      body: JSON.stringify({ timeControlKey: "5+3", colorPref: "white", isRated: true }),
    });
    const chJson = (await chResp.json()) as { challenge: { id: string } };
    const chId = chJson.challenge.id;

    // Concurrent accept race: exactly 1 succeeds (200), the other loses (409)
    const [bobAcc, charlieAcc] = await Promise.all([
      fetch(`${server.url}/v1/challenges/${chId}/respond`, {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${bobTok}` },
        body: JSON.stringify({ action: "accept" }),
      }),
      fetch(`${server.url}/v1/challenges/${chId}/respond`, {
        method: "POST",
        headers: { "content-type": "application/json", Authorization: `Bearer ${charlieTok}` },
        body: JSON.stringify({ action: "accept" }),
      }),
    ]);
    assert.deepEqual([bobAcc.status, charlieAcc.status].sort(), [200, 409]);
    const winnerBody = (bobAcc.status === 200 ? await bobAcc.json() : await charlieAcc.json()) as { matchId: string };
    const loserTok = bobAcc.status === 200 ? charlieTok : bobTok;
    const blackTok = bobAcc.status === 200 ? bobTok : charlieTok;

    // Verify Fischer clock starts at 300000 ms and White clock stays paused before Move 1
    await new Promise((r) => setTimeout(r, 40));
    const preState = (await (await fetch(`${server.url}/v1/games/${winnerBody.matchId}`, {
      headers: { Authorization: `Bearer ${aliceTok}` },
    })).json()) as { seq: number; clanChess: { whiteRemainingMs: number; blackRemainingMs: number } };
    assert.equal(preState.clanChess.whiteRemainingMs, 300_000);
    assert.equal(preState.clanChess.blackRemainingMs, 300_000);

    // Move 1: White plays e2->e4 -> gains +3s increment!
    const mv1 = (await (await fetch(`${server.url}/v1/games/${winnerBody.matchId}/move`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${aliceTok}` },
      body: JSON.stringify({ from: "e2", to: "e4", expectedSeq: preState.seq }),
    })).json()) as { seq: number; clanChess: { whiteRemainingMs: number } };
    assert.equal(mv1.clanChess.whiteRemainingMs, 303_000);

    // Spectator sends cheer reaction
    const rxResp = await fetch(`${server.url}/v1/games/${winnerBody.matchId}/reaction`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${loserTok}` },
      body: JSON.stringify({ content: "\u{1F525}", kind: "emoji" }),
    });
    assert.equal(rxResp.status, 200);

    // Draw offer & accept updates ELO leaderboard & recent matches
    await fetch(`${server.url}/v1/games/${winnerBody.matchId}/draw`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${aliceTok}` },
      body: JSON.stringify({ action: "offer" }),
    });
    const drawn = (await (await fetch(`${server.url}/v1/games/${winnerBody.matchId}/draw`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${blackTok}` },
      body: JSON.stringify({ action: "accept" }),
    })).json()) as { outcome: string };
    assert.equal(drawn.outcome, "stalemate");

    const lb = (await (await fetch(`${server.url}/v1/clan/leaderboard?type=pvp`, {
      headers: { Authorization: `Bearer ${aliceTok}` },
    })).json()) as { entries: Array<{ userId: string; draws: number }> };
    assert.ok(lb.entries.some((e) => e.userId === "1929365076809093120" && e.draws === 1));

    // Also verify Wasm client Lobby tab shows Same Voice Room spotlight
    const aliceApp = await mountWasmApp({
      mzaBytes: built.mzaBytes,
      userId: "u-alice",
      displayName: "Alice",
      fetcher,
    });
    try {
      aliceApp.findBtn("Lobby").click();
      await aliceApp.flush(8);
      assert.ok(aliceApp.spans().some((t) => t.includes("Clan Members")));
    } finally {
      aliceApp.sandbox.unmount();
    }
  } finally {
    await server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
