import {
  applyChessMove,
  boardPlacementFen,
  createInitialPosition,
  evaluateOutcome,
  getLegalMoves,
  pieceColor,
  pieceType,
  type ChessMove,
  type ChessMoveRecord,
  type ChessPosition,
  type PieceType,
  type PromotionPiece,
} from "./chess-engine.js";
import type { AiDifficultyKey } from "./clan-data.js";

export type MoveClassification =
  | "BOOK"
  | "BEST"
  | "GOOD"
  | "INACCURACY"
  | "MISTAKE"
  | "BLUNDER";

export interface AnalyzedMoveDto {
  ply: number;
  san: string;
  color: "w" | "b";
  evalAfterWhiteCp: number;
  cpLoss: number;
  classification: MoveClassification;
  bestMoveSan: string;
}

export interface MatchAnalysisDto {
  matchId: string;
  whiteAccuracy: number;
  blackAccuracy: number;
  whiteSummary: Record<MoveClassification, number>;
  blackSummary: Record<MoveClassification, number>;
  moves: AnalyzedMoveDto[];
}

export interface HintResult {
  from: string;
  to: string;
  san: string;
  promotion?: PromotionPiece;
}

const PIECE_VALUES: Record<PieceType, number> = {
  P: 100,
  N: 320,
  B: 330,
  R: 500,
  Q: 900,
  K: 20000,
};

const PST_PAWN = [
  0, 0, 0, 0, 0, 0, 0, 0,
  50, 50, 50, 50, 50, 50, 50, 50,
  10, 10, 20, 30, 30, 20, 10, 10,
  5, 5, 10, 27, 27, 10, 5, 5,
  0, 0, 0, 24, 24, 0, 0, 0,
  5, -5, -10, 0, 0, -10, -5, 5,
  5, 10, 10, -22, -22, 10, 10, 5,
  0, 0, 0, 0, 0, 0, 0, 0,
];

const PST_KNIGHT = [
  -50, -40, -30, -30, -30, -30, -40, -50,
  -40, -20, 0, 0, 0, 0, -20, -40,
  -30, 0, 10, 15, 15, 10, 0, -30,
  -30, 5, 15, 20, 20, 15, 5, -30,
  -30, 0, 15, 20, 20, 15, 0, -30,
  -30, 5, 10, 15, 15, 10, 5, -30,
  -40, -20, 0, 5, 5, 0, -20, -40,
  -50, -40, -30, -30, -30, -30, -40, -50,
];

const PST_BISHOP = [
  -20, -10, -10, -10, -10, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 10, 10, 5, 0, -10,
  -10, 5, 5, 10, 10, 5, 5, -10,
  -10, 0, 10, 10, 10, 10, 0, -10,
  -10, 10, 10, 10, 10, 10, 10, -10,
  -10, 5, 0, 0, 0, 0, 5, -10,
  -20, -10, -10, -10, -10, -10, -10, -20,
];

const PST_ROOK = [
  0, 0, 0, 0, 0, 0, 0, 0,
  5, 10, 10, 10, 10, 10, 10, 5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  0, 0, 0, 5, 5, 0, 0, 0,
];

const PST_QUEEN = [
  -20, -10, -10, -5, -5, -10, -10, -20,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -10, 0, 5, 5, 5, 5, 0, -10,
  -5, 0, 5, 5, 5, 5, 0, -5,
  0, 0, 5, 5, 5, 5, 0, -5,
  -10, 5, 5, 5, 5, 5, 0, -10,
  -10, 0, 5, 0, 0, 0, 0, -10,
  -20, -10, -10, -5, -5, -10, -10, -20,
];

const PST_KING_MID = [
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -30, -40, -40, -50, -50, -40, -40, -30,
  -20, -30, -30, -40, -40, -30, -30, -20,
  -10, -20, -20, -20, -20, -20, -20, -10,
  20, 20, 0, 0, 0, 0, 20, 20,
  20, 30, 10, 0, 0, 10, 30, 20,
];

const PST_KING_END = [
  -50, -40, -30, -20, -20, -30, -40, -50,
  -30, -20, -10, 0, 0, -10, -20, -30,
  -30, -10, 20, 30, 30, 20, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 30, 40, 40, 30, -10, -30,
  -30, -10, 20, 30, 30, 20, -10, -30,
  -30, -30, 0, 0, 0, 0, -30, -30,
  -50, -30, -30, -30, -30, -30, -30, -50,
];

export const OPENING_BOOK: Record<string, readonly string[]> = {
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w": ["e2e4", "d2d4", "g1f3", "c2c4"],
  "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b": ["c7c5", "e7e5", "e7e6", "c7c6"],
  "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b": ["g8f6", "d7d5"],
  "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b": ["e7e5", "g8f6", "c7c5"],
  "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b": ["d7d5", "g8f6", "c7c5"],
  "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w": ["g1f3"],
  "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b": ["b8c6", "g8f6"],
  "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w": ["f1b5", "f1c4", "d2d4"],
  "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b": ["a7a6", "g8f6"],
  "r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w": ["b5a4", "b5c6"],
  "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b": ["f8c5", "g8f6"],
  "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w": ["c2c3", "d2d3", "e1g1"],
  "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w": ["d2d3", "f3g5", "e1g1"],
  "r1bqkbnr/pppp1ppp/2n5/4p3/3PP3/5N2/PPP2PPP/RNBQKB1R b": ["e5d4"],
  "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w": ["g1f3", "b1c3", "c2c3"],
  "rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b": ["d7d6", "b8c6", "e7e6"],
  "rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR w": ["d2d4"],
  "rnbqkbnr/pppp1ppp/4p3/8/3PP3/8/PPP2PPP/RNBQKBNR b": ["d7d5"],
  "rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w": ["d2d4"],
  "rnbqkbnr/pp1ppppp/2p5/8/3PP3/8/PPP2PPP/RNBQKBNR b": ["d7d5"],
  "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w": ["c2c4", "g1f3", "c1f4"],
  "rnbqkb1r/pppppppp/5n2/8/3P4/8/PPP1PPPP/RNBQKBNR w": ["c2c4", "g1f3", "c1f4"],
  "rnbqkb1r/pppppppp/5n2/8/2PP4/8/PP2PPPP/RNBQKBNR b": ["e7e6", "g7g6"],
  "rnbqk2r/ppppppbp/5np1/8/2PP4/2N5/PP2PPPP/R1BQKBNR w": ["e2e4"],
};

export function evaluateWhiteCp(pos: ChessPosition, plyFromRoot = 0): number {
  const ev = evaluateOutcome(pos);
  if (ev.outcome === "checkmate") {
    return (ev.winner === "white" ? 1 : -1) * (10000 - plyFromRoot * 10);
  }
  if (ev.outcome !== "playing") {
    return 0;
  }

  let whiteMaterial = 0;
  let blackMaterial = 0;
  let whiteBishops = 0;
  let blackBishops = 0;

  for (let i = 0; i < 64; i++) {
    const p = pos.board[i] ?? "";
    if (!p) continue;
    const c = pieceColor(p);
    const t = pieceType(p);
    if (!c || !t || t === "K") continue;
    const val = PIECE_VALUES[t];
    if (c === "white") {
      whiteMaterial += val;
      if (t === "B") whiteBishops++;
    } else {
      blackMaterial += val;
      if (t === "B") blackBishops++;
    }
  }

  const isEndgame = whiteMaterial + blackMaterial <= 2600;
  let positional = 0;
  for (let i = 0; i < 64; i++) {
    const p = pos.board[i] ?? "";
    if (!p) continue;
    const c = pieceColor(p);
    const t = pieceType(p);
    if (!c || !t) continue;
    const r = Math.floor(i / 8);
    const col = i % 8;
    const idx = c === "white" ? r * 8 + col : (7 - r) * 8 + col;
    let pst = 0;
    if (t === "P") pst = PST_PAWN[idx]!;
    else if (t === "N") pst = PST_KNIGHT[idx]!;
    else if (t === "B") pst = PST_BISHOP[idx]!;
    else if (t === "R") pst = PST_ROOK[idx]!;
    else if (t === "Q") pst = PST_QUEEN[idx]!;
    else if (t === "K") pst = isEndgame ? PST_KING_END[idx]! : PST_KING_MID[idx]!;
    positional += c === "white" ? pst : -pst;
  }

  const bishopPairBonus =
    (whiteBishops >= 2 ? 30 : 0) - (blackBishops >= 2 ? 30 : 0);
  return whiteMaterial - blackMaterial + positional + bishopPairBonus;
}

function evaluateSideToMove(pos: ChessPosition, plyFromRoot: number): number {
  const wcp = evaluateWhiteCp(pos, plyFromRoot);
  return pos.turn === "white" ? wcp : -wcp;
}

function scoreMoveOrder(m: ChessMove): number {
  let score = 0;
  if (m.promotion) score += PIECE_VALUES[m.promotion] + 800;
  if (m.captured) {
    const ct = pieceType(m.captured) ?? "P";
    const pt = pieceType(m.piece) ?? "P";
    score += 10 * PIECE_VALUES[ct] - PIECE_VALUES[pt] + 500;
  }
  if (m.isCastle) score += 60;
  return score;
}

function quiescence(
  pos: ChessPosition,
  alpha: number,
  beta: number,
  qDepthLeft: number,
  plyFromRoot: number,
  deadlineMs: number
): number {
  const standPat = evaluateSideToMove(pos, plyFromRoot);
  if (standPat >= beta) return beta;
  if (standPat > alpha) alpha = standPat;
  if (qDepthLeft <= 0 || Date.now() >= deadlineMs) return standPat;

  const noisy = getLegalMoves(pos)
    .filter((m) => Boolean(m.captured || m.promotion))
    .sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));

  for (const mv of noisy) {
    const res = applyChessMove(pos, mv.from, mv.to, mv.promotion);
    if ("error" in res) continue;
    const score = -quiescence(
      res.position,
      -beta,
      -alpha,
      qDepthLeft - 1,
      plyFromRoot + 1,
      deadlineMs
    );
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

function negamax(
  pos: ChessPosition,
  depth: number,
  alpha: number,
  beta: number,
  plyFromRoot: number,
  useQuiescence: boolean,
  deadlineMs: number
): number {
  const ev = evaluateOutcome(pos);
  if (ev.outcome !== "playing") {
    return evaluateSideToMove(pos, plyFromRoot);
  }
  if (depth <= 0 || Date.now() >= deadlineMs) {
    return useQuiescence
      ? quiescence(pos, alpha, beta, 2, plyFromRoot, deadlineMs)
      : evaluateSideToMove(pos, plyFromRoot);
  }

  const moves = getLegalMoves(pos).sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));
  let best = -Infinity;
  for (const mv of moves) {
    const res = applyChessMove(pos, mv.from, mv.to, mv.promotion);
    if ("error" in res) continue;
    const score = -negamax(
      res.position,
      depth - 1,
      -beta,
      -alpha,
      plyFromRoot + 1,
      useQuiescence,
      deadlineMs
    );
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) break;
  }
  return best === -Infinity ? 0 : best;
}

export function chooseAiMove(
  pos: ChessPosition,
  difficulty: AiDifficultyKey,
  budgetOverrideMs?: number
): { from: string; to: string; promotion?: PromotionPiece } | null {
  const legal = getLegalMoves(pos);
  if (!legal.length) return null;
  if (legal.length === 1) {
    const only = legal[0]!;
    return { from: only.from, to: only.to, ...(only.promotion ? { promotion: only.promotion } : {}) };
  }

  if ((difficulty === "hard" || difficulty === "master") && pos.fullMoveNumber <= 6) {
    const turnChar = pos.turn === "white" ? "w" : "b";
    const key = `${boardPlacementFen(pos.board)} ${turnChar}`;
    const bookUcis = OPENING_BOOK[key];
    if (bookUcis && bookUcis.length > 0) {
      const cands = legal.filter((m) => bookUcis.includes(`${m.from}${m.to}`));
      if (cands.length > 0) {
        const picked = cands[Math.floor(Math.random() * cands.length)]!;
        return {
          from: picked.from,
          to: picked.to,
          ...(picked.promotion ? { promotion: picked.promotion } : {}),
        };
      }
    }
  }

  if (difficulty === "easy" && Math.random() < 0.45) {
    const rnd = legal[Math.floor(Math.random() * legal.length)]!;
    return { from: rnd.from, to: rnd.to, ...(rnd.promotion ? { promotion: rnd.promotion } : {}) };
  }

  const cfgMap: Record<
    AiDifficultyKey,
    { maxDepth: number; noiseCp: number; useQ: boolean; budgetMs: number }
  > = {
    easy: { maxDepth: 1, noiseCp: 260, useQ: false, budgetMs: 30 },
    medium: { maxDepth: 1, noiseCp: 95, useQ: false, budgetMs: 45 },
    hard: { maxDepth: 2, noiseCp: 0, useQ: true, budgetMs: 120 },
    master: { maxDepth: 3, noiseCp: 0, useQ: true, budgetMs: 220 },
  };
  const cfg = cfgMap[difficulty];
  const deadlineMs = Date.now() + (budgetOverrideMs ?? cfg.budgetMs);
  const ordered = [...legal].sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));
  let chosen = ordered[0]!;

  for (let d = 1; d <= cfg.maxDepth; d++) {
    if (d > 1 && Date.now() >= deadlineMs) break;
    let iterBest = ordered[0]!;
    let iterScore = -Infinity;
    let aborted = false;

    for (let i = 0; i < ordered.length; i++) {
      if (d > 1 && i > 0 && Date.now() >= deadlineMs) {
        aborted = true;
        break;
      }
      const mv = ordered[i]!;
      const res = applyChessMove(pos, mv.from, mv.to, mv.promotion);
      if ("error" in res) continue;
      const raw = -negamax(res.position, d - 1, -30000, 30000, 1, cfg.useQ, deadlineMs);
      const jitter = cfg.noiseCp > 0 ? (Math.random() * 2 - 1) * cfg.noiseCp : 0;
      const score = raw + jitter;
      if (score > iterScore) {
        iterScore = score;
        iterBest = mv;
      }
    }

    if (!aborted || iterScore >= 9500) {
      chosen = iterBest;
      const idx = ordered.indexOf(chosen);
      if (idx > 0) {
        ordered.splice(idx, 1);
        ordered.unshift(chosen);
      }
    }
    if (aborted) break;
  }

  return {
    from: chosen.from,
    to: chosen.to,
    ...(chosen.promotion ? { promotion: chosen.promotion } : {}),
  };
}

export function computeAiHint(pos: ChessPosition, budgetMs = 120): HintResult | null {
  const best = chooseAiMove(pos, "hard", budgetMs);
  if (!best) return null;
  const applied = applyChessMove(pos, best.from, best.to, best.promotion);
  if ("error" in applied) return null;
  return {
    from: best.from,
    to: best.to,
    san: applied.san,
    ...(best.promotion ? { promotion: best.promotion } : {}),
  };
}

export function analyzeMatchHistory(
  matchId: string,
  moves: readonly ChessMoveRecord[],
  budgetMs = 3000
): MatchAnalysisDto {
  const emptySummary = (): Record<MoveClassification, number> => ({
    BOOK: 0,
    BEST: 0,
    GOOD: 0,
    INACCURACY: 0,
    MISTAKE: 0,
    BLUNDER: 0,
  });

  const whiteSummary = emptySummary();
  const blackSummary = emptySummary();
  const analyzed: AnalyzedMoveDto[] = [];
  const whiteCpls: number[] = [];
  const blackCpls: number[] = [];

  let pos = createInitialPosition();
  const totalDeadline = Date.now() + budgetMs;

  for (let i = 0; i < moves.length; i++) {
    const rec = moves[i]!;
    const turn: "w" | "b" = pos.turn === "white" ? "w" : "b";
    const legal = getLegalMoves(pos).sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));
    const overBudget = Date.now() >= totalDeadline;

    let bestMoveSan = rec.san;
    let bestSideScore = -Infinity;
    const candidates = legal.slice(0, overBudget ? 6 : 14);
    for (const cand of candidates) {
      const applied = applyChessMove(pos, cand.from, cand.to, cand.promotion);
      if ("error" in applied) continue;
      const sc = overBudget
        ? -evaluateSideToMove(applied.position, 1)
        : -negamax(applied.position, 1, -30000, 30000, 1, false, Date.now() + 250);
      if (sc > bestSideScore) {
        bestSideScore = sc;
        bestMoveSan = applied.san;
      }
    }

    const actualApplied = applyChessMove(pos, rec.from, rec.to, rec.promotion);
    if ("error" in actualApplied) break;

    const deliveredMate = actualApplied.outcome === "checkmate";
    const evalAfterWhiteCp = Math.max(-9999, Math.min(9999, evaluateWhiteCp(actualApplied.position, 1)));
    const actualSideScore = deliveredMate
      ? 10000
      : overBudget
        ? -evaluateSideToMove(actualApplied.position, 1)
        : -negamax(actualApplied.position, 1, -30000, 30000, 1, false, Date.now() + 250);

    if (actualSideScore >= bestSideScore) {
      bestSideScore = actualSideScore;
      bestMoveSan = actualApplied.san;
    }

    const rawLoss =
      deliveredMate || actualApplied.san === bestMoveSan
        ? 0
        : Math.max(0, Math.round(bestSideScore - actualSideScore));
    const cpLoss = Math.min(900, rawLoss);
    const ply = i + 1;

    let classification: MoveClassification;
    if (deliveredMate) classification = "BEST";
    else if (ply <= 6 && cpLoss <= 25) classification = "BOOK";
    else if (actualApplied.san === bestMoveSan || cpLoss <= 18) classification = "BEST";
    else if (cpLoss <= 60) classification = "GOOD";
    else if (cpLoss <= 140) classification = "INACCURACY";
    else if (cpLoss <= 280) classification = "MISTAKE";
    else classification = "BLUNDER";

    if (turn === "w") {
      whiteSummary[classification] += 1;
      whiteCpls.push(cpLoss);
    } else {
      blackSummary[classification] += 1;
      blackCpls.push(cpLoss);
    }

    analyzed.push({
      ply,
      san: actualApplied.san,
      color: turn,
      evalAfterWhiteCp,
      cpLoss,
      classification,
      bestMoveSan,
    });

    pos = actualApplied.position;
  }

  const calcAccuracy = (losses: number[]): number => {
    if (!losses.length) return 100;
    const avgCpl = losses.reduce((s, x) => s + x, 0) / losses.length;
    const raw = 100 * Math.exp(-0.0042 * avgCpl);
    return Math.round(Math.max(5, Math.min(100, raw)) * 10) / 10;
  };

  return {
    matchId,
    whiteAccuracy: calcAccuracy(whiteCpls),
    blackAccuracy: calcAccuracy(blackCpls),
    whiteSummary,
    blackSummary,
    moves: analyzed,
  };
}
