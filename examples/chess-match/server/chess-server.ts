import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { verifyMezonWebAppData } from "@mezon/capp-sdk/auth";
import {
  createInitialBoard,
  squareIndex,
  type ChessColor,
  type ChessGameState,
} from "../src/app.js";

interface GameRoom {
  seq: number;
  turn: ChessColor;
  lastMove: string | null;
  board: string[];
  voiceRoomKey: string;
}

export interface ChessServerOptions {
  appToken: string;
  playersByUserId?: Record<string, ChessColor>;
  maxAgeSec?: number;
}

export interface ChessServerHandle {
  readonly url: string;
  listen(port?: number): Promise<string>;
  close(): Promise<void>;
  invalidateColor(color: ChessColor): void;
  getStats(): {
    loginCount: number;
    getGame(channelId: string): ChessGameState | null;
  };
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type, authorization",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  });
  res.end(JSON.stringify(body));
}

export function createChessServer(opts: ChessServerOptions): ChessServerHandle {
  const colorByUserId = new Map<string, ChessColor>(Object.entries(opts.playersByUserId ?? {}));
  const sessions = new Map<string, { color: ChessColor; userId: string }>();
  const rooms = new Map<string, GameRoom>();
  let loginCount = 0;
  let boundUrl = "";

  const getOrCreateRoom = (channelId: string): GameRoom => {
    let room = rooms.get(channelId);
    if (!room) {
      room = {
        seq: 1,
        turn: "white",
        lastMove: null,
        board: createInitialBoard(),
        voiceRoomKey: `match-${crypto.randomBytes(6).toString("hex")}`,
      };
      rooms.set(channelId, room);
    }
    return room;
  };

  const toClientState = (room: GameRoom, yourColor: ChessColor, statusText?: string): ChessGameState => ({
    seq: room.seq,
    turn: room.turn,
    yourColor,
    lastMove: room.lastMove,
    status: statusText ?? (room.turn === yourColor ? "Your turn" : "Waiting"),
    board: [...room.board],
    voiceRoomKey: room.voiceRoomKey,
  });

  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "content-type, authorization",
        "access-control-allow-methods": "GET, POST, OPTIONS",
      });
      res.end();
      return;
    }

    const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = urlObj.pathname;

    if (pathname === "/v1/auth/mezon" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const webAppData = typeof body.webAppData === "string" ? body.webAppData : "";
        const verified = verifyMezonWebAppData(webAppData, opts.appToken, {
          maxAgeSec: opts.maxAgeSec ?? 300,
        });
        let color = colorByUserId.get(verified.user.id);
        if (!color && !opts.playersByUserId) {
          const taken = new Set(colorByUserId.values());
          if (!taken.has("white")) color = "white";
          else if (!taken.has("black")) color = "black";
          if (color) colorByUserId.set(verified.user.id, color);
        }
        if (!color) {
          sendJson(res, 403, { error: "Player seat unavailable for user" });
          return;
        }
        loginCount += 1;
        const accessToken = `chess-sess-${color}-${crypto.randomBytes(12).toString("hex")}`;
        sessions.set(accessToken, { color, userId: verified.user.id });
        sendJson(res, 200, {
          accessToken,
          expiresInSec: 300,
          user: verified.user,
          yourColor: color,
        });
      } catch (err) {
        sendJson(res, 401, { error: err instanceof Error ? err.message : "Invalid host session" });
      }
      return;
    }

    const authHdr = req.headers.authorization ?? "";
    const session = authHdr.startsWith("Bearer ") ? sessions.get(authHdr.slice(7)) : undefined;
    if (!session) {
      sendJson(res, 401, { error: "Invalid or expired session token" });
      return;
    }

    const gameGetMatch = /^\/v1\/games\/([^/]+)$/.exec(pathname);
    if (gameGetMatch && req.method === "GET") {
      const channelId = decodeURIComponent(gameGetMatch[1]!);
      const room = getOrCreateRoom(channelId);
      sendJson(res, 200, toClientState(room, session.color));
      return;
    }

    const gameMoveMatch = /^\/v1\/games\/([^/]+)\/move$/.exec(pathname);
    if (gameMoveMatch && req.method === "POST") {
      const channelId = decodeURIComponent(gameMoveMatch[1]!);
      const room = getOrCreateRoom(channelId);
      let body: { from?: string; to?: string; expectedSeq?: number };
      try {
        body = (await readJsonBody(req)) as { from?: string; to?: string; expectedSeq?: number };
      } catch {
        sendJson(res, 400, { error: "Malformed move JSON" });
        return;
      }

      if (session.color !== room.turn || body.expectedSeq !== room.seq) {
        sendJson(res, 409, { error: "Not your turn or stale sequence" });
        return;
      }

      const from = String(body.from ?? "");
      const to = String(body.to ?? "");
      const fromIdx = squareIndex(from);
      const toIdx = squareIndex(to);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
        sendJson(res, 400, { error: "Invalid square" });
        return;
      }
      const piece = room.board[fromIdx] ?? "";
      const prefix = session.color === "white" ? "w" : "b";
      if (!piece.startsWith(prefix)) {
        sendJson(res, 400, { error: "No matching piece on source square" });
        return;
      }

      room.board[fromIdx] = "";
      room.board[toIdx] = piece;
      room.seq += 1;
      room.turn = room.turn === "white" ? "black" : "white";
      room.lastMove = `${from}->${to}`;
      sendJson(res, 200, toClientState(room, session.color, "Move accepted"));
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  });

  return {
    get url() {
      return boundUrl;
    },
    listen: async (port = 0) => {
      await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
      const addr = server.address() as AddressInfo;
      boundUrl = `http://127.0.0.1:${addr.port}`;
      return boundUrl;
    },
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
    invalidateColor: (color: ChessColor) => {
      for (const [tok, sess] of sessions.entries()) {
        if (sess.color === color) sessions.delete(tok);
      }
    },
    getStats: () => ({
      loginCount,
      getGame: (channelId: string) => {
        const room = rooms.get(channelId);
        return room ? toClientState(room, room.turn) : null;
      },
    }),
  };
}
