import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { verifyMezonWebAppData } from "@mezon/capp-sdk/auth";
import {
  applyChessMove,
  createInitialPosition,
  oppositeColor,
  type ChessColor,
  type ChessGameState,
  type ChessMoveRecord,
  type ChessPlayerInfo,
  type ChessPlayersMap,
  type ChessPosition,
  type ChessSeat,
  type GameOutcome,
  type PromotionPiece,
} from "../src/chess-engine.js";

interface AuthSession {
  userId: string;
  username?: string;
  displayName: string;
  pinnedColor?: ChessColor;
}

interface GameRoom {
  channelId: string;
  seq: number;
  position: ChessPosition;
  turn: ChessColor;
  board: string[];
  lastMove: string | null;
  lastMoveSan: string | null;
  outcome: GameOutcome;
  winner: ChessColor | null;
  inCheck: ChessColor | null;
  history: ChessMoveRecord[];
  voiceRoomKey: string;
  players: ChessPlayersMap;
  seatByUserId: Map<string, ChessSeat>;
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

function capitalizeColor(color: ChessColor): string {
  return color === "white" ? "White" : "Black";
}

function formatStatusText(room: GameRoom, yourColor: ChessSeat): string {
  if (room.outcome === "checkmate" && room.winner) {
    return `Checkmate! ${capitalizeColor(room.winner)} wins`;
  }
  if (room.outcome === "stalemate") {
    return "Stalemate — Draw";
  }
  if (room.outcome === "draw_insufficient") {
    return "Draw — Insufficient material";
  }
  if (room.outcome === "draw_50move") {
    return "Draw — 50-move rule";
  }
  if (room.outcome === "resigned" && room.winner) {
    const loser = oppositeColor(room.winner);
    return `${capitalizeColor(loser)} resigned — ${capitalizeColor(room.winner)} wins`;
  }

  const checkPrefix = room.inCheck === room.turn ? "Check! " : "";
  if (yourColor === "spectator") {
    return `${checkPrefix}Spectating — ${capitalizeColor(room.turn)} to move`;
  }
  if (room.turn === yourColor) {
    return `${checkPrefix}Your turn`;
  }
  return `${checkPrefix}Waiting for ${capitalizeColor(room.turn)}`;
}

export function createChessServer(opts: ChessServerOptions): ChessServerHandle {
  const pinnedByUserId = new Map<string, ChessColor>(Object.entries(opts.playersByUserId ?? {}));
  const sessions = new Map<string, AuthSession>();
  const rooms = new Map<string, GameRoom>();
  let loginCount = 0;
  let boundUrl = "";

  const getOrCreateRoom = (channelId: string): GameRoom => {
    let room = rooms.get(channelId);
    if (!room) {
      const initial = createInitialPosition();
      room = {
        channelId,
        seq: 1,
        position: initial,
        turn: initial.turn,
        board: [...initial.board],
        lastMove: null,
        lastMoveSan: null,
        outcome: "playing",
        winner: null,
        inCheck: null,
        history: [],
        voiceRoomKey: `match-${crypto.randomBytes(6).toString("hex")}`,
        players: { white: null, black: null },
        seatByUserId: new Map(),
      };
      rooms.set(channelId, room);
    }
    return room;
  };

  const resolveSeat = (room: GameRoom, session: AuthSession): ChessSeat => {
    const existing = room.seatByUserId.get(session.userId);
    if (existing) {
      if (existing === "white" || existing === "black") {
        const current = room.players[existing];
        if (current && current.userId === session.userId) {
          current.displayName = session.displayName;
        }
      }
      return existing;
    }

    const playerInfo: ChessPlayerInfo = {
      userId: session.userId,
      displayName: session.displayName,
    };

    if (session.pinnedColor) {
      const holder = room.players[session.pinnedColor];
      if (!holder || holder.userId === session.userId) {
        room.players[session.pinnedColor] = playerInfo;
        room.seatByUserId.set(session.userId, session.pinnedColor);
        return session.pinnedColor;
      }
    }

    if (room.players.white === null) {
      const reservedForOther = Array.from(pinnedByUserId.entries()).some(
        ([uid, col]) => col === "white" && uid !== session.userId
      );
      if (!reservedForOther) {
        room.players.white = playerInfo;
        room.seatByUserId.set(session.userId, "white");
        return "white";
      }
    }

    if (room.players.black === null) {
      const reservedForOther = Array.from(pinnedByUserId.entries()).some(
        ([uid, col]) => col === "black" && uid !== session.userId
      );
      if (!reservedForOther) {
        room.players.black = playerInfo;
        room.seatByUserId.set(session.userId, "black");
        return "black";
      }
    }

    room.seatByUserId.set(session.userId, "spectator");
    return "spectator";
  };

  const toClientState = (room: GameRoom, yourColor: ChessSeat): ChessGameState => ({
    seq: room.seq,
    turn: room.turn,
    yourColor,
    lastMove: room.lastMove,
    lastMoveSan: room.lastMoveSan,
    status: formatStatusText(room, yourColor),
    board: [...room.board],
    castling: { ...room.position.castling },
    enPassant: room.position.enPassant,
    halfMoveClock: room.position.halfMoveClock,
    fullMoveNumber: room.position.fullMoveNumber,
    outcome: room.outcome,
    winner: room.winner,
    inCheck: room.inCheck,
    history: room.history.map((h) => ({ ...h })),
    players: {
      white: room.players.white ? { ...room.players.white } : null,
      black: room.players.black ? { ...room.players.black } : null,
    },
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

    if (pathname === "/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/v1/auth/mezon" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const webAppData = typeof body.webAppData === "string" ? body.webAppData : "";
        const verified = verifyMezonWebAppData(webAppData, opts.appToken, {
          maxAgeSec: opts.maxAgeSec ?? 300,
        });
        const pinnedColor = pinnedByUserId.get(verified.user.id);
        loginCount += 1;
        const accessToken = `chess-sess-${verified.user.id}-${crypto.randomBytes(12).toString("hex")}`;
        const displayName =
          verified.user.displayName || verified.user.username || verified.user.id;
        sessions.set(accessToken, {
          userId: verified.user.id,
          username: verified.user.username,
          displayName,
          ...(pinnedColor ? { pinnedColor } : {}),
        });
        sendJson(res, 200, {
          accessToken,
          expiresInSec: 300,
          user: verified.user,
          ...(pinnedColor ? { yourColor: pinnedColor } : {}),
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
      const yourColor = resolveSeat(room, session);
      sendJson(res, 200, toClientState(room, yourColor));
      return;
    }

    const gameMoveMatch = /^\/v1\/games\/([^/]+)\/move$/.exec(pathname);
    if (gameMoveMatch && req.method === "POST") {
      const channelId = decodeURIComponent(gameMoveMatch[1]!);
      const room = getOrCreateRoom(channelId);
      const yourColor = resolveSeat(room, session);

      if (yourColor === "spectator") {
        sendJson(res, 403, { error: "Spectators cannot make moves" });
        return;
      }

      let body: {
        from?: string;
        to?: string;
        expectedSeq?: number;
        promotion?: PromotionPiece;
      };
      try {
        body = (await readJsonBody(req)) as typeof body;
      } catch {
        sendJson(res, 400, { error: "Malformed move JSON" });
        return;
      }

      if (room.outcome !== "playing") {
        sendJson(res, 409, { error: "Game is already over" });
        return;
      }

      if (yourColor !== room.position.turn || body.expectedSeq !== room.seq) {
        sendJson(res, 409, { error: "Not your turn or stale sequence" });
        return;
      }

      const from = String(body.from ?? "");
      const to = String(body.to ?? "");
      const promo = body.promotion;
      const applied = applyChessMove(room.position, from, to, promo);
      if ("error" in applied) {
        sendJson(res, 400, { error: applied.error });
        return;
      }

      room.position = applied.position;
      room.turn = applied.position.turn;
      room.board = [...applied.position.board];
      room.seq += 1;
      room.lastMove = applied.notation;
      room.lastMoveSan = applied.san;
      room.outcome = applied.outcome;
      room.winner = applied.winner;
      room.inCheck = applied.inCheck;
      room.history.push({
        seq: room.seq,
        color: yourColor,
        from: applied.move.from,
        to: applied.move.to,
        piece: applied.move.piece,
        ...(applied.move.captured ? { captured: applied.move.captured } : {}),
        ...(applied.move.promotion ? { promotion: applied.move.promotion } : {}),
        san: applied.san,
      });

      sendJson(res, 200, toClientState(room, yourColor));
      return;
    }

    const gameResignMatch = /^\/v1\/games\/([^/]+)\/resign$/.exec(pathname);
    if (gameResignMatch && req.method === "POST") {
      const channelId = decodeURIComponent(gameResignMatch[1]!);
      const room = getOrCreateRoom(channelId);
      const yourColor = resolveSeat(room, session);
      if (yourColor === "spectator") {
        sendJson(res, 403, { error: "Spectators cannot resign" });
        return;
      }
      if (room.outcome !== "playing") {
        sendJson(res, 409, { error: "Game is already over" });
        return;
      }
      room.outcome = "resigned";
      room.winner = oppositeColor(yourColor);
      room.inCheck = null;
      room.seq += 1;
      sendJson(res, 200, toClientState(room, yourColor));
      return;
    }

    const gameRematchMatch = /^\/v1\/games\/([^/]+)\/rematch$/.exec(pathname);
    if (gameRematchMatch && req.method === "POST") {
      const channelId = decodeURIComponent(gameRematchMatch[1]!);
      const room = getOrCreateRoom(channelId);
      let yourColor = resolveSeat(room, session);
      if (yourColor === "spectator") {
        sendJson(res, 403, { error: "Spectators cannot start a rematch" });
        return;
      }
      let body: { swapColors?: boolean } = {};
      try {
        body = (await readJsonBody(req)) as { swapColors?: boolean };
      } catch {
        // Default no swap
      }

      const fresh = createInitialPosition();
      room.position = fresh;
      room.turn = fresh.turn;
      room.board = [...fresh.board];
      room.lastMove = null;
      room.lastMoveSan = null;
      room.outcome = "playing";
      room.winner = null;
      room.inCheck = null;
      room.history = [];
      room.seq += 1;

      if (body.swapColors === true) {
        const prevWhite = room.players.white;
        const prevBlack = room.players.black;
        room.players.white = prevBlack;
        room.players.black = prevWhite;
        if (room.players.white) room.seatByUserId.set(room.players.white.userId, "white");
        if (room.players.black) room.seatByUserId.set(room.players.black.userId, "black");
        yourColor = room.seatByUserId.get(session.userId) ?? "spectator";
      }

      sendJson(res, 200, toClientState(room, yourColor));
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
        const holdsColorInRoom = Array.from(rooms.values()).some(
          (room) => room.seatByUserId.get(sess.userId) === color
        );
        if (sess.pinnedColor === color || holdsColorInRoom) {
          sessions.delete(tok);
        }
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
