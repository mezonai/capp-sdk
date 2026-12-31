import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { openMza } from "@mezon/capp-bundle";
import { buildProject, keygenCommand, runDoctor, signCommand } from "@mezon/capp-cli";
import { CapabilityBroker, ShadowDomRenderer } from "@mezon/capp-host-web";
import { mountApp } from "@mezon/capp-sdk";
import { generateMezonWebAppData, verifyMezonWebAppData } from "@mezon/capp-sdk/auth";
import chessApp, {
  applyChessMove,
  type ChessColor,
  type ChessMoveRecord,
  type ChessSeat,
  type GameOutcome,
  type PromotionPiece,
} from "../src/app.js";
import { createInitialPosition, oppositeColor } from "../src/chess-engine.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const exampleDir = path.resolve(here, "../..");

test("examples/chess-match passes doctor, builds, and signs cleanly", async () => {
  const report = runDoctor(exampleDir);
  assert.equal(report.ok, true, `Doctor failed: ${JSON.stringify(report.findings)}`);
  assert.equal(report.findings.length, 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-chess-"));
  try {
    const unsignedPath = path.join(tmpDir, "chess.unsigned.mza");
    const signedPath = path.join(tmpDir, "chess.signed.mza");
    const devKeyPath = path.join(tmpDir, "dev.json");
    const regKeyPath = path.join(tmpDir, "reg.json");

    await buildProject(exampleDir, unsignedPath);
    const devKp = keygenCommand(devKeyPath);
    const regKp = keygenCommand(regKeyPath);
    signCommand({
      inputPath: unsignedPath,
      outPath: signedPath,
      devKeyPath,
      registryKeyPath: regKeyPath,
    });

    const reader = openMza(new Uint8Array(fs.readFileSync(signedPath)), {
      trustedDeveloperKeys: new Map([[devKp.keyIdHex, devKp.publicKeyHex]]),
      trustedRegistryKeys: new Map([[regKp.keyIdHex, regKp.publicKeyHex]]),
    });
    assert.equal(reader.manifest.id, "ai.mezon.chess-match");
    assert.equal(reader.manifest.capabilities.sfu_remote_video, true);
    assert.equal(reader.manifest.capabilities.sfu_voice_room, true);
    assert.deepEqual(reader.manifest.capabilities.network_allowlist, ["https://chess.example.com"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("examples/chess-match full rules, spectator, resign/rematch, and private voice on Web Shadow DOM", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-chess-e2e-"));
  try {
    const mzaPath = path.join(tmpDir, "chess.mza");
    const built = await buildProject(exampleDir, mzaPath);
    const reader = openMza(new Uint8Array(fs.readFileSync(mzaPath)), {
      requireDeveloperSig: false,
      requireRegistrySig: false,
    });

    const appToken = "mezon-chess-app-secret";
    let serverSeq = 1;
    let serverPos = createInitialPosition();
    let serverLastMove: string | null = null;
    let serverLastMoveSan: string | null = null;
    let serverOutcome: GameOutcome = "playing";
    let serverWinner: ChessColor | null = null;
    let serverInCheck: ChessColor | null = null;
    let serverHistory: ChessMoveRecord[] = [];

    const seatByUserId = new Map<string, ChessSeat>([
      ["user-white", "white"],
      ["user-black", "black"],
      ["user-spectator", "spectator"],
    ]);
    const sessionTokenToSeat = new Map<string, ChessSeat>();
    let loginCount = 0;

    const buildPayload = (yourColor: ChessSeat) => ({
      seq: serverSeq,
      turn: serverPos.turn,
      yourColor,
      lastMove: serverLastMove,
      lastMoveSan: serverLastMoveSan,
      status:
        serverOutcome === "resigned" && serverWinner
          ? `${oppositeColor(serverWinner)} resigned`
          : serverPos.turn === yourColor
            ? "Your turn"
            : yourColor === "spectator"
              ? `Spectating — ${serverPos.turn} to move`
              : "Waiting",
      board: [...serverPos.board],
      castling: { ...serverPos.castling },
      enPassant: serverPos.enPassant,
      halfMoveClock: serverPos.halfMoveClock,
      fullMoveNumber: serverPos.fullMoveNumber,
      outcome: serverOutcome,
      winner: serverWinner,
      inCheck: serverInCheck,
      history: serverHistory.map((h) => ({ ...h })),
      players: {
        white: { userId: "user-white", displayName: "Alice" },
        black: { userId: "user-black", displayName: "Bob" },
      },
    });

    const handleChessApi = async (
      url: string,
      init: { method?: string; headers?: Record<string, string>; body?: string }
    ): Promise<{ status: number; headers: Record<string, string>; body: string }> => {
      if (url.endsWith("/v1/auth/mezon") && (init.method ?? "GET") === "POST") {
        const body = JSON.parse(init.body ?? "{}") as { webAppData?: string };
        const verified = verifyMezonWebAppData(body.webAppData ?? "", appToken, { maxAgeSec: 300 });
        const assignedSeat = seatByUserId.get(verified.user.id);
        assert.ok(assignedSeat, `Unknown Mezon user ${verified.user.id}`);
        loginCount += 1;
        const sessionToken = `chess-sess-${verified.user.id}-${loginCount}`;
        sessionTokenToSeat.set(sessionToken, assignedSeat);
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ accessToken: sessionToken, expiresInSec: 300 }),
        };
      }

      const authHdr = init.headers?.Authorization ?? init.headers?.authorization ?? "";
      if (!authHdr.startsWith("Bearer ")) {
        return { status: 401, headers: {}, body: JSON.stringify({ error: "Missing session token" }) };
      }
      const yourColor = sessionTokenToSeat.get(authHdr.slice(7));
      if (!yourColor) {
        return { status: 401, headers: {}, body: JSON.stringify({ error: "Expired session token" }) };
      }

      if ((init.method ?? "GET") === "GET") {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(buildPayload(yourColor)),
        };
      }

      if (url.endsWith("/resign")) {
        if (yourColor === "spectator") {
          return { status: 403, headers: {}, body: JSON.stringify({ error: "Spectator read-only" }) };
        }
        serverOutcome = "resigned";
        serverWinner = oppositeColor(yourColor);
        serverInCheck = null;
        serverSeq += 1;
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(buildPayload(yourColor)),
        };
      }

      if (url.endsWith("/rematch")) {
        assert.notEqual(yourColor, "spectator");
        serverPos = createInitialPosition();
        serverLastMove = null;
        serverLastMoveSan = null;
        serverOutcome = "playing";
        serverWinner = null;
        serverInCheck = null;
        serverHistory = [];
        serverSeq += 1;
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(buildPayload(yourColor)),
        };
      }

      if (yourColor === "spectator") {
        return { status: 403, headers: {}, body: JSON.stringify({ error: "Spectator read-only" }) };
      }

      const body = JSON.parse(init.body ?? "{}") as {
        from: string;
        to: string;
        expectedSeq: number;
        promotion?: PromotionPiece;
      };
      if (yourColor !== serverPos.turn || body.expectedSeq !== serverSeq || serverOutcome !== "playing") {
        return { status: 409, headers: {}, body: JSON.stringify({ error: "Not your turn or stale seq" }) };
      }
      const applied = applyChessMove(serverPos, body.from, body.to, body.promotion);
      if ("error" in applied) {
        return { status: 400, headers: {}, body: JSON.stringify({ error: applied.error }) };
      }
      serverPos = applied.position;
      serverSeq += 1;
      serverLastMove = applied.notation;
      serverLastMoveSan = applied.san;
      serverOutcome = applied.outcome;
      serverWinner = applied.winner;
      serverInCheck = applied.inCheck;
      serverHistory.push({
        seq: serverSeq,
        color: yourColor,
        from: applied.move.from,
        to: applied.move.to,
        piece: applied.move.piece,
        san: applied.san,
      });

      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildPayload(yourColor)),
      };
    };

    let voiceState: {
      state: "disconnected" | "connecting" | "connected";
      roomKey: string | null;
      localMicEnabled: boolean;
      localCameraEnabled: boolean;
      localScreenEnabled: boolean;
      participants: Array<{
        participantScopedId: string;
        displayName: string;
        micEnabled: boolean;
        cameraEnabled: boolean;
        screenEnabled: boolean;
      }>;
    } = {
      state: "disconnected",
      roomKey: null,
      localMicEnabled: false,
      localCameraEnabled: false,
      localScreenEnabled: false,
      participants: [],
    };
    const voiceJoinedKeys: string[] = [];

    const bootPlayer = async (userId: string, displayName: string, seat: ChessSeat, camTrackId?: string) => {
      const postedCards: Array<Record<string, unknown>> = [];
      let mountedRef!: ReturnType<typeof mountApp>;
      const broker = new CapabilityBroker({
        manifest: built.manifest,
        userId,
        channelId: "chan-chess",
        authPrivateKeyHex: "",
        authPublicKeyHex: "",
        getHostSession: () =>
          generateMezonWebAppData({
            user: { id: userId, username: displayName.toLowerCase(), display_name: displayName },
            appToken,
          }),
        voiceRoom: {
          join: ({ roomKey, audio, video }) => {
            voiceJoinedKeys.push(roomKey);
            voiceState = {
              state: "connected",
              roomKey,
              localMicEnabled: audio,
              localCameraEnabled: video,
              localScreenEnabled: false,
              participants: [
                {
                  participantScopedId: userId,
                  displayName,
                  micEnabled: audio,
                  cameraEnabled: video,
                  screenEnabled: false,
                },
                {
                  participantScopedId: "opponent",
                  displayName: "Opponent",
                  micEnabled: true,
                  cameraEnabled: Boolean(camTrackId),
                  screenEnabled: false,
                },
              ],
            };
            return voiceState;
          },
          leave: () => {
            voiceState = {
              state: "disconnected",
              roomKey: null,
              localMicEnabled: false,
              localCameraEnabled: false,
              localScreenEnabled: false,
              participants: [],
            };
            return voiceState;
          },
          setMicrophoneEnabled: (enabled) => {
            voiceState = { ...voiceState, localMicEnabled: enabled };
            return voiceState;
          },
          setCameraEnabled: (enabled) => {
            voiceState = { ...voiceState, localCameraEnabled: enabled };
            return voiceState;
          },
          setScreenShareEnabled: (enabled) => {
            voiceState = { ...voiceState, localScreenEnabled: enabled };
            return voiceState;
          },
        },
        onPostCard: (c) => postedCards.push(c),
        onControlMessage: (msgBytes) => mountedRef.runtime.receiveHostMessage(msgBytes),
        netDeps: {
          dnsLookup: async () => ["93.184.216.34"],
          fetcher: (url, init) => handleChessApi(url, init),
        },
      });

      const win = new Window();
      const doc = win.document as unknown as Document;
      const mountEl = doc.createElement("div");
      doc.body.appendChild(mountEl);

      const streamObj = new win.MediaStream();
      const screenStreamObj = new win.MediaStream();
      const renderer = new ShadowDomRenderer(mountEl, {
        bundleReader: reader,
        mintGestureToken: () => broker.gestures.mint(),
        sfuRemoteVideoEnabled: true,
        resolveRemoteVideoStream: (tid) =>
          tid === camTrackId ? streamObj : tid === "screen-black" ? screenStreamObj : null,
        sendControlMessage: (msgBytes) => {
          mountedRef.runtime.receiveHostMessage(msgBytes);
        },
      });
      mountedRef = mountApp(chessApp, {
        instanceId: `chess-${seat}`,
        platform: "web",
        hostVersion: "2.4.0",
        supportedFeatures: ["surface2d", "chat_card_post", "sfu_remote_video", "sfu_voice_room"],
        user: { scopedId: userId, displayName },
        channel: { scopedId: "chan-chess", type: "channel" },
        bridge: {
          sendCommit: (pkt) => renderer.applyCommit(pkt),
          sendCapCall: (callBytes) => {
            void broker.handleCapCallBytes(callBytes).then((resBytes) => {
              if (resBytes) mountedRef.runtime.receiveHostMessage(resBytes);
            });
          },
        },
      });
      await mountedRef.runtime.triggerMount();

      const findButtonByAria = (aria: string): HTMLButtonElement => {
        const all = Array.from(renderer.getShadowRoot().querySelectorAll("button")) as unknown as HTMLButtonElement[];
        const found = all.find((b) => b.getAttribute("aria-label") === aria || b.textContent === aria);
        assert.ok(found, `Missing button ${aria}`);
        return found;
      };
      const allSpans = (): string[] =>
        Array.from(renderer.getShadowRoot().querySelectorAll("span")).map((el) => el.textContent ?? "");
      const flush = async () => {
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => setTimeout(r, 10));
          mountedRef.runtime.flushNow();
        }
      };
      await flush();

      if (camTrackId) {
        renderer.setAuthorizedRemoteVideoTracks([camTrackId, "screen-black"]);
        const videoChunks = broker.setRemoteVideoTracks({
          callActive: true,
          tracks: [
            {
              trackId: camTrackId,
              participantScopedId: "opponent",
              displayName: "Opponent",
              source: "camera",
              enabled: true,
              muted: false,
            },
            {
              trackId: "screen-black",
              participantScopedId: "opponent",
              displayName: "Opponent",
              source: "screen",
              enabled: true,
              muted: false,
            },
          ],
        });
        for (const chunk of videoChunks) {
          mountedRef.runtime.receiveHostMessage(chunk);
        }
        await flush();
      }

      return { renderer, mountedRef, postedCards, findButtonByAria, allSpans, flush };
    };

    const white = await bootPlayer("user-white", "Alice", "white", "cam-black");
    const black = await bootPlayer("user-black", "Bob", "black");
    const spectator = await bootPlayer("user-spectator", "Charlie", "spectator");

    try {
      assert.equal(loginCount, 3);
      assert.ok(white.allSpans().includes("Signed in: Alice (@alice)"));
      assert.ok(black.allSpans().includes("Signed in: Bob (@bob)"));
      assert.ok(spectator.allSpans().includes("Signed in: Charlie (@charlie)"));

      const videos = Array.from(white.renderer.getShadowRoot().querySelectorAll("video")) as unknown as HTMLVideoElement[];
      assert.equal(videos.length, 2);
      assert.equal(videos[0]?.muted, true);
      assert.equal(videos[0]?.dataset.trackId, "cam-black");
      assert.equal(videos[1]?.muted, true);
      assert.equal(videos[1]?.dataset.trackId, "screen-black");

      white.findButtonByAria("Join Voice").click();
      await white.flush();
      assert.equal(voiceJoinedKeys[0], "chan-chess");
      white.findButtonByAria("Cam: Off").click();
      await white.flush();
      assert.equal(white.findButtonByAria("Cam: On").textContent, "Cam: On");
      white.findButtonByAria("Share Screen").click();
      await white.flush();
      assert.equal(white.findButtonByAria("Stop Screen").textContent, "Stop Screen");
      white.findButtonByAria("Leave Voice").click();
      await white.flush();
      assert.equal(white.findButtonByAria("Join Voice").textContent, "Join Voice");

      // White selects e2 -> legal target bullets shown on e3 and e4, then moves e2 -> e4
      white.findButtonByAria("square-e2").click();
      await white.flush();
      assert.equal(white.findButtonByAria("square-e2").textContent, "[♙]");
      assert.equal(white.findButtonByAria("square-e3").textContent, "•");
      assert.equal(white.findButtonByAria("square-e4").textContent, "•");

      white.findButtonByAria("square-e4").click();
      await white.flush();
      assert.equal(serverSeq, 2);
      assert.equal(serverPos.turn, "black");
      assert.equal(white.findButtonByAria("square-e4").textContent, "♙");
      assert.equal(white.findButtonByAria("square-e2").textContent, "");

      // Black syncs and plays e7 -> e5
      black.findButtonByAria("Sync Turn").click();
      await black.flush();
      assert.equal(black.findButtonByAria("square-e4").textContent, "♙");

      black.findButtonByAria("square-e7").click();
      black.findButtonByAria("square-e5").click();
      await black.flush();
      assert.equal(serverSeq, 3);
      assert.equal(serverPos.turn, "white");

      // Client-side rules block clicking piece with 0 moves (e4 blocked by e5) and reject illegal jump d1 -> e7
      white.findButtonByAria("Sync Turn").click();
      await white.flush();
      white.findButtonByAria("square-e4").click();
      await white.flush();
      assert.ok(white.allSpans().includes("No legal moves from e4"));

      white.findButtonByAria("square-d1").click();
      await white.flush();
      white.findButtonByAria("square-e7").click();
      await white.flush();
      assert.equal(serverSeq, 3);
      assert.ok(white.allSpans().includes("Illegal move: d1->e7"));

      // Spectator Charlie syncs live board and cannot submit moves
      spectator.findButtonByAria("Sync Turn").click();
      await spectator.flush();
      assert.equal(spectator.findButtonByAria("square-e4").textContent, "♙");
      assert.equal(spectator.findButtonByAria("square-e5").textContent, "♟");
      spectator.findButtonByAria("square-d2").click();
      await spectator.flush();
      assert.ok(spectator.allSpans().includes("Spectating live match — moves are disabled"));

      // Invalidate White's session token; Share Move / Sync Turn auto-refreshes via host session
      for (const [tok, seat] of sessionTokenToSeat.entries()) {
        if (seat === "white") sessionTokenToSeat.delete(tok);
      }
      white.findButtonByAria("Sync Turn").click();
      await white.flush();
      assert.equal(loginCount, 4);

      white.findButtonByAria("Share Move").click();
      await white.flush();
      assert.equal(white.postedCards.length, 1);
      assert.equal(white.postedCards[0]?.title, "Chess Match (#3)");
      assert.equal(white.postedCards[0]?.body, "Last move: e7->e5");

      // White resigns -> outcome banner updates, then Rematch resets the board
      white.findButtonByAria("Resign").click();
      await white.flush();
      assert.equal(serverOutcome, "resigned");
      assert.equal(serverWinner, "black");
      assert.ok(white.allSpans().some((t) => t.includes("RESIGNED")));

      white.findButtonByAria("Rematch").click();
      await white.flush();
      assert.equal(serverOutcome, "playing");
      assert.equal(white.findButtonByAria("square-e2").textContent, "♙");
      assert.equal(white.findButtonByAria("square-e4").textContent, "");
    } finally {
      await white.mountedRef.runtime.triggerUnmount();
      await black.mountedRef.runtime.triggerUnmount();
      await spectator.mountedRef.runtime.triggerUnmount();
      white.mountedRef.dispose();
      black.mountedRef.dispose();
      spectator.mountedRef.dispose();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
