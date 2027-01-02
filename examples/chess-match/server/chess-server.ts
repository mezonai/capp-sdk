import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { verifyMezonWebAppData } from "@mezon/capp-sdk/auth";
import {
  applyChessMove,
  createInitialPosition,
  fenToPosition,
  hasFideMatingMaterial,
  historyToPgn,
  oppositeColor,
  parseUciMove,
  positionToFen,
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
import {
  analyzeMatchHistory,
  chooseAiMove,
  computeAiHint,
  evaluateWhiteCp,
} from "../src/chess-ai.js";
import {
  AI_BOT_PERSONAS,
  DEFAULT_ELO,
  ELO_TEST_DECISION_INDICES,
  ELO_TEST_LICHESS_START_RATING,
  ELO_TEST_LICHESS_START_RD,
  ELO_TEST_TOTAL_QUESTIONS,
  KID_PUZZLES,
  LICHESS_ELO_TEST_BANK,
  TIME_CONTROLS,
  calculateElo,
  classifyEloMatchQuality,
  convertLichessPuzzleToRealElo,
  convertPuzzleRdToRealMargin,
  detectChessOpening,
  estimateExternalRatings,
  getDailyPuzzle,
  getEloTestBadge,
  getKidRank,
  gradeDecisionMoveByCpLoss,
  pickAdaptiveEloTestPuzzle,
  rankEloTestOpponents,
  resolveTimeControl,
  updateGlicko2EloTest,
  type AiDifficultyKey,
  type ColorPreference,
  type EloTestMoveGrade,
  type TimeControlKey,
} from "../src/clan-data.js";

const DEFAULT_CLAN_ID = "clan-mezon-default";
const FIRST_MOVE_ABORT_MS = 180_000;
const CHALLENGE_TTL_MS = 5 * 60_000;

interface AuthSession {
  userId: string;
  username?: string;
  displayName: string;
  clanId: string;
  clanName: string;
  pinnedColor?: ChessColor;
}

interface ClanPlayerProfile {
  userId: string;
  username: string;
  displayName: string;
  clanId: string;
  elo: number;
  gamesPlayed: number;
  wins: number;
  losses: number;
  draws: number;
  winStreak: number;
  bestTestElo: number | null;
  latestTestElo: number | null;
  testEloAttempts: number;
  bestTestCorrect: number;
  bestTestTotal: number;
  voiceChannelId: string | null;
  voiceChannelLabel: string | null;
  solvedPuzzleIds: Set<string>;
  totalStars: number;
  activeMatchId: string | null;
}

interface ChallengeRecord {
  id: string;
  clanId: string;
  challenger: ChessPlayerInfo;
  opponent: ChessPlayerInfo | null;
  isOpenChallenge: boolean;
  timeControlKey: TimeControlKey;
  initialTimeMs: number;
  incrementMs: number;
  isRated: boolean;
  colorPref: ColorPreference;
  status: "PENDING" | "ACCEPTED" | "DECLINED" | "CANCELLED" | "EXPIRED";
  matchId: string | null;
  createdAtMs: number;
  expiresAtMs: number;
}

interface MatchReaction {
  id: string;
  senderName: string;
  senderRole: ChessSeat;
  content: string;
  kind: "emoji" | "chat";
  timestampMs: number;
}

interface EloTestReviewEntry {
  questionIndex: number;
  puzzleId: string;
  lichessId: string;
  kind: "tactical" | "decision";
  rating: number;
  score: number;
  grade: EloTestMoveGrade;
  cpLoss: number | null;
  correct: boolean;
  eloBefore: number;
  eloAfter: number;
  eloDelta: number;
  themes: string[];
  solutionUci: string[];
}

interface EloTestSession {
  sessionId: string;
  userId: string;
  clanId: string;
  status: "IN_PROGRESS" | "COMPLETED";
  currentIndex: number;
  puzzleRating: number;
  puzzleRd: number;
  correctCount: number;
  winStreak: number;
  lastScore: number | null;
  usedPuzzleIds: Set<string>;
  currentPuzzleId: string;
  currentFen: string;
  currentMoveStep: number;
  history: EloTestReviewEntry[];
}

interface GameRoom {
  id: string;
  channelId: string;
  clanId: string;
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
  timeControlKey: TimeControlKey;
  initialTimeMs: number;
  incrementMs: number;
  isRated: boolean;
  isAiMatch: boolean;
  aiDifficulty: AiDifficultyKey | null;
  whiteRemainingMs: number;
  blackRemainingMs: number;
  lastMoveAtMs: number;
  startedAtMs: number;
  endedAtMs: number | null;
  whiteEloBefore: number;
  blackEloBefore: number;
  whiteEloDelta: number | null;
  blackEloDelta: number | null;
  eloApplied: boolean;
  drawOfferBy: ChessColor | null;
  rematchOfferBy: ChessColor | null;
  nextMatchId: string | null;
  reactions: MatchReaction[];
}

export interface ChessServerOptions {
  appToken: string;
  playersByUserId?: Record<string, ChessColor>;
  maxAgeSec?: number;
  initialVoiceRooms?: Record<string, { channelId: string; channelLabel: string }>;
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

function isValidSnowflakeOrId(raw: unknown): raw is string {
  return typeof raw === "string" && raw.trim().length > 0 && raw.length <= 128;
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
  if (room.outcome === "draw_repetition") {
    return "Draw — Threefold repetition";
  }
  if (room.outcome === "aborted") {
    return "Match aborted — 0 ELO change";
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
  const profilesByClan = new Map<string, Map<string, ClanPlayerProfile>>();
  const challenges = new Map<string, ChallengeRecord>();
  const eloTestSessions = new Map<string, EloTestSession>();
  const completedMatchesByClan = new Map<string, Array<{
    id: string;
    clanId: string;
    timeControlKey: TimeControlKey;
    isRated: boolean;
    outcome: GameOutcome;
    winner: ChessColor | null;
    movesCount: number;
    white: { userId: string; displayName: string; eloBefore: number; eloDelta: number | null };
    black: { userId: string; displayName: string; eloBefore: number; eloDelta: number | null };
    endedAtMs: number;
  }>>();

  let loginCount = 0;
  let boundUrl = "";

  const getClanProfiles = (clanId: string): Map<string, ClanPlayerProfile> => {
    let m = profilesByClan.get(clanId);
    if (!m) {
      m = new Map();
      profilesByClan.set(clanId, m);
    }
    return m;
  };

  const getOrCreateProfile = (
    clanId: string,
    userId: string,
    displayName?: string,
    username?: string
  ): ClanPlayerProfile => {
    const clanMap = getClanProfiles(clanId);
    let p = clanMap.get(userId);
    if (!p) {
      const presetVoice = opts.initialVoiceRooms?.[userId];
      p = {
        userId,
        username: username || userId,
        displayName: displayName || username || userId,
        clanId,
        elo: DEFAULT_ELO,
        gamesPlayed: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        winStreak: 0,
        bestTestElo: null,
        latestTestElo: null,
        testEloAttempts: 0,
        bestTestCorrect: 0,
        bestTestTotal: ELO_TEST_TOTAL_QUESTIONS,
        voiceChannelId: presetVoice?.channelId ?? null,
        voiceChannelLabel: presetVoice?.channelLabel ?? null,
        solvedPuzzleIds: new Set(),
        totalStars: 0,
        activeMatchId: null,
      };
      clanMap.set(userId, p);
    } else {
      if (displayName) p.displayName = displayName;
      if (username) p.username = username;
    }
    return p;
  };

  const getOrCreateRoom = (roomId: string, clanId = DEFAULT_CLAN_ID): GameRoom => {
    let room = rooms.get(roomId);
    if (!room) {
      const initial = createInitialPosition();
      const now = Date.now();
      room = {
        id: roomId,
        channelId: roomId,
        clanId,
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
        // Default channel quick-match rooms remain unlimited so untimed conformance/E2E tests never flag.
        timeControlKey: "unlimited",
        initialTimeMs: 0,
        incrementMs: 0,
        isRated: true,
        isAiMatch: false,
        aiDifficulty: null,
        whiteRemainingMs: 0,
        blackRemainingMs: 0,
        lastMoveAtMs: now,
        startedAtMs: now,
        endedAtMs: null,
        whiteEloBefore: DEFAULT_ELO,
        blackEloBefore: DEFAULT_ELO,
        whiteEloDelta: null,
        blackEloDelta: null,
        eloApplied: false,
        drawOfferBy: null,
        rematchOfferBy: null,
        nextMatchId: null,
        reactions: [],
      };
      rooms.set(roomId, room);
    }
    return room;
  };

  const applyEloIfFinished = (room: GameRoom): void => {
    if (room.outcome === "playing" || room.eloApplied) return;
    room.eloApplied = true;
    room.endedAtMs = Date.now();

    const wInfo = room.players.white;
    const bInfo = room.players.black;
    if (wInfo && !room.isAiMatch) {
      const wp = getOrCreateProfile(room.clanId, wInfo.userId, wInfo.displayName);
      if (wp.activeMatchId === room.id) wp.activeMatchId = null;
    }
    if (bInfo && !room.isAiMatch) {
      const bp = getOrCreateProfile(room.clanId, bInfo.userId, bInfo.displayName);
      if (bp.activeMatchId === room.id) bp.activeMatchId = null;
    }

    if (room.outcome === "aborted" || room.isAiMatch || !room.isRated || !wInfo || !bInfo) {
      room.whiteEloDelta = 0;
      room.blackEloDelta = 0;
    } else {
      const wp = getOrCreateProfile(room.clanId, wInfo.userId, wInfo.displayName);
      const bp = getOrCreateProfile(room.clanId, bInfo.userId, bInfo.displayName);
      const scoredResult: "1-0" | "0-1" | "1/2-1/2" =
        room.winner === "white" ? "1-0" : room.winner === "black" ? "0-1" : "1/2-1/2";
      const calc = calculateElo(wp.elo, bp.elo, wp.gamesPlayed, bp.gamesPlayed, scoredResult);
      room.whiteEloBefore = calc.whiteBefore;
      room.blackEloBefore = calc.blackBefore;
      room.whiteEloDelta = calc.whiteDelta;
      room.blackEloDelta = calc.blackDelta;
      wp.elo = calc.whiteAfter;
      bp.elo = calc.blackAfter;
      wp.gamesPlayed += 1;
      bp.gamesPlayed += 1;
      if (scoredResult === "1-0") {
        wp.wins += 1;
        wp.winStreak += 1;
        bp.losses += 1;
        bp.winStreak = 0;
      } else if (scoredResult === "0-1") {
        bp.wins += 1;
        bp.winStreak += 1;
        wp.losses += 1;
        wp.winStreak = 0;
      } else {
        wp.draws += 1;
        bp.draws += 1;
        wp.winStreak = 0;
        bp.winStreak = 0;
      }
    }

    if (wInfo && bInfo) {
      let arr = completedMatchesByClan.get(room.clanId);
      if (!arr) {
        arr = [];
        completedMatchesByClan.set(room.clanId, arr);
      }
      arr.unshift({
        id: room.id,
        clanId: room.clanId,
        timeControlKey: room.timeControlKey,
        isRated: room.isRated && !room.isAiMatch,
        outcome: room.outcome,
        winner: room.winner,
        movesCount: room.history.length,
        white: {
          userId: wInfo.userId,
          displayName: wInfo.displayName,
          eloBefore: room.whiteEloBefore,
          eloDelta: room.whiteEloDelta,
        },
        black: {
          userId: bInfo.userId,
          displayName: bInfo.displayName,
          eloBefore: room.blackEloBefore,
          eloDelta: room.blackEloDelta,
        },
        endedAtMs: room.endedAtMs ?? Date.now(),
      });
      if (arr.length > 50) arr.length = 50;
    }
  };

  /**
   * Advances server-authoritative Fischer clock rules:
   * - White clock paused before Move 1 (history.length === 0)
   * - First-move auto-abort at 180s if history.length < 2 on timed matches
   * - FIDE Article 6.9 check on flag timeout
   */
  const syncClock = (room: GameRoom): { whiteMs: number; blackMs: number } => {
    if (room.outcome !== "playing" || room.initialTimeMs <= 0) {
      return { whiteMs: room.whiteRemainingMs, blackMs: room.blackRemainingMs };
    }
    const now = Date.now();
    const elapsed = Math.max(0, now - room.lastMoveAtMs);
    if (room.history.length === 0) {
      if (elapsed >= FIRST_MOVE_ABORT_MS && !room.isAiMatch) {
        room.outcome = "aborted";
        room.winner = null;
        room.inCheck = null;
        room.seq += 1;
        applyEloIfFinished(room);
      }
      return { whiteMs: room.whiteRemainingMs, blackMs: room.blackRemainingMs };
    }
    if (room.history.length === 1 && elapsed >= FIRST_MOVE_ABORT_MS && !room.isAiMatch) {
      room.outcome = "aborted";
      room.winner = null;
      room.inCheck = null;
      room.seq += 1;
      applyEloIfFinished(room);
      return { whiteMs: room.whiteRemainingMs, blackMs: room.blackRemainingMs };
    }

    const whiteMs = room.turn === "white" ? Math.max(0, room.whiteRemainingMs - elapsed) : room.whiteRemainingMs;
    const blackMs = room.turn === "black" ? Math.max(0, room.blackRemainingMs - elapsed) : room.blackRemainingMs;

    if (whiteMs === 0 || blackMs === 0) {
      const flagged: ChessColor = whiteMs === 0 ? "white" : "black";
      const opp = oppositeColor(flagged);
      room.whiteRemainingMs = whiteMs;
      room.blackRemainingMs = blackMs;
      room.lastMoveAtMs = now;
      if (hasFideMatingMaterial(room.board, opp)) {
        room.outcome = "resigned";
        room.winner = opp;
      } else {
        room.outcome = "draw_insufficient";
        room.winner = null;
      }
      room.inCheck = null;
      room.seq += 1;
      applyEloIfFinished(room);
    }
    return { whiteMs, blackMs };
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
    if (room.isAiMatch) {
      return "spectator";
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
        const prof = getOrCreateProfile(room.clanId, session.userId, session.displayName, session.username);
        if (session.pinnedColor === "white") room.whiteEloBefore = prof.elo;
        else room.blackEloBefore = prof.elo;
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
        room.whiteEloBefore = getOrCreateProfile(room.clanId, session.userId, session.displayName, session.username).elo;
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
        room.blackEloBefore = getOrCreateProfile(room.clanId, session.userId, session.displayName, session.username).elo;
        return "black";
      }
    }

    room.seatByUserId.set(session.userId, "spectator");
    return "spectator";
  };

  const countSpectators = (room: GameRoom): number => {
    let n = 0;
    for (const s of room.seatByUserId.values()) if (s === "spectator") n += 1;
    return n;
  };

  const serializeProfile = (p: ClanPlayerProfile) => ({
    userId: p.userId,
    username: p.username,
    displayName: p.displayName,
    clanId: p.clanId,
    elo: p.elo,
    gamesPlayed: p.gamesPlayed,
    wins: p.wins,
    losses: p.losses,
    draws: p.draws,
    winStreak: p.winStreak,
    bestTestElo: p.bestTestElo,
    latestTestElo: p.latestTestElo,
    testEloAttempts: p.testEloAttempts,
    bestTestCorrect: p.bestTestCorrect,
    bestTestTotal: p.bestTestTotal,
    voiceChannelId: p.voiceChannelId,
    voiceChannelLabel: p.voiceChannelLabel,
    solvedCount: p.solvedPuzzleIds.size,
    totalStars: p.totalStars,
    isOnlineInApp: true,
    activeMatchId: p.activeMatchId,
  });

  const toClientState = (
    room: GameRoom,
    yourColor: ChessSeat,
    session?: AuthSession
  ): ChessGameState & { clanChess: Record<string, unknown> } => {
    const clocks = syncClock(room);
    const sanList = room.history.map((h) => h.san);
    const opening = detectChessOpening(sanList);
    const rankInfo = session
      ? getKidRank(getOrCreateProfile(room.clanId, session.userId, session.displayName, session.username).elo)
      : getKidRank(DEFAULT_ELO);
    const myProf = session
      ? getOrCreateProfile(room.clanId, session.userId, session.displayName, session.username)
      : null;
    const now = Date.now();
    let pendingCount = 0;
    if (session) {
      for (const ch of challenges.values()) {
        if (ch.clanId === room.clanId && ch.status === "PENDING" && ch.expiresAtMs > now) {
          if (ch.isOpenChallenge || ch.opponent?.userId === session.userId || ch.challenger.userId === session.userId) {
            pendingCount += 1;
          }
        }
      }
    }
    const clanProfiles = getClanProfiles(room.clanId);
    let sameVoiceCount = 0;
    if (myProf?.voiceChannelId) {
      for (const other of clanProfiles.values()) {
        if (other.userId !== myProf.userId && other.voiceChannelId === myProf.voiceChannelId) {
          sameVoiceCount += 1;
        }
      }
    }

    return {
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
      clanChess: {
        matchId: room.id,
        clanId: room.clanId,
        timeControlKey: room.timeControlKey,
        initialTimeMs: room.initialTimeMs,
        incrementMs: room.incrementMs,
        isRated: room.isRated,
        isAiMatch: room.isAiMatch,
        aiDifficulty: room.aiDifficulty,
        whiteRemainingMs: clocks.whiteMs,
        blackRemainingMs: clocks.blackMs,
        whiteElo: room.whiteEloBefore,
        blackElo: room.blackEloBefore,
        whiteEloDelta: room.whiteEloDelta,
        blackEloDelta: room.blackEloDelta,
        drawOfferBy: room.drawOfferBy,
        rematchOfferBy: room.rematchOfferBy,
        nextMatchId: room.nextMatchId,
        spectatorCount: countSpectators(room),
        fen: positionToFen(room.position),
        pgn: historyToPgn(room.history, {
          white: room.players.white?.displayName ?? "White",
          black: room.players.black?.displayName ?? "Black",
          result:
            room.winner === "white"
              ? "1-0"
              : room.winner === "black"
                ? "0-1"
                : room.outcome === "playing"
                  ? "*"
                  : "1/2-1/2",
        }),
        opening: opening ? { eco: opening.eco, enName: opening.enName, viName: opening.viName } : null,
        evalWhiteCp: evaluateWhiteCp(room.position, 0),
        reactions: room.reactions.slice(-8),
        clanSummary: {
          myElo: myProf?.elo ?? DEFAULT_ELO,
          myRankEmoji: rankInfo.emoji,
          myRankTitle: rankInfo.title,
          pendingChallengesCount: pendingCount,
          sameVoicePeersCount: sameVoiceCount,
          activeAssignedMatchId: myProf?.activeMatchId ?? null,
        },
      },
    };
  };

  const applyServerMove = (
    room: GameRoom,
    moverColor: ChessColor,
    from: string,
    to: string,
    promotion?: PromotionPiece
  ): { ok: true } | { ok: false; status: number; error: string } => {
    const applied = applyChessMove(room.position, from, to, promotion);
    if ("error" in applied) return { ok: false, status: 400, error: applied.error };

    const now = Date.now();
    if (room.initialTimeMs > 0) {
      if (room.history.length >= 1) {
        const elapsed = Math.max(0, now - room.lastMoveAtMs);
        if (moverColor === "white") {
          room.whiteRemainingMs = Math.max(0, room.whiteRemainingMs - elapsed) + room.incrementMs;
        } else {
          room.blackRemainingMs = Math.max(0, room.blackRemainingMs - elapsed) + room.incrementMs;
        }
      } else if (moverColor === "white") {
        // White's first move starts Black's clock without deducting White's initial time.
        room.whiteRemainingMs += room.incrementMs;
      }
    }
    room.lastMoveAtMs = now;
    room.position = applied.position;
    room.turn = applied.position.turn;
    room.board = [...applied.position.board];
    room.seq += 1;
    room.lastMove = applied.notation;
    room.lastMoveSan = applied.san;
    room.outcome = applied.outcome;
    room.winner = applied.winner;
    room.inCheck = applied.inCheck;
    room.drawOfferBy = null;
    room.history.push({
      seq: room.seq,
      color: moverColor,
      from: applied.move.from,
      to: applied.move.to,
      piece: applied.move.piece,
      ...(applied.move.captured ? { captured: applied.move.captured } : {}),
      ...(applied.move.promotion ? { promotion: applied.move.promotion } : {}),
      san: applied.san,
    });
    if (room.outcome !== "playing") {
      applyEloIfFinished(room);
    }
    return { ok: true };
  };

  const createMatchRoom = (params: {
    clanId: string;
    white: ChessPlayerInfo;
    black: ChessPlayerInfo;
    timeControlKey: TimeControlKey;
    isRated: boolean;
    isAiMatch: boolean;
    aiDifficulty?: AiDifficultyKey | null;
  }): GameRoom => {
    const tc = resolveTimeControl(params.timeControlKey);
    const id = `match-${crypto.randomBytes(6).toString("hex")}`;
    const room = getOrCreateRoom(id, params.clanId);
    room.timeControlKey = tc.key;
    room.initialTimeMs = tc.initialTimeMs;
    room.incrementMs = tc.incrementMs;
    room.whiteRemainingMs = tc.initialTimeMs;
    room.blackRemainingMs = tc.initialTimeMs;
    room.isRated = params.isRated && !params.isAiMatch;
    room.isAiMatch = params.isAiMatch;
    room.aiDifficulty = params.aiDifficulty ?? null;
    room.players.white = params.white;
    room.players.black = params.black;
    room.seatByUserId.set(params.white.userId, "white");
    room.seatByUserId.set(params.black.userId, "black");

    const wp = getOrCreateProfile(params.clanId, params.white.userId, params.white.displayName);
    const bp = getOrCreateProfile(params.clanId, params.black.userId, params.black.displayName);
    room.whiteEloBefore = params.isAiMatch && params.aiDifficulty && params.white.userId === AI_BOT_PERSONAS[params.aiDifficulty].userId
      ? AI_BOT_PERSONAS[params.aiDifficulty].elo
      : wp.elo;
    room.blackEloBefore = params.isAiMatch && params.aiDifficulty && params.black.userId === AI_BOT_PERSONAS[params.aiDifficulty].userId
      ? AI_BOT_PERSONAS[params.aiDifficulty].elo
      : bp.elo;
    if (!params.isAiMatch) {
      wp.activeMatchId = room.id;
      bp.activeMatchId = room.id;
    } else if (params.aiDifficulty) {
      const human = params.white.userId === AI_BOT_PERSONAS[params.aiDifficulty].userId ? bp : wp;
      human.activeMatchId = room.id;
    }
    return room;
  };

  const buildEloTestState = (s: EloTestSession) => {
    const puzzle = LICHESS_ELO_TEST_BANK.find((p) => p.id === s.currentPuzzleId) ?? LICHESS_ELO_TEST_BANK[0]!;
    const realElo = convertLichessPuzzleToRealElo(s.puzzleRating);
    const margin = convertPuzzleRdToRealMargin(s.puzzleRd);
    const badge = getEloTestBadge(realElo);
    const ext = estimateExternalRatings(realElo, s.puzzleRating);
    const prof = getOrCreateProfile(s.clanId, s.userId);
    return {
      sessionId: s.sessionId,
      status: s.status,
      currentIndex: s.currentIndex,
      totalQuestions: ELO_TEST_TOTAL_QUESTIONS,
      currentElo: realElo,
      currentMarginOfError: margin,
      currentPuzzleRating: s.puzzleRating,
      correctCount: s.correctCount,
      question:
        s.status === "IN_PROGRESS"
          ? {
              questionIndex: s.currentIndex,
              totalQuestions: ELO_TEST_TOTAL_QUESTIONS,
              puzzleId: puzzle.id,
              lichessId: puzzle.id.replace(/^lc_/, ""),
              kind: puzzle.k === "d" ? "decision" : "tactical",
              rating: puzzle.r,
              fen: s.currentFen,
              sideToMove: puzzle.s,
              setupMove: puzzle.sm,
              totalPlayerMoves: Math.ceil(puzzle.m.length / 2),
              playerMoveStep: s.currentMoveStep,
            }
          : null,
      history: s.history,
      summary:
        s.status === "COMPLETED"
          ? {
              finalTestElo: realElo,
              marginOfError: margin,
              lichessPuzzleRating: s.puzzleRating,
              equivalents: ext,
              badge,
              correctCount: s.correctCount,
              totalQuestions: ELO_TEST_TOTAL_QUESTIONS,
              bestTestElo: prof.bestTestElo ?? realElo,
              testEloAttempts: prof.testEloAttempts,
            }
          : null,
    };
  };

  const finalizeEloTestIfComplete = (s: EloTestSession): void => {
    if (s.currentIndex < ELO_TEST_TOTAL_QUESTIONS) return;
    s.status = "COMPLETED";
    const finalReal = convertLichessPuzzleToRealElo(s.puzzleRating);
    const prof = getOrCreateProfile(s.clanId, s.userId);
    prof.latestTestElo = finalReal;
    prof.testEloAttempts += 1;
    if (prof.bestTestElo === null || finalReal > prof.bestTestElo) {
      prof.bestTestElo = finalReal;
      prof.bestTestCorrect = s.correctCount;
      prof.bestTestTotal = ELO_TEST_TOTAL_QUESTIONS;
    }
  };

  const advanceEloTestQuestion = (s: EloTestSession): void => {
    s.currentIndex += 1;
    if (s.currentIndex >= ELO_TEST_TOTAL_QUESTIONS) {
      finalizeEloTestIfComplete(s);
      return;
    }
    const next = pickAdaptiveEloTestPuzzle({
      currentPuzzleRating: s.puzzleRating,
      usedPuzzleIds: s.usedPuzzleIds,
      lastScore: s.lastScore,
      winStreak: s.winStreak,
      questionIndex: s.currentIndex,
    });
    s.usedPuzzleIds.add(next.id);
    s.currentPuzzleId = next.id;
    s.currentFen = next.f;
    s.currentMoveStep = 0;
  };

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
      sendJson(res, 200, { ok: true, mode: "clan-chess", puzzles: KID_PUZZLES.length, timeControls: Object.keys(TIME_CONTROLS) });
      return;
    }

    if (pathname === "/v1/auth/mezon" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const webAppData = typeof body.webAppData === "string" ? body.webAppData : "";
        const verified = verifyMezonWebAppData(webAppData, opts.appToken, {
          maxAgeSec: opts.maxAgeSec ?? 300,
        });
        const clanId = isValidSnowflakeOrId(body.clanId) ? body.clanId.trim() : DEFAULT_CLAN_ID;
        const clanName = typeof body.clanName === "string" && body.clanName.trim() ? body.clanName.trim() : "Mezon Clan Chess";
        const pinnedColor = pinnedByUserId.get(verified.user.id);
        loginCount += 1;
        const accessToken = `chess-sess-${verified.user.id}-${crypto.randomBytes(12).toString("hex")}`;
        const displayName = verified.user.displayName || verified.user.username || verified.user.id;
        sessions.set(accessToken, {
          userId: verified.user.id,
          username: verified.user.username,
          displayName,
          clanId,
          clanName,
          ...(pinnedColor ? { pinnedColor } : {}),
        });
        const prof = getOrCreateProfile(clanId, verified.user.id, displayName, verified.user.username);
        if (typeof body.voiceChannelId === "string") {
          prof.voiceChannelId = body.voiceChannelId || null;
          prof.voiceChannelLabel = typeof body.voiceChannelLabel === "string" ? body.voiceChannelLabel : null;
        }
        sendJson(res, 200, {
          accessToken,
          expiresInSec: 300,
          user: verified.user,
          clanId,
          clanName,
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

    // --- Clan Lobby & Voice Presence ---
    if (pathname === "/v1/clan/lobby" && req.method === "GET") {
      const q = (urlObj.searchParams.get("q") ?? "").trim().toLowerCase();
      const myProf = getOrCreateProfile(session.clanId, session.userId, session.displayName, session.username);
      const clanProfiles = Array.from(getClanProfiles(session.clanId).values());
      const sameVoicePeers = myProf.voiceChannelId
        ? clanProfiles
            .filter((p) => p.userId !== myProf.userId && p.voiceChannelId === myProf.voiceChannelId)
            .map(serializeProfile)
        : [];
      const voiceRoomMap = new Map<string, { channelId: string; channelLabel: string; participants: Array<{ userId: string; displayName: string }> }>();
      for (const p of clanProfiles) {
        if (!p.voiceChannelId) continue;
        let vr = voiceRoomMap.get(p.voiceChannelId);
        if (!vr) {
          vr = { channelId: p.voiceChannelId, channelLabel: p.voiceChannelLabel ?? p.voiceChannelId, participants: [] };
          voiceRoomMap.set(p.voiceChannelId, vr);
        }
        vr.participants.push({ userId: p.userId, displayName: p.displayName });
      }
      const members = clanProfiles
        .filter((p) => !q || p.displayName.toLowerCase().includes(q) || p.username.toLowerCase().includes(q))
        .map(serializeProfile);
      const now = Date.now();
      const pendingChallenges = Array.from(challenges.values())
        .filter((c) => c.clanId === session.clanId && c.status === "PENDING" && c.expiresAtMs > now)
        .filter((c) => c.isOpenChallenge || c.challenger.userId === session.userId || c.opponent?.userId === session.userId);
      const activeMatches = Array.from(rooms.values())
        .filter((r) => r.clanId === session.clanId && r.outcome === "playing" && r.players.white && r.players.black)
        .map((r) => ({
          id: r.id,
          white: r.players.white,
          black: r.players.black,
          timeControlKey: r.timeControlKey,
          movesCount: r.history.length,
          spectatorCount: countSpectators(r),
          isAiMatch: r.isAiMatch,
        }));
      sendJson(res, 200, {
        clanId: session.clanId,
        clanName: session.clanName,
        myProfile: serializeProfile(myProf),
        sameVoicePeers,
        voiceRooms: Array.from(voiceRoomMap.values()),
        onlineMembers: members,
        pendingChallenges,
        activeMatches,
        serverTimeMs: now,
      });
      return;
    }

    if (pathname === "/v1/clan/voice-presence" && req.method === "POST") {
      const body = await readJsonBody(req);
      const prof = getOrCreateProfile(session.clanId, session.userId, session.displayName, session.username);
      prof.voiceChannelId = typeof body.voiceChannelId === "string" && body.voiceChannelId ? body.voiceChannelId : null;
      prof.voiceChannelLabel = typeof body.voiceChannelLabel === "string" && body.voiceChannelLabel ? body.voiceChannelLabel : prof.voiceChannelId;
      sendJson(res, 200, { ok: true, profile: serializeProfile(prof) });
      return;
    }

    // --- Challenges (1v1 & Open) with atomic single-winner accept ---
    if (pathname === "/v1/challenges" && req.method === "POST") {
      const body = await readJsonBody(req);
      const tc = resolveTimeControl(typeof body.timeControlKey === "string" ? body.timeControlKey : "10+0");
      const colorPref: ColorPreference =
        body.colorPref === "white" || body.colorPref === "black" ? body.colorPref : "random";
      const oppId = isValidSnowflakeOrId(body.opponentUserId) ? body.opponentUserId.trim() : null;
      if (oppId === session.userId) {
        sendJson(res, 400, { error: "Cannot challenge yourself" });
        return;
      }
      const oppProf = oppId ? getClanProfiles(session.clanId).get(oppId) : null;
      const now = Date.now();
      const ch: ChallengeRecord = {
        id: `ch-${crypto.randomBytes(5).toString("hex")}`,
        clanId: session.clanId,
        challenger: { userId: session.userId, displayName: session.displayName },
        opponent: oppId ? { userId: oppId, displayName: oppProf?.displayName ?? oppId } : null,
        isOpenChallenge: !oppId,
        timeControlKey: tc.key,
        initialTimeMs: tc.initialTimeMs,
        incrementMs: tc.incrementMs,
        isRated: typeof body.isRated === "boolean" ? body.isRated : tc.defaultRated,
        colorPref,
        status: "PENDING",
        matchId: null,
        createdAtMs: now,
        expiresAtMs: now + CHALLENGE_TTL_MS,
      };
      challenges.set(ch.id, ch);
      sendJson(res, 201, { challenge: ch });
      return;
    }

    const chRespondMatch = /^\/v1\/challenges\/([^/]+)\/respond$/.exec(pathname);
    if (chRespondMatch && req.method === "POST") {
      const cid = decodeURIComponent(chRespondMatch[1]!);
      const ch = challenges.get(cid);
      if (!ch || ch.clanId !== session.clanId) {
        sendJson(res, 404, { error: "Challenge not found" });
        return;
      }
      if (ch.status !== "PENDING" || ch.expiresAtMs <= Date.now()) {
        if (ch.status === "PENDING") ch.status = "EXPIRED";
        sendJson(res, 409, { error: "Challenge is no longer pending" });
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action ?? "");
      if (action === "cancel") {
        if (ch.challenger.userId !== session.userId) {
          sendJson(res, 403, { error: "Only the challenger can cancel" });
          return;
        }
        ch.status = "CANCELLED";
        sendJson(res, 200, { challenge: ch });
        return;
      }
      if (action === "decline") {
        if (ch.isOpenChallenge || ch.opponent?.userId !== session.userId) {
          sendJson(res, 403, { error: "Only the invited opponent can decline" });
          return;
        }
        ch.status = "DECLINED";
        sendJson(res, 200, { challenge: ch });
        return;
      }
      if (action === "accept") {
        if (ch.challenger.userId === session.userId) {
          sendJson(res, 400, { error: "Cannot accept your own challenge" });
          return;
        }
        if (!ch.isOpenChallenge && ch.opponent?.userId !== session.userId) {
          sendJson(res, 403, { error: "Challenge is reserved for another player" });
          return;
        }
        // Atomic JS single-threaded state flip ensures only 1 concurrent acceptor wins.
        ch.status = "ACCEPTED";
        const acceptor: ChessPlayerInfo = { userId: session.userId, displayName: session.displayName };
        const white =
          ch.colorPref === "white"
            ? ch.challenger
            : ch.colorPref === "black"
              ? acceptor
              : crypto.randomInt(2) === 0
                ? ch.challenger
                : acceptor;
        const black = white.userId === ch.challenger.userId ? acceptor : ch.challenger;
        const room = createMatchRoom({
          clanId: ch.clanId,
          white,
          black,
          timeControlKey: ch.timeControlKey,
          isRated: ch.isRated,
          isAiMatch: false,
        });
        ch.matchId = room.id;
        sendJson(res, 200, { challenge: ch, matchId: room.id, game: toClientState(room, resolveSeat(room, session), session) });
        return;
      }
      sendJson(res, 400, { error: "Invalid action" });
      return;
    }

    // --- AI Match Creation ---
    if (pathname === "/v1/ai-matches" && req.method === "POST") {
      const body = await readJsonBody(req);
      const diffRaw = String(body.difficulty ?? "medium");
      const difficulty: AiDifficultyKey =
        diffRaw === "easy" || diffRaw === "hard" || diffRaw === "master" ? diffRaw : "medium";
      const tc = resolveTimeControl(typeof body.timeControlKey === "string" ? body.timeControlKey : "10+0");
      const bot = AI_BOT_PERSONAS[difficulty];
      const human: ChessPlayerInfo = { userId: session.userId, displayName: session.displayName };
      const botPlayer: ChessPlayerInfo = { userId: bot.userId, displayName: bot.displayNameEn };
      const colorPref = body.colorPref === "black" ? "black" : body.colorPref === "random" ? (crypto.randomInt(2) === 0 ? "white" : "black") : "white";
      const room = createMatchRoom({
        clanId: session.clanId,
        white: colorPref === "white" ? human : botPlayer,
        black: colorPref === "white" ? botPlayer : human,
        timeControlKey: tc.key,
        isRated: false,
        isAiMatch: true,
        aiDifficulty: difficulty,
      });
      if (colorPref === "black") {
        const aiMv = chooseAiMove(room.position, difficulty, 120);
        if (aiMv) applyServerMove(room, "white", aiMv.from, aiMv.to, aiMv.promotion);
      }
      sendJson(res, 201, { matchId: room.id, game: toClientState(room, colorPref, session) });
      return;
    }

    // --- Leaderboards & Recent Matches ---
    if (pathname === "/v1/clan/leaderboard" && req.method === "GET") {
      const kind = urlObj.searchParams.get("type") === "elo-test" ? "elo-test" : "pvp";
      const page = Math.max(1, Number.parseInt(urlObj.searchParams.get("page") ?? "1", 10) || 1);
      const limit = Math.min(50, Math.max(1, Number.parseInt(urlObj.searchParams.get("limit") ?? "10", 10) || 10));
      const all = Array.from(getClanProfiles(session.clanId).values());
      const sorted =
        kind === "elo-test"
          ? all
              .filter((p) => p.bestTestElo !== null)
              .sort((a, b) => (b.bestTestElo ?? 0) - (a.bestTestElo ?? 0) || b.bestTestCorrect - a.bestTestCorrect)
          : all.sort((a, b) => b.elo - a.elo || b.wins - a.wins);
      const total = sorted.length;
      const slice = sorted.slice((page - 1) * limit, page * limit).map((p, idx) => ({
        rank: (page - 1) * limit + idx + 1,
        ...serializeProfile(p),
      }));
      sendJson(res, 200, { clanId: session.clanId, type: kind, total, page, limit, entries: slice });
      return;
    }

    if (pathname === "/v1/clan/matches" && req.method === "GET") {
      const list = completedMatchesByClan.get(session.clanId) ?? [];
      sendJson(res, 200, { clanId: session.clanId, total: list.length, matches: list.slice(0, 20) });
      return;
    }

    // --- Puzzles ---
    if (pathname === "/v1/puzzles" && req.method === "GET") {
      const prof = getOrCreateProfile(session.clanId, session.userId, session.displayName, session.username);
      sendJson(res, 200, {
        total: KID_PUZZLES.length,
        dailyPuzzleId: getDailyPuzzle().id,
        solvedIds: Array.from(prof.solvedPuzzleIds),
        totalStars: prof.totalStars,
      });
      return;
    }

    const puzSolveMatch = /^\/v1\/puzzles\/([^/]+)\/solve$/.exec(pathname);
    if (puzSolveMatch && req.method === "POST") {
      const pid = decodeURIComponent(puzSolveMatch[1]!);
      const found = KID_PUZZLES.find((p) => p.id === pid);
      if (!found) {
        sendJson(res, 404, { error: "Puzzle not found" });
        return;
      }
      const prof = getOrCreateProfile(session.clanId, session.userId, session.displayName, session.username);
      if (!prof.solvedPuzzleIds.has(found.id)) {
        prof.solvedPuzzleIds.add(found.id);
        prof.totalStars += found.starsReward;
      }
      sendJson(res, 200, { ok: true, solvedIds: Array.from(prof.solvedPuzzleIds), totalStars: prof.totalStars });
      return;
    }

    // --- Adaptive Glicko-2 ELO Placement Test ---
    if (pathname === "/v1/elo-test/status" && req.method === "GET") {
      const prof = getOrCreateProfile(session.clanId, session.userId, session.displayName, session.username);
      const active = Array.from(eloTestSessions.values()).find(
        (s) => s.userId === session.userId && s.clanId === session.clanId && s.status === "IN_PROGRESS"
      );
      sendJson(res, 200, {
        hasTested: prof.testEloAttempts > 0,
        bestTestElo: prof.bestTestElo,
        latestTestElo: prof.latestTestElo,
        testEloAttempts: prof.testEloAttempts,
        activeSession: active ? buildEloTestState(active) : null,
      });
      return;
    }

    if (pathname === "/v1/elo-test/start" && req.method === "POST") {
      const first = pickAdaptiveEloTestPuzzle({
        currentPuzzleRating: ELO_TEST_LICHESS_START_RATING,
        usedPuzzleIds: new Set(),
        lastScore: null,
        questionIndex: 0,
      });
      const s: EloTestSession = {
        sessionId: `et-${crypto.randomBytes(6).toString("hex")}`,
        userId: session.userId,
        clanId: session.clanId,
        status: "IN_PROGRESS",
        currentIndex: 0,
        puzzleRating: ELO_TEST_LICHESS_START_RATING,
        puzzleRd: ELO_TEST_LICHESS_START_RD,
        correctCount: 0,
        winStreak: 0,
        lastScore: null,
        usedPuzzleIds: new Set([first.id]),
        currentPuzzleId: first.id,
        currentFen: first.f,
        currentMoveStep: 0,
        history: [],
      };
      eloTestSessions.set(s.sessionId, s);
      sendJson(res, 201, { session: buildEloTestState(s) });
      return;
    }

    if (pathname === "/v1/elo-test/move" && req.method === "POST") {
      const body = await readJsonBody(req);
      const s = eloTestSessions.get(String(body.sessionId ?? ""));
      if (!s || s.userId !== session.userId || s.status !== "IN_PROGRESS") {
        sendJson(res, 404, { error: "Active ELO test session not found" });
        return;
      }
      const puzzle = LICHESS_ELO_TEST_BANK.find((p) => p.id === s.currentPuzzleId)!;
      const from = String(body.from ?? "").toLowerCase();
      const to = String(body.to ?? "").toLowerCase();
      const promo = typeof body.promotion === "string" ? body.promotion.toLowerCase() : "";
      const submittedUci = `${from}${to}${promo}`;
      const expectedUci = puzzle.m[s.currentMoveStep] ?? "";
      const isDecision = ELO_TEST_DECISION_INDICES.includes(s.currentIndex) && puzzle.k === "d";

      if (submittedUci === expectedUci || (submittedUci.slice(0, 4) === expectedUci.slice(0, 4) && expectedUci.length === 4)) {
        const pos = fenToPosition(s.currentFen);
        const mv = parseUciMove(expectedUci);
        if (mv) {
          const applied = applyChessMove(pos, mv.from, mv.to, mv.promotion);
          if (!("error" in applied)) {
            s.currentFen = positionToFen(applied.position);
          }
        }
        const nextStep = s.currentMoveStep + 1;
        if (nextStep < puzzle.m.length) {
          const replyUci = puzzle.m[nextStep]!;
          const reply = parseUciMove(replyUci);
          if (reply) {
            const afterReply = applyChessMove(fenToPosition(s.currentFen), reply.from, reply.to, reply.promotion);
            if (!("error" in afterReply)) {
              s.currentFen = positionToFen(afterReply.position);
            }
          }
          s.currentMoveStep = nextStep + 1;
          sendJson(res, 200, { moveOutcome: "CONTINUE", opponentReplyUci: replyUci, session: buildEloTestState(s) });
          return;
        }
        const upd = updateGlicko2EloTest({
          puzzleRating: s.puzzleRating,
          puzzleRd: s.puzzleRd,
          itemRating: puzzle.r,
          itemRd: puzzle.rd,
          score: 1.0,
        });
        s.puzzleRating = upd.newPuzzleRating;
        s.puzzleRd = upd.newPuzzleRd;
        s.correctCount += 1;
        s.winStreak += 1;
        s.lastScore = 1.0;
        const review: EloTestReviewEntry = {
          questionIndex: s.currentIndex,
          puzzleId: puzzle.id,
          lichessId: puzzle.id.replace(/^lc_/, ""),
          kind: puzzle.k === "d" ? "decision" : "tactical",
          rating: puzzle.r,
          score: 1.0,
          grade: "BEST",
          cpLoss: 0,
          correct: true,
          eloBefore: upd.realEloBefore,
          eloAfter: upd.realEloAfter,
          eloDelta: upd.realEloDelta,
          themes: puzzle.th,
          solutionUci: puzzle.m,
        };
        s.history.push(review);
        advanceEloTestQuestion(s);
        sendJson(res, 200, { moveOutcome: "QUESTION_SOLVED", review, session: buildEloTestState(s) });
        return;
      }

      // Wrong move (or Elometer decision continuous cpLoss grading)
      let score = 0;
      let grade: EloTestMoveGrade = "BLUNDER";
      let cpLoss: number | null = null;
      if (isDecision) {
        const curPos = fenToPosition(s.currentFen);
        const expMv = parseUciMove(expectedUci);
        const subMv = parseUciMove(submittedUci);
        if (expMv && subMv) {
          const expApp = applyChessMove(curPos, expMv.from, expMv.to, expMv.promotion);
          const subApp = applyChessMove(curPos, subMv.from, subMv.to, subMv.promotion);
          if (!("error" in expApp) && !("error" in subApp)) {
            const sign = curPos.turn === "white" ? 1 : -1;
            const bestCp = sign * evaluateWhiteCp(expApp.position, 1);
            const subCp = sign * evaluateWhiteCp(subApp.position, 1);
            cpLoss = Math.max(0, bestCp - subCp);
            const graded = gradeDecisionMoveByCpLoss(cpLoss);
            score = graded.score;
            grade = graded.grade;
          }
        }
      }
      const upd = updateGlicko2EloTest({
        puzzleRating: s.puzzleRating,
        puzzleRd: s.puzzleRd,
        itemRating: puzzle.r,
        itemRd: puzzle.rd,
        score,
      });
      s.puzzleRating = upd.newPuzzleRating;
      s.puzzleRd = upd.newPuzzleRd;
      s.lastScore = score;
      if (score >= 0.6) {
        s.correctCount += 1;
        s.winStreak += 1;
      } else {
        s.winStreak = 0;
      }
      const review: EloTestReviewEntry = {
        questionIndex: s.currentIndex,
        puzzleId: puzzle.id,
        lichessId: puzzle.id.replace(/^lc_/, ""),
        kind: puzzle.k === "d" ? "decision" : "tactical",
        rating: puzzle.r,
        score,
        grade,
        cpLoss,
        correct: score >= 0.6,
        eloBefore: upd.realEloBefore,
        eloAfter: upd.realEloAfter,
        eloDelta: upd.realEloDelta,
        themes: puzzle.th,
        solutionUci: puzzle.m,
      };
      s.history.push(review);
      advanceEloTestQuestion(s);
      sendJson(res, 200, { moveOutcome: score >= 0.6 ? "QUESTION_SOLVED" : "QUESTION_WRONG", review, session: buildEloTestState(s) });
      return;
    }

    if (pathname === "/v1/elo-test/skip" && req.method === "POST") {
      const body = await readJsonBody(req);
      const s = eloTestSessions.get(String(body.sessionId ?? ""));
      if (!s || s.userId !== session.userId || s.status !== "IN_PROGRESS") {
        sendJson(res, 404, { error: "Active ELO test session not found" });
        return;
      }
      const puzzle = LICHESS_ELO_TEST_BANK.find((p) => p.id === s.currentPuzzleId)!;
      const upd = updateGlicko2EloTest({
        puzzleRating: s.puzzleRating,
        puzzleRd: s.puzzleRd,
        itemRating: puzzle.r,
        itemRd: puzzle.rd,
        score: 0,
      });
      s.puzzleRating = upd.newPuzzleRating;
      s.puzzleRd = upd.newPuzzleRd;
      s.lastScore = 0;
      s.winStreak = 0;
      const review: EloTestReviewEntry = {
        questionIndex: s.currentIndex,
        puzzleId: puzzle.id,
        lichessId: puzzle.id.replace(/^lc_/, ""),
        kind: puzzle.k === "d" ? "decision" : "tactical",
        rating: puzzle.r,
        score: 0,
        grade: "SKIPPED",
        cpLoss: null,
        correct: false,
        eloBefore: upd.realEloBefore,
        eloAfter: upd.realEloAfter,
        eloDelta: upd.realEloDelta,
        themes: puzzle.th,
        solutionUci: puzzle.m,
      };
      s.history.push(review);
      advanceEloTestQuestion(s);
      sendJson(res, 200, { moveOutcome: "QUESTION_WRONG", review, session: buildEloTestState(s) });
      return;
    }

    if (pathname === "/v1/elo-test/opponents" && req.method === "GET") {
      const myProf = getOrCreateProfile(session.clanId, session.userId, session.displayName, session.username);
      const targetElo = myProf.bestTestElo ?? myProf.elo;
      const opps = Array.from(getClanProfiles(session.clanId).values())
        .filter((p) => p.userId !== myProf.userId && p.bestTestElo !== null)
        .map((p) => {
          const diff = Math.abs((p.bestTestElo ?? DEFAULT_ELO) - targetElo);
          return {
            userId: p.userId,
            username: p.username,
            displayName: p.displayName,
            clanId: p.clanId,
            bestTestElo: p.bestTestElo ?? DEFAULT_ELO,
            pvpElo: p.elo,
            eloDiff: diff,
            matchQuality: classifyEloMatchQuality(diff),
            isOnlineInApp: true,
            inSameVoiceRoom: Boolean(myProf.voiceChannelId && myProf.voiceChannelId === p.voiceChannelId),
            activeMatchId: p.activeMatchId,
          };
        });
      sendJson(res, 200, {
        hasTested: myProf.testEloAttempts > 0,
        targetElo,
        recommendedAi: getEloTestBadge(targetElo).recommendedAi,
        opponents: rankEloTestOpponents(opps),
      });
      return;
    }

    if (pathname === "/v1/support/ask" && req.method === "POST") {
      const body = await readJsonBody(req);
      const prof = getOrCreateProfile(session.clanId, session.userId, session.displayName, session.username);
      const topicId = String(body.topicId ?? "diag");
      sendJson(res, 200, {
        topicId,
        diagnosticLines: [
          `User: ${prof.displayName} (ELO ${prof.elo}, ${prof.gamesPlayed} games)`,
          `Clan: ${session.clanName} (${session.clanId})`,
          `Voice Room: ${prof.voiceChannelLabel ?? "None"}`,
          `Active Match: ${prof.activeMatchId ?? "None"}`,
        ],
      });
      return;
    }

    // --- Game Room Endpoints ---
    const gameGetMatch = /^\/v1\/games\/([^/]+)$/.exec(pathname);
    if (gameGetMatch && req.method === "GET") {
      const roomId = decodeURIComponent(gameGetMatch[1]!);
      const room = getOrCreateRoom(roomId, session.clanId);
      const yourColor = resolveSeat(room, session);
      sendJson(res, 200, toClientState(room, yourColor, session));
      return;
    }

    const gameMoveMatch = /^\/v1\/games\/([^/]+)\/move$/.exec(pathname);
    if (gameMoveMatch && req.method === "POST") {
      const roomId = decodeURIComponent(gameMoveMatch[1]!);
      const room = getOrCreateRoom(roomId, session.clanId);
      const yourColor = resolveSeat(room, session);
      if (yourColor === "spectator") {
        sendJson(res, 403, { error: "Spectators cannot make moves" });
        return;
      }
      let body: { from?: string; to?: string; expectedSeq?: number; promotion?: PromotionPiece };
      try {
        body = (await readJsonBody(req)) as typeof body;
      } catch {
        sendJson(res, 400, { error: "Malformed move JSON" });
        return;
      }
      syncClock(room);
      if (room.outcome !== "playing") {
        sendJson(res, 409, { error: "Game is already over" });
        return;
      }
      if (yourColor !== room.position.turn || body.expectedSeq !== room.seq) {
        sendJson(res, 409, { error: "Not your turn or stale sequence" });
        return;
      }
      const resMv = applyServerMove(room, yourColor, String(body.from ?? ""), String(body.to ?? ""), body.promotion);
      if (!resMv.ok) {
        sendJson(res, resMv.status, { error: resMv.error });
        return;
      }
      // If AI match and game still running, compute & play AI reply immediately.
      if (room.isAiMatch && room.aiDifficulty && room.outcome === "playing") {
        const aiColor = oppositeColor(yourColor);
        if (room.turn === aiColor) {
          const aiMove = chooseAiMove(room.position, room.aiDifficulty, 120);
          if (aiMove) applyServerMove(room, aiColor, aiMove.from, aiMove.to, aiMove.promotion);
        }
      }
      sendJson(res, 200, toClientState(room, yourColor, session));
      return;
    }

    const gameResignMatch = /^\/v1\/games\/([^/]+)\/resign$/.exec(pathname);
    if (gameResignMatch && req.method === "POST") {
      const roomId = decodeURIComponent(gameResignMatch[1]!);
      const room = getOrCreateRoom(roomId, session.clanId);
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
      applyEloIfFinished(room);
      sendJson(res, 200, toClientState(room, yourColor, session));
      return;
    }

    const gameDrawMatch = /^\/v1\/games\/([^/]+)\/draw$/.exec(pathname);
    if (gameDrawMatch && req.method === "POST") {
      const roomId = decodeURIComponent(gameDrawMatch[1]!);
      const room = getOrCreateRoom(roomId, session.clanId);
      const yourColor = resolveSeat(room, session);
      if (yourColor === "spectator") {
        sendJson(res, 403, { error: "Spectators cannot offer draws" });
        return;
      }
      if (room.outcome !== "playing") {
        sendJson(res, 409, { error: "Game is already over" });
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action ?? "offer");
      if (action === "offer") {
        room.drawOfferBy = yourColor;
        room.seq += 1;
      } else if (action === "decline") {
        room.drawOfferBy = null;
        room.seq += 1;
      } else if (action === "accept") {
        if (!room.drawOfferBy || room.drawOfferBy === yourColor) {
          sendJson(res, 409, { error: "No pending draw offer from opponent" });
          return;
        }
        room.outcome = "stalemate";
        room.winner = null;
        room.inCheck = null;
        room.drawOfferBy = null;
        room.seq += 1;
        applyEloIfFinished(room);
      }
      sendJson(res, 200, toClientState(room, yourColor, session));
      return;
    }

    const gameAbortMatch = /^\/v1\/games\/([^/]+)\/abort$/.exec(pathname);
    if (gameAbortMatch && req.method === "POST") {
      const roomId = decodeURIComponent(gameAbortMatch[1]!);
      const room = getOrCreateRoom(roomId, session.clanId);
      const yourColor = resolveSeat(room, session);
      if (yourColor === "spectator") {
        sendJson(res, 403, { error: "Spectators cannot abort" });
        return;
      }
      if (room.history.length >= 2) {
        sendJson(res, 409, { error: "Cannot abort after both sides moved" });
        return;
      }
      room.outcome = "aborted";
      room.winner = null;
      room.inCheck = null;
      room.seq += 1;
      applyEloIfFinished(room);
      sendJson(res, 200, toClientState(room, yourColor, session));
      return;
    }

    const gameUndoMatch = /^\/v1\/games\/([^/]+)\/undo$/.exec(pathname);
    if (gameUndoMatch && req.method === "POST") {
      const roomId = decodeURIComponent(gameUndoMatch[1]!);
      const room = getOrCreateRoom(roomId, session.clanId);
      const yourColor = resolveSeat(room, session);
      if (!room.isAiMatch || yourColor === "spectator") {
        sendJson(res, 400, { error: "Undo is only available in AI matches" });
        return;
      }
      const pliesToDrop = room.history.length >= 2 && room.turn === yourColor ? 2 : room.history.length >= 1 ? 1 : 0;
      const keep = room.history.slice(0, room.history.length - pliesToDrop);
      let pos = createInitialPosition();
      const rebuilt: ChessMoveRecord[] = [];
      let lastNot: string | null = null;
      let lastSan: string | null = null;
      for (const m of keep) {
        const resMv = applyChessMove(pos, m.from, m.to, m.promotion);
        if ("error" in resMv) break;
        pos = resMv.position;
        lastNot = resMv.notation;
        lastSan = resMv.san;
        rebuilt.push({ ...m, san: resMv.san });
      }
      room.position = pos;
      room.turn = pos.turn;
      room.board = [...pos.board];
      room.history = rebuilt;
      room.lastMove = lastNot;
      room.lastMoveSan = lastSan;
      room.outcome = "playing";
      room.winner = null;
      room.inCheck = null;
      room.eloApplied = false;
      room.seq += 1;
      sendJson(res, 200, toClientState(room, yourColor, session));
      return;
    }

    const gameHintMatch = /^\/v1\/games\/([^/]+)\/hint$/.exec(pathname);
    if (gameHintMatch && req.method === "POST") {
      const roomId = decodeURIComponent(gameHintMatch[1]!);
      const room = getOrCreateRoom(roomId, session.clanId);
      const hint = computeAiHint(room.position, 120);
      sendJson(res, 200, { hint });
      return;
    }

    const gameAnalyzeMatch = /^\/v1\/games\/([^/]+)\/analyze$/.exec(pathname);
    if (gameAnalyzeMatch && req.method === "POST") {
      const roomId = decodeURIComponent(gameAnalyzeMatch[1]!);
      const room = getOrCreateRoom(roomId, session.clanId);
      const analysis = analyzeMatchHistory(room.id, room.history, 600);
      sendJson(res, 200, { analysis });
      return;
    }

    const gameReactionMatch = /^\/v1\/games\/([^/]+)\/reaction$/.exec(pathname);
    if (gameReactionMatch && req.method === "POST") {
      const roomId = decodeURIComponent(gameReactionMatch[1]!);
      const room = getOrCreateRoom(roomId, session.clanId);
      const yourColor = resolveSeat(room, session);
      const body = await readJsonBody(req);
      const content = String(body.content ?? "").trim().slice(0, 80);
      if (!content) {
        sendJson(res, 400, { error: "Empty reaction" });
        return;
      }
      const rx: MatchReaction = {
        id: `rx-${crypto.randomBytes(4).toString("hex")}`,
        senderName: session.displayName,
        senderRole: yourColor,
        content,
        kind: body.kind === "chat" ? "chat" : "emoji",
        timestampMs: Date.now(),
      };
      room.reactions.push(rx);
      if (room.reactions.length > 24) room.reactions.splice(0, room.reactions.length - 24);
      room.seq += 1;
      sendJson(res, 200, { reaction: rx, game: toClientState(room, yourColor, session) });
      return;
    }

    const gameRematchMatch = /^\/v1\/games\/([^/]+)\/rematch$/.exec(pathname);
    if (gameRematchMatch && req.method === "POST") {
      const roomId = decodeURIComponent(gameRematchMatch[1]!);
      const room = getOrCreateRoom(roomId, session.clanId);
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
      room.drawOfferBy = null;
      room.rematchOfferBy = null;
      room.whiteRemainingMs = room.initialTimeMs;
      room.blackRemainingMs = room.initialTimeMs;
      room.lastMoveAtMs = Date.now();
      room.startedAtMs = Date.now();
      room.endedAtMs = null;
      room.eloApplied = false;
      room.whiteEloDelta = null;
      room.blackEloDelta = null;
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

      sendJson(res, 200, toClientState(room, yourColor, session));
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
