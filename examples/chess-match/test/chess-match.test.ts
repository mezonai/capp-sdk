import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { ControlMsgType, decodeControlMessage } from "@mezon/capp-wire";
import { generateEd25519KeyPair, openMza } from "@mezon/capp-bundle";
import { buildProject, keygenCommand, runDoctor, signCommand } from "@mezon/capp-cli";
import { CapabilityBroker, ShadowDomRenderer } from "@mezon/capp-host-web";
import { mountApp } from "@mezon/capp-sdk";
import { generateMezonWebAppData, verifyMezonWebAppData } from "@mezon/capp-sdk/auth";
import chessApp, { createInitialBoard, squareIndex, type ChessColor } from "../src/app.js";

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
    assert.deepEqual(reader.manifest.capabilities.network_allowlist, ["https://chess.example.com"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("examples/chess-match 2-player turn-based API flow + remote video on Web Shadow DOM", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-chess-e2e-"));
  try {
    const mzaPath = path.join(tmpDir, "chess.mza");
    const built = await buildProject(exampleDir, mzaPath);
    const reader = openMza(new Uint8Array(fs.readFileSync(mzaPath)), {
      requireDeveloperSig: false,
      requireRegistrySig: false,
    });

    const appToken = "mezon-chess-app-secret";
    // Authoritative turn-based Chess backend with automatic host-session login
    let serverSeq = 1;
    let serverTurn: ChessColor = "white";
    let serverLastMove: string | null = null;
    const serverBoard = createInitialBoard();
    const colorByUserId = new Map<string, ChessColor>([
      ["user-white", "white"],
      ["user-black", "black"],
    ]);
    const sessionTokenToColor = new Map<string, ChessColor>();
    let loginCount = 0;

    const handleChessApi = async (
      url: string,
      init: { method?: string; headers?: Record<string, string>; body?: string }
    ): Promise<{ status: number; headers: Record<string, string>; body: string }> => {
      if (url.endsWith("/v1/auth/mezon") && (init.method ?? "GET") === "POST") {
        const body = JSON.parse(init.body ?? "{}") as { webAppData?: string };
        const verified = verifyMezonWebAppData(body.webAppData ?? "", appToken, { maxAgeSec: 300 });
        const assignedColor = colorByUserId.get(verified.user.id);
        assert.ok(assignedColor, `Unknown Mezon user ${verified.user.id}`);
        loginCount += 1;
        const sessionToken = `chess-sess-${verified.user.id}-${loginCount}`;
        sessionTokenToColor.set(sessionToken, assignedColor);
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
      const yourColor = sessionTokenToColor.get(authHdr.slice(7));
      if (!yourColor) {
        return { status: 401, headers: {}, body: JSON.stringify({ error: "Expired session token" }) };
      }

      if ((init.method ?? "GET") === "GET") {
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            seq: serverSeq,
            turn: serverTurn,
            yourColor,
            lastMove: serverLastMove,
            status: serverTurn === yourColor ? "Your turn" : "Waiting",
            board: serverBoard,
          }),
        };
      }

      const body = JSON.parse(init.body ?? "{}") as { from: string; to: string; expectedSeq: number };
      if (yourColor !== serverTurn || body.expectedSeq !== serverSeq) {
        return { status: 409, headers: {}, body: JSON.stringify({ error: "Not your turn or stale seq" }) };
      }
      const fromIdx = squareIndex(body.from);
      const toIdx = squareIndex(body.to);
      assert.ok(fromIdx >= 0 && toIdx >= 0);
      const piece = serverBoard[fromIdx];
      assert.ok(piece && piece.startsWith(yourColor === "white" ? "w" : "b"));
      serverBoard[fromIdx] = "";
      serverBoard[toIdx] = piece;
      serverSeq += 1;
      serverTurn = serverTurn === "white" ? "black" : "white";
      serverLastMove = `${body.from}->${body.to}`;

      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          seq: serverSeq,
          turn: serverTurn,
          yourColor,
          lastMove: serverLastMove,
          status: "Move accepted",
          board: serverBoard,
        }),
      };
    };

    const bootPlayer = async (userId: string, displayName: string, color: ChessColor, camTrackId?: string) => {
      const postedCards: Array<Record<string, unknown>> = [];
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
        onPostCard: (c) => postedCards.push(c),
        netDeps: {
          dnsLookup: async () => ["93.184.216.34"],
          fetcher: (url, init) => handleChessApi(url, init),
        },
      });

      const win = new Window();
      const doc = win.document as unknown as Document;
      const mountEl = doc.createElement("div");
      doc.body.appendChild(mountEl);

      let mountedRef: ReturnType<typeof mountApp>;
      const streamObj = new win.MediaStream();
      const renderer = new ShadowDomRenderer(mountEl, {
        bundleReader: reader,
        mintGestureToken: () => broker.gestures.mint(),
        sfuRemoteVideoEnabled: true,
        resolveRemoteVideoStream: (tid) => (tid === camTrackId ? streamObj : null),
        sendControlMessage: (msgBytes) => {
          mountedRef.runtime.receiveHostMessage(msgBytes);
        },
      });
      mountedRef = mountApp(chessApp, {
        instanceId: `chess-${color}`,
        platform: "web",
        hostVersion: "2.4.0",
        supportedFeatures: ["surface2d", "sfu_remote_video"],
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
      const flush = async () => {
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => setTimeout(r, 10));
          mountedRef.runtime.flushNow();
        }
      };
      await flush();

      if (camTrackId) {
        renderer.setAuthorizedRemoteVideoTracks([camTrackId]);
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
          ],
        });
        for (const chunk of videoChunks) {
          mountedRef.runtime.receiveHostMessage(chunk);
        }
        await flush();
      }

      return { renderer, mountedRef, postedCards, findButtonByAria, flush };
    };

    const white = await bootPlayer("user-white", "Alice", "white", "cam-black");
    const black = await bootPlayer("user-black", "Bob", "black");

    try {
      // Automatic login ran on mount for both players without any manual login prompt
      assert.equal(loginCount, 2);

      // Opponent camera videoTile bound live on White's Shadow DOM
      const videos = Array.from(white.renderer.getShadowRoot().querySelectorAll("video")) as unknown as HTMLVideoElement[];
      assert.equal(videos.length, 1);
      assert.equal(videos[0]?.muted, true);
      assert.equal(videos[0]?.dataset.trackId, "cam-black");

      // White selects e2 -> e4
      white.findButtonByAria("square-e2").click();
      white.findButtonByAria("square-e4").click();
      await white.flush();

      assert.equal(serverSeq, 2);
      assert.equal(serverTurn, "black");
      assert.equal(white.findButtonByAria("square-e4").textContent, "e4:wP");
      assert.equal(white.findButtonByAria("square-e2").textContent, "e2");

      // Black taps Sync Turn -> receives White's e2->e4 move and plays e7->e5
      black.findButtonByAria("Sync Turn").click();
      await black.flush();
      assert.equal(black.findButtonByAria("square-e4").textContent, "e4:wP");

      black.findButtonByAria("square-e7").click();
      black.findButtonByAria("square-e5").click();
      await black.flush();
      assert.equal(serverSeq, 3);
      assert.equal(serverTurn, "white");

      // Simulate backend session invalidation -> Sync Turn auto-refreshes via host session and retries
      for (const [tok, col] of sessionTokenToColor.entries()) {
        if (col === "white") sessionTokenToColor.delete(tok);
      }
      white.findButtonByAria("Sync Turn").click();
      await white.flush();
      assert.equal(loginCount, 3);
      assert.equal(white.findButtonByAria("square-e5").textContent, "e5:bP");

      white.findButtonByAria("Share Move").click();
      await white.flush();
      assert.equal(white.postedCards.length, 1);
      assert.equal(white.postedCards[0]?.title, "Chess Match (#3)");
      assert.equal(white.postedCards[0]?.body, "Last move: e7->e5");
    } finally {
      await white.mountedRef.runtime.triggerUnmount();
      await black.mountedRef.runtime.triggerUnmount();
      white.mountedRef.dispose();
      black.mountedRef.dispose();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
