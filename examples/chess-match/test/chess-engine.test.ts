import test from "node:test";
import assert from "node:assert/strict";
import {
  applyChessMove,
  computeCapturedAndMaterial,
  createInitialPosition,
  evaluateOutcome,
  fenToPosition,
  getLegalMoves,
  getLegalMovesFrom,
  hasFideMatingMaterial,
  historyToPgn,
  isInsufficientMaterial,
  parseUciMove,
  pieceSymbol,
  positionToFen,
  squareIndex,
  type ChessMoveRecord,
  type ChessPosition,
} from "../src/chess-engine.js";
import { analyzeMatchHistory, chooseAiMove, computeAiHint } from "../src/chess-ai.js";
import {
  AI_BOT_LIST,
  CHESS_OPENINGS,
  DEFAULT_ELO,
  KID_PUZZLES,
  LICHESS_ELO_TEST_BANK,
  calculateElo,
  detectChessOpening,
  estimateExternalRatings,
  gradeDecisionMoveByCpLoss,
  rankEloTestOpponents,
  updateGlicko2EloTest,
} from "../src/clan-data.js";

function emptyPosition(turn: "white" | "black" = "white"): ChessPosition {
  return {
    board: new Array<string>(64).fill(""),
    turn,
    castling: { wK: false, wQ: false, bK: false, bQ: false },
    enPassant: null,
    halfMoveClock: 0,
    fullMoveNumber: 1,
  };
}

function setPiece(pos: ChessPosition, sq: string, piece: string): void {
  const idx = squareIndex(sq);
  assert.ok(idx >= 0, `Bad square ${sq}`);
  pos.board[idx] = piece;
}

test("initial position has 20 legal moves for White and Unicode glyphs", () => {
  const pos = createInitialPosition();
  const legal = getLegalMoves(pos);
  assert.equal(legal.length, 20);
  assert.equal(pieceSymbol("wK"), "♔");
  assert.equal(pieceSymbol("wP"), "♙");
  assert.equal(pieceSymbol("bQ"), "♛");
  assert.equal(pieceSymbol("bP"), "♟");
  assert.equal(pieceSymbol(""), "");
});

test("rejects illegal pawn jumps, backwards moves, and self-captures", () => {
  const pos = createInitialPosition();
  assert.ok("error" in applyChessMove(pos, "e2", "e5"));
  assert.ok("error" in applyChessMove(pos, "e2", "d1"));
  assert.ok("error" in applyChessMove(pos, "e2", "e1"));
  assert.ok("error" in applyChessMove(pos, "a1", "a3"));
  assert.ok("error" in applyChessMove(pos, "e7", "e5")); // Black piece on White's turn
});

test("en passant capture works immediately and expires after intervening move", () => {
  let pos = createInitialPosition();
  for (const [from, to] of [
    ["e2", "e4"],
    ["a7", "a6"],
    ["e4", "e5"],
    ["d7", "d5"],
  ] as const) {
    const res = applyChessMove(pos, from, to);
    assert.ok(!("error" in res), `${from}->${to} failed`);
    pos = res.position;
  }

  assert.equal(pos.enPassant, "d6");
  const epLegal = getLegalMovesFrom(pos, "e5").map((m) => m.to);
  assert.ok(epLegal.includes("d6"), "White pawn on e5 should have en passant onto d6");

  // Taking en passant removes black pawn from d5
  const afterEp = applyChessMove(pos, "e5", "d6");
  assert.ok(!("error" in afterEp));
  assert.equal(afterEp.san, "exd6");
  assert.equal(afterEp.position.board[squareIndex("d6")], "wP");
  assert.equal(afterEp.position.board[squareIndex("d5")], "");

  // Skipping en passant clears ep target on subsequent move
  const skipped = applyChessMove(pos, "h2", "h3");
  assert.ok(!("error" in skipped));
  assert.equal(skipped.position.enPassant, null);
});

test("pawn promotion supports Q, R, B, and N", () => {
  for (const promo of ["Q", "R", "B", "N"] as const) {
    const pos = emptyPosition("white");
    setPiece(pos, "e1", "wK");
    setPiece(pos, "a8", "bK");
    setPiece(pos, "e7", "wP");

    const res = applyChessMove(pos, "e7", "e8", promo);
    assert.ok(!("error" in res), `Promotion to ${promo} failed`);
    assert.equal(res.position.board[squareIndex("e8")], `w${promo}`);
    assert.ok(res.san.startsWith(`e8=${promo}`), `Unexpected SAN ${res.san}`);
  }
});

test("castling kingside and queenside validate blockers, check, transit squares, and rights", () => {
  const pos = emptyPosition("white");
  pos.castling = { wK: true, wQ: true, bK: false, bQ: false };
  setPiece(pos, "e1", "wK");
  setPiece(pos, "h1", "wR");
  setPiece(pos, "a1", "wR");
  setPiece(pos, "e8", "bK");

  // Both O-O and O-O-O are legal when clear and safe
  const kingTargets = getLegalMovesFrom(pos, "e1").map((m) => m.to);
  assert.ok(kingTargets.includes("g1"));
  assert.ok(kingTargets.includes("c1"));

  // Enemy rook attacking transit square f1 blocks O-O but still allows O-O-O
  setPiece(pos, "f7", "bR");
  const blockedKingTargets = getLegalMovesFrom(pos, "e1").map((m) => m.to);
  assert.equal(blockedKingTargets.includes("g1"), false);
  assert.equal(blockedKingTargets.includes("c1"), true);

  // Execute O-O-O and verify king + rook placement and cleared white castling rights
  const castled = applyChessMove(pos, "e1", "c1");
  assert.ok(!("error" in castled));
  assert.equal(castled.san, "O-O-O");
  assert.equal(castled.position.board[squareIndex("c1")], "wK");
  assert.equal(castled.position.board[squareIndex("d1")], "wR");
  assert.equal(castled.position.board[squareIndex("a1")], "");
  assert.equal(castled.position.castling.wK, false);
  assert.equal(castled.position.castling.wQ, false);
});

test("pinned piece cannot expose king and check must be evaded", () => {
  const pos = emptyPosition("white");
  setPiece(pos, "e1", "wK");
  setPiece(pos, "e2", "wR");
  setPiece(pos, "e8", "bR");
  setPiece(pos, "a8", "bK");

  // Rook on e2 is pinned vertically to e-file; it may move along e-file, not horizontally
  const rookTargets = getLegalMovesFrom(pos, "e2").map((m) => m.to).sort();
  assert.deepEqual(rookTargets, ["e3", "e4", "e5", "e6", "e7", "e8"]);
});

test("Scholar's Mate triggers checkmate outcome and SAN '#'", () => {
  let pos = createInitialPosition();
  const sequence: Array<[string, string, string]> = [
    ["e2", "e4", "e4"],
    ["e7", "e5", "e5"],
    ["d1", "h5", "Qh5"],
    ["b8", "c6", "Nc6"],
    ["f1", "c4", "Bc4"],
    ["g8", "f6", "Nf6"],
    ["h5", "f7", "Qxf7#"],
  ];

  let lastResult!: ReturnType<typeof applyChessMove>;
  for (const [from, to, expectedSan] of sequence) {
    lastResult = applyChessMove(pos, from, to);
    assert.ok(!("error" in lastResult), `${from}->${to} error: ${"error" in lastResult ? lastResult.error : ""}`);
    assert.equal(lastResult.san, expectedSan);
    pos = lastResult.position;
  }

  assert.ok(!("error" in lastResult));
  assert.equal(lastResult.outcome, "checkmate");
  assert.equal(lastResult.winner, "white");
  assert.equal(lastResult.inCheck, "black");
  assert.equal(getLegalMoves(pos).length, 0);
});

test("stalemate, insufficient material, and 50-move rule draws are detected", () => {
  // Stalemate: Black king on a8, White king on b6, White queen on c7 -> Black to move has no legal moves and is not in check
  const stalematePos = emptyPosition("black");
  setPiece(stalematePos, "a8", "bK");
  setPiece(stalematePos, "b6", "wK");
  setPiece(stalematePos, "c7", "wQ");
  assert.deepEqual(evaluateOutcome(stalematePos), {
    outcome: "stalemate",
    winner: null,
    inCheck: null,
  });

  // Insufficient material: K vs K and K+B vs K+B on same color square
  const kk = emptyPosition("white");
  setPiece(kk, "e1", "wK");
  setPiece(kk, "e8", "bK");
  assert.equal(isInsufficientMaterial(kk.board), true);
  assert.equal(evaluateOutcome(kk).outcome, "draw_insufficient");

  const kbkbSame = emptyPosition("white");
  setPiece(kbkbSame, "e1", "wK");
  setPiece(kbkbSame, "c1", "wB"); // dark square (row 7 + col 2 = 9 odd)
  setPiece(kbkbSame, "e8", "bK");
  setPiece(kbkbSame, "f8", "bB"); // dark square (row 0 + col 5 = 5 odd)
  assert.equal(isInsufficientMaterial(kbkbSame.board), true);

  const kbkbDiff = emptyPosition("white");
  setPiece(kbkbDiff, "e1", "wK");
  setPiece(kbkbDiff, "c1", "wB"); // dark square
  setPiece(kbkbDiff, "e8", "bK");
  setPiece(kbkbDiff, "c8", "bB"); // light square (row 0 + col 2 = 2 even)
  assert.equal(isInsufficientMaterial(kbkbDiff.board), false);

  // 50-move draw
  const fifty = emptyPosition("white");
  setPiece(fifty, "e1", "wK");
  setPiece(fifty, "a1", "wR");
  setPiece(fifty, "e8", "bK");
  fifty.halfMoveClock = 100;
  assert.equal(evaluateOutcome(fifty).outcome, "draw_50move");
});

test("SAN disambiguates knights and tracks captured material balance", () => {
  const pos = emptyPosition("white");
  setPiece(pos, "e1", "wK");
  setPiece(pos, "e8", "bK");
  setPiece(pos, "b1", "wN");
  setPiece(pos, "f3", "wN");
  setPiece(pos, "d2", "bP");

  const res = applyChessMove(pos, "b1", "d2");
  assert.ok(!("error" in res));
  assert.equal(res.san, "Nbxd2");

  const summary = computeCapturedAndMaterial(res.position.board, [
    {
      seq: 2,
      color: "white",
      from: "b1",
      to: "d2",
      piece: "wN",
      captured: "bP",
      san: "Nbxd2",
    },
  ]);
  assert.deepEqual(summary.capturedByWhite, ["bP"]);
  assert.deepEqual(summary.capturedByBlack, []);
  assert.equal(summary.materialDiff, 6);
});

test("King-onto-own-Rook castling gesture normalizes cleanly for O-O and O-O-O", () => {
  const pos = emptyPosition("white");
  pos.castling = { wK: true, wQ: true, bK: false, bQ: false };
  setPiece(pos, "e1", "wK");
  setPiece(pos, "h1", "wR");
  setPiece(pos, "a1", "wR");
  setPiece(pos, "e8", "bK");

  const oo = applyChessMove(pos, "e1", "h1");
  assert.ok(!("error" in oo));
  assert.equal(oo.san, "O-O");
  assert.equal(oo.position.board[squareIndex("g1")], "wK");
  assert.equal(oo.position.board[squareIndex("f1")], "wR");

  const ooo = applyChessMove(pos, "e1", "a1");
  assert.ok(!("error" in ooo));
  assert.equal(ooo.san, "O-O-O");
  assert.equal(ooo.position.board[squareIndex("c1")], "wK");
  assert.equal(ooo.position.board[squareIndex("d1")], "wR");
});

test("FEN round-trip, threefold repetition, PGN export, and FIDE Article 6.9 mating material", () => {
  const init = createInitialPosition();
  const fen = positionToFen(init);
  assert.equal(fen, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
  assert.equal(positionToFen(fenToPosition(fen)), fen);

  let pos = createInitialPosition();
  const hist: ChessMoveRecord[] = [];
  let seq = 1;
  let lastOutcome = "playing";
  for (const [f, t] of [
    ["g1", "f3"], ["g8", "f6"], ["f3", "g1"], ["f6", "g8"],
    ["g1", "f3"], ["g8", "f6"], ["f3", "g1"], ["f6", "g8"],
  ] as const) {
    const r = applyChessMove(pos, f, t);
    assert.ok(!("error" in r));
    pos = r.position;
    lastOutcome = r.outcome;
    hist.push({ seq: ++seq, color: r.move.piece[0] === "w" ? "white" : "black", from: f, to: t, piece: r.move.piece, san: r.san });
  }
  assert.equal(lastOutcome, "draw_repetition");
  const pgn = historyToPgn(hist, { white: "Alice", black: "Bob", result: "1/2-1/2" });
  assert.ok(pgn.includes("1. Nf3 Nf6"));

  const sameB = emptyPosition("white");
  setPiece(sameB, "e1", "wK");
  setPiece(sameB, "c1", "wB");
  setPiece(sameB, "e8", "bK");
  setPiece(sameB, "f8", "bB");
  assert.equal(hasFideMatingMaterial(sameB.board, "white"), false);

  const oppB = emptyPosition("white");
  setPiece(oppB, "e1", "wK");
  setPiece(oppB, "c1", "wB");
  setPiece(oppB, "e8", "bK");
  setPiece(oppB, "c8", "bB");
  assert.equal(hasFideMatingMaterial(oppB.board, "white"), true);

  const kn = emptyPosition("white");
  setPiece(kn, "e1", "wK");
  setPiece(kn, "g1", "wN");
  setPiece(kn, "e8", "bK");
  assert.equal(hasFideMatingMaterial(kn.board, "white"), false);
});

test("Clan Chess data: 55+ ECO openings, all 40 KID_PUZZLES solutions legal, ELO K-factor, Glicko-2, AI & Analysis", () => {
  assert.ok(CHESS_OPENINGS.length >= 55);
  const italian = detectChessOpening(["e4", "e5", "Nf3", "Nc6", "Bc4"]);
  assert.equal(italian?.eco, "C50");
  assert.equal(italian?.enName, "Italian Game");

  assert.equal(KID_PUZZLES.length, 40);
  for (const puz of KID_PUZZLES) {
    let p = fenToPosition(puz.fen);
    for (const uci of puz.solutionUci) {
      const mv = parseUciMove(uci);
      assert.ok(mv, `Bad UCI '${uci}' in puzzle ${puz.id}`);
      const res = applyChessMove(p, mv.from, mv.to, mv.promotion);
      assert.ok(!("error" in res), `Illegal move '${uci}' in puzzle ${puz.id}: ${"error" in res ? res.error : ""}`);
      p = res.position;
    }
  }

  assert.equal(DEFAULT_ELO, 800);
  const prov = calculateElo(800, 800, 0, 0, "1-0");
  assert.equal(prov.whiteDelta, 16);
  const est = calculateElo(800, 800, 35, 35, "1-0");
  assert.equal(est.whiteDelta, 12);

  assert.ok(LICHESS_ELO_TEST_BANK.length >= 100);
  const gUp = updateGlicko2EloTest({ puzzleRating: 780, puzzleRd: 460, itemRating: 1200, itemRd: 75, score: 1.0 });
  assert.ok(gUp.newPuzzleRating > 780);
  assert.ok(gUp.newPuzzleRd < 460);
  assert.equal(gradeDecisionMoveByCpLoss(20).grade, "EXCELLENT");
  assert.equal(gradeDecisionMoveByCpLoss(90).grade, "GOOD");
  assert.equal(gradeDecisionMoveByCpLoss(180).grade, "INACCURACY");
  assert.equal(gradeDecisionMoveByCpLoss(400).grade, "BLUNDER");
  const ext = estimateExternalRatings(1200, 1850);
  assert.equal(ext.chessComRapid, 1200);
  assert.ok(ext.fideEstimate !== null && ext.fideEstimate > 1000);

  const ranked = rankEloTestOpponents([
    { userId: "a", username: "a", displayName: "A", clanId: "c", bestTestElo: 1400, pvpElo: 800, eloDiff: 400, matchQuality: "challenge", isOnlineInApp: true, inSameVoiceRoom: false, activeMatchId: null },
    { userId: "b", username: "b", displayName: "B", clanId: "c", bestTestElo: 1050, pvpElo: 800, eloDiff: 50, matchQuality: "perfect", isOnlineInApp: true, inSameVoiceRoom: true, activeMatchId: null },
  ]);
  assert.equal(ranked[0]?.userId, "b");

  assert.equal(AI_BOT_LIST.length, 4);
  const start = createInitialPosition();
  for (const bot of AI_BOT_LIST) {
    const mv = chooseAiMove(start, bot.difficulty, 80);
    assert.ok(mv, `AI ${bot.difficulty} returned no move`);
  }
  const hint = computeAiHint(start, 80);
  assert.ok(hint?.san);

  let smPos = createInitialPosition();
  const smHist: ChessMoveRecord[] = [];
  let s = 1;
  for (const [f, t] of [["e2", "e4"], ["e7", "e5"], ["d1", "h5"], ["b8", "c6"], ["f1", "c4"], ["g8", "f6"], ["h5", "f7"]] as const) {
    const res = applyChessMove(smPos, f, t);
    assert.ok(!("error" in res));
    smPos = res.position;
    smHist.push({ seq: ++s, color: res.move.piece[0] === "w" ? "white" : "black", from: f, to: t, piece: res.move.piece, san: res.san });
  }
  const analysis = analyzeMatchHistory("m1", smHist);
  assert.equal(analysis.moves.length, 7);
  assert.equal(analysis.moves[6]?.classification, "BEST");
  assert.ok(analysis.whiteAccuracy > analysis.blackAccuracy);
});
