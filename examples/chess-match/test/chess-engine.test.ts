import test from "node:test";
import assert from "node:assert/strict";
import {
  applyChessMove,
  computeCapturedAndMaterial,
  createInitialPosition,
  evaluateOutcome,
  getLegalMoves,
  getLegalMovesFrom,
  isInsufficientMaterial,
  pieceSymbol,
  squareIndex,
  type ChessPosition,
} from "../src/chess-engine.js";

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
