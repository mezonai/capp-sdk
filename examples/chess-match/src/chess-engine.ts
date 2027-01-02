export type ChessColor = "white" | "black";
export type ChessSeat = ChessColor | "spectator";
export type PieceType = "P" | "N" | "B" | "R" | "Q" | "K";
export type PromotionPiece = "Q" | "R" | "B" | "N";

export interface CastlingRights {
  wK: boolean;
  wQ: boolean;
  bK: boolean;
  bQ: boolean;
}

export type GameOutcome =
  | "playing"
  | "checkmate"
  | "stalemate"
  | "draw_insufficient"
  | "draw_50move"
  | "draw_repetition"
  | "resigned"
  | "aborted";

export interface ChessPosition {
  board: string[];
  turn: ChessColor;
  castling: CastlingRights;
  enPassant: string | null;
  halfMoveClock: number;
  fullMoveNumber: number;
  positionCounts?: Record<string, number>;
}

export interface ChessMove {
  from: string;
  to: string;
  fromIdx: number;
  toIdx: number;
  piece: string;
  captured?: string;
  promotion?: PromotionPiece;
  isEnPassant?: boolean;
  isCastle?: "kingside" | "queenside";
}

export interface ChessMoveRecord {
  seq: number;
  color: ChessColor;
  from: string;
  to: string;
  piece: string;
  captured?: string;
  promotion?: PromotionPiece;
  san: string;
}

export interface AppliedMoveResult {
  position: ChessPosition;
  move: ChessMove;
  san: string;
  notation: string;
  inCheck: ChessColor | null;
  outcome: GameOutcome;
  winner: ChessColor | null;
}

export interface CapturedSummary {
  capturedByWhite: string[];
  capturedByBlack: string[];
  materialDiff: number;
}

export interface ChessPlayerInfo {
  userId: string;
  displayName: string;
}

export interface ChessPlayersMap {
  white: ChessPlayerInfo | null;
  black: ChessPlayerInfo | null;
}

export interface ChessGameState {
  seq: number;
  turn: ChessColor;
  yourColor: ChessSeat;
  lastMove: string | null;
  lastMoveSan?: string | null;
  status: string;
  board: string[];
  castling?: CastlingRights;
  enPassant?: string | null;
  halfMoveClock?: number;
  fullMoveNumber?: number;
  outcome?: GameOutcome;
  winner?: ChessColor | null;
  inCheck?: ChessColor | null;
  history?: ChessMoveRecord[];
  players?: ChessPlayersMap;
  voiceRoomKey?: string;
}

export const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
export const RANKS = [8, 7, 6, 5, 4, 3, 2, 1] as const;
export const PROMOTION_PIECES: readonly PromotionPiece[] = ["Q", "R", "B", "N"];

const PIECE_VALUES: Record<PieceType, number> = {
  P: 1,
  N: 3,
  B: 3,
  R: 5,
  Q: 9,
  K: 0,
};

const PIECE_SORT_ORDER: Record<PieceType, number> = {
  Q: 0,
  R: 1,
  B: 2,
  N: 3,
  P: 4,
  K: 5,
};

const PIECE_SYMBOLS: Record<string, string> = {
  wK: "\u2654",
  wQ: "\u2655",
  wR: "\u2656",
  wB: "\u2657",
  wN: "\u2658",
  wP: "\u2659",
  bK: "\u265A",
  bQ: "\u265B",
  bR: "\u265C",
  bB: "\u265D",
  bN: "\u265E",
  bP: "\u265F",
};

const INITIAL_COUNTS: Record<string, number> = {
  wQ: 1,
  wR: 2,
  wB: 2,
  wN: 2,
  wP: 8,
  bQ: 1,
  bR: 2,
  bB: 2,
  bN: 2,
  bP: 8,
};

const KNIGHT_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-2, -1],
  [-2, 1],
  [-1, -2],
  [-1, 2],
  [1, -2],
  [1, 2],
  [2, -1],
  [2, 1],
];

const BISHOP_DIRS: ReadonlyArray<readonly [number, number]> = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
];

const ROOK_DIRS: ReadonlyArray<readonly [number, number]> = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

const KING_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  ...BISHOP_DIRS,
  ...ROOK_DIRS,
];

export function createInitialBoard(): string[] {
  const b = new Array<string>(64).fill("");
  const backWhite = ["wR", "wN", "wB", "wQ", "wK", "wB", "wN", "wR"];
  const backBlack = ["bR", "bN", "bB", "bQ", "bK", "bB", "bN", "bR"];
  for (let c = 0; c < 8; c++) {
    b[c] = backBlack[c]!;
    b[8 + c] = "bP";
    b[48 + c] = "wP";
    b[56 + c] = backWhite[c]!;
  }
  return b;
}

export function createInitialPosition(): ChessPosition {
  const pos: ChessPosition = {
    board: createInitialBoard(),
    turn: "white",
    castling: { wK: true, wQ: true, bK: true, bQ: true },
    enPassant: null,
    halfMoveClock: 0,
    fullMoveNumber: 1,
  };
  pos.positionCounts = { [positionHashKey(pos)]: 1 };
  return pos;
}

export function clonePosition(pos: ChessPosition): ChessPosition {
  return {
    board: [...pos.board],
    turn: pos.turn,
    castling: { ...pos.castling },
    enPassant: pos.enPassant,
    halfMoveClock: pos.halfMoveClock,
    fullMoveNumber: pos.fullMoveNumber,
    ...(pos.positionCounts ? { positionCounts: { ...pos.positionCounts } } : {}),
  };
}

export function boardPlacementFen(board: readonly string[]): string {
  const ranks: string[] = [];
  for (let r = 0; r < 8; r++) {
    let empty = 0;
    let row = "";
    for (let c = 0; c < 8; c++) {
      const p = board[r * 8 + c] ?? "";
      if (!p) {
        empty += 1;
      } else {
        if (empty > 0) {
          row += String(empty);
          empty = 0;
        }
        const letter = p[1]!;
        row += p[0] === "w" ? letter.toUpperCase() : letter.toLowerCase();
      }
    }
    if (empty > 0) row += String(empty);
    ranks.push(row);
  }
  return ranks.join("/");
}

export function positionToFen(pos: ChessPosition): string {
  const placement = boardPlacementFen(pos.board);
  const turnChar = pos.turn === "white" ? "w" : "b";
  let castlingStr = "";
  if (pos.castling.wK) castlingStr += "K";
  if (pos.castling.wQ) castlingStr += "Q";
  if (pos.castling.bK) castlingStr += "k";
  if (pos.castling.bQ) castlingStr += "q";
  if (!castlingStr) castlingStr = "-";
  const ep = pos.enPassant ?? "-";
  return `${placement} ${turnChar} ${castlingStr} ${ep} ${pos.halfMoveClock} ${pos.fullMoveNumber}`;
}

export function positionHashKey(pos: ChessPosition): string {
  const placement = boardPlacementFen(pos.board);
  const turnChar = pos.turn === "white" ? "w" : "b";
  let castlingStr = "";
  if (pos.castling.wK) castlingStr += "K";
  if (pos.castling.wQ) castlingStr += "Q";
  if (pos.castling.bK) castlingStr += "k";
  if (pos.castling.bQ) castlingStr += "q";
  if (!castlingStr) castlingStr = "-";
  const ep = pos.enPassant ?? "-";
  return `${placement} ${turnChar} ${castlingStr} ${ep}`;
}

export function fenToPosition(fen: string): ChessPosition {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) {
    throw new Error(`Invalid FEN string: ${fen}`);
  }
  const board = new Array<string>(64).fill("");
  const ranks = parts[0]!.split("/");
  if (ranks.length !== 8) {
    throw new Error(`Invalid FEN placement: ${parts[0]}`);
  }
  for (let r = 0; r < 8; r++) {
    let col = 0;
    for (const ch of ranks[r]!) {
      if (ch >= "1" && ch <= "8") {
        col += Number(ch);
      } else {
        const isWhite = ch === ch.toUpperCase();
        const pt = ch.toUpperCase();
        if (!"PNBRQK".includes(pt) || col >= 8) {
          throw new Error(`Invalid FEN char '${ch}' in ${fen}`);
        }
        board[r * 8 + col] = `${isWhite ? "w" : "b"}${pt}`;
        col += 1;
      }
    }
    if (col !== 8) {
      throw new Error(`Invalid FEN rank width in ${ranks[r]}`);
    }
  }
  const turn: ChessColor = parts[1] === "b" ? "black" : "white";
  const cStr = parts[2] ?? "-";
  const castling: CastlingRights = {
    wK: cStr.includes("K"),
    wQ: cStr.includes("Q"),
    bK: cStr.includes("k"),
    bQ: cStr.includes("q"),
  };
  const epRaw = parts[3] ?? "-";
  const enPassant = epRaw !== "-" && squareIndex(epRaw) >= 0 ? epRaw : null;
  const halfMoveClock = Number.parseInt(parts[4] ?? "0", 10) || 0;
  const fullMoveNumber = Math.max(1, Number.parseInt(parts[5] ?? "1", 10) || 1);
  const pos: ChessPosition = { board, turn, castling, enPassant, halfMoveClock, fullMoveNumber };
  pos.positionCounts = { [positionHashKey(pos)]: 1 };
  return pos;
}

export function parseUciMove(
  uci: string
): { from: string; to: string; promotion?: PromotionPiece } | null {
  const clean = uci.trim().toLowerCase();
  if (clean.length < 4 || clean.length > 5) return null;
  const from = clean.slice(0, 2);
  const to = clean.slice(2, 4);
  if (squareIndex(from) < 0 || squareIndex(to) < 0) return null;
  if (clean.length === 5) {
    const p = clean[4]!.toUpperCase();
    if (p === "Q" || p === "R" || p === "B" || p === "N") {
      return { from, to, promotion: p };
    }
    return null;
  }
  return { from, to };
}

export function resolveKingRookCastlingTarget(
  pos: ChessPosition,
  from: string,
  to: string
): string {
  const fromIdx = squareIndex(from);
  const toIdx = squareIndex(to);
  if (fromIdx < 0 || toIdx < 0) return to;
  const piece = pos.board[fromIdx] ?? "";
  const target = pos.board[toIdx] ?? "";
  if (piece === "wK" && from === "e1" && target === "wR") {
    if (to === "h1") return "g1";
    if (to === "a1") return "c1";
  } else if (piece === "bK" && from === "e8" && target === "bR") {
    if (to === "h8") return "g8";
    if (to === "a8") return "c8";
  }
  return to;
}

export function isValidPremoveGeometry(
  pos: ChessPosition,
  from: string,
  to: string,
  myColor: ChessColor
): boolean {
  const fi = squareIndex(from);
  const ti = squareIndex(to);
  if (fi < 0 || ti < 0 || fi === ti) return false;
  const piece = pos.board[fi] ?? "";
  if (pieceColor(piece) !== myColor) return false;
  const pt = pieceType(piece);
  if (!pt) return false;
  const fr = Math.floor(fi / 8);
  const fc = fi % 8;
  const tr = Math.floor(ti / 8);
  const tc = ti % 8;
  const dr = tr - fr;
  const dc = tc - fc;
  const adr = Math.abs(dr);
  const adc = Math.abs(dc);
  if (pt === "P") {
    const dir = myColor === "white" ? -1 : 1;
    const startRow = myColor === "white" ? 6 : 1;
    if (dc === 0 && dr === dir) return true;
    if (dc === 0 && fr === startRow && dr === 2 * dir) return true;
    if (adc === 1 && dr === dir) return true;
    return false;
  }
  if (pt === "N") return (adr === 2 && adc === 1) || (adr === 1 && adc === 2);
  if (pt === "B") return adr === adc && adr > 0;
  if (pt === "R") return (adr === 0) !== (adc === 0);
  if (pt === "Q") return (adr === adc || adr === 0 || adc === 0) && (adr > 0 || adc > 0);
  if (pt === "K") {
    if (adr <= 1 && adc <= 1) return true;
    const homeRow = myColor === "white" ? 7 : 0;
    if (fr === homeRow && fc === 4 && tr === homeRow) {
      if (tc === 6 || tc === 7) return myColor === "white" ? pos.castling.wK : pos.castling.bK;
      if (tc === 2 || tc === 0) return myColor === "white" ? pos.castling.wQ : pos.castling.bQ;
    }
    return false;
  }
  return false;
}

export function squareName(idx: number): string {
  if (idx < 0 || idx >= 64) return "";
  const rank = 8 - Math.floor(idx / 8);
  const file = FILES[idx % 8] ?? "a";
  return `${file}${rank}`;
}

export function squareIndex(name: string): number {
  if (typeof name !== "string" || name.length !== 2) return -1;
  const file = FILES.indexOf(name[0] as (typeof FILES)[number]);
  const rank = Number(name[1]);
  if (file < 0 || !Number.isInteger(rank) || rank < 1 || rank > 8) return -1;
  return (8 - rank) * 8 + file;
}

export function pieceColor(piece: string): ChessColor | null {
  if (!piece || piece.length < 2) return null;
  if (piece[0] === "w") return "white";
  if (piece[0] === "b") return "black";
  return null;
}

export function pieceType(piece: string): PieceType | null {
  if (!piece || piece.length < 2) return null;
  const t = piece[1];
  if (t === "P" || t === "N" || t === "B" || t === "R" || t === "Q" || t === "K") {
    return t;
  }
  return null;
}

export function oppositeColor(color: ChessColor): ChessColor {
  return color === "white" ? "black" : "white";
}

export function pieceSymbol(piece: string): string {
  return PIECE_SYMBOLS[piece] ?? "";
}

export function findKingIndex(board: readonly string[], color: ChessColor): number {
  const target = color === "white" ? "wK" : "bK";
  for (let i = 0; i < 64; i++) {
    if (board[i] === target) return i;
  }
  return -1;
}

function inBounds(row: number, col: number): boolean {
  return row >= 0 && row < 8 && col >= 0 && col < 8;
}

export function isSquareAttacked(
  board: readonly string[],
  targetIdx: number,
  byColor: ChessColor
): boolean {
  if (targetIdx < 0 || targetIdx >= 64) return false;
  const targetRow = Math.floor(targetIdx / 8);
  const targetCol = targetIdx % 8;
  const prefix = byColor === "white" ? "w" : "b";

  // White pawns move upward (row - 1) and attack targetRow from targetRow + 1.
  const pawnSourceRow = byColor === "white" ? targetRow + 1 : targetRow - 1;
  const enemyPawn = `${prefix}P`;
  for (const dc of [-1, 1]) {
    const pc = targetCol + dc;
    if (inBounds(pawnSourceRow, pc) && board[pawnSourceRow * 8 + pc] === enemyPawn) {
      return true;
    }
  }

  const enemyKnight = `${prefix}N`;
  for (const [dr, dc] of KNIGHT_OFFSETS) {
    const nr = targetRow + dr;
    const nc = targetCol + dc;
    if (inBounds(nr, nc) && board[nr * 8 + nc] === enemyKnight) {
      return true;
    }
  }

  const enemyBishop = `${prefix}B`;
  const enemyQueen = `${prefix}Q`;
  for (const [dr, dc] of BISHOP_DIRS) {
    let r = targetRow + dr;
    let c = targetCol + dc;
    while (inBounds(r, c)) {
      const p = board[r * 8 + c] ?? "";
      if (p) {
        if (p === enemyBishop || p === enemyQueen) return true;
        break;
      }
      r += dr;
      c += dc;
    }
  }

  const enemyRook = `${prefix}R`;
  for (const [dr, dc] of ROOK_DIRS) {
    let r = targetRow + dr;
    let c = targetCol + dc;
    while (inBounds(r, c)) {
      const p = board[r * 8 + c] ?? "";
      if (p) {
        if (p === enemyRook || p === enemyQueen) return true;
        break;
      }
      r += dr;
      c += dc;
    }
  }

  const enemyKing = `${prefix}K`;
  for (const [dr, dc] of KING_OFFSETS) {
    const kr = targetRow + dr;
    const kc = targetCol + dc;
    if (inBounds(kr, kc) && board[kr * 8 + kc] === enemyKing) {
      return true;
    }
  }

  return false;
}

export function isInCheck(board: readonly string[], color: ChessColor): boolean {
  const kingIdx = findKingIndex(board, color);
  if (kingIdx < 0) return false;
  return isSquareAttacked(board, kingIdx, oppositeColor(color));
}

function applyMoveToBoard(board: readonly string[], move: ChessMove): string[] {
  const next = [...board];
  const color = pieceColor(move.piece);
  next[move.fromIdx] = "";
  if (move.isEnPassant) {
    const fromRow = Math.floor(move.fromIdx / 8);
    const toCol = move.toIdx % 8;
    next[fromRow * 8 + toCol] = "";
  }
  if (move.isCastle) {
    const homeRow = color === "white" ? 7 : 0;
    if (move.isCastle === "kingside") {
      next[homeRow * 8 + 5] = next[homeRow * 8 + 7] ?? "";
      next[homeRow * 8 + 7] = "";
    } else {
      next[homeRow * 8 + 3] = next[homeRow * 8] ?? "";
      next[homeRow * 8] = "";
    }
  }
  next[move.toIdx] = move.promotion
    ? `${color === "white" ? "w" : "b"}${move.promotion}`
    : move.piece;
  return next;
}

function generatePseudoMovesForSquare(pos: ChessPosition, fromIdx: number): ChessMove[] {
  const piece = pos.board[fromIdx] ?? "";
  const color = pieceColor(piece);
  const type = pieceType(piece);
  if (!color || !type || color !== pos.turn) return [];

  const enemy = oppositeColor(color);
  const from = squareName(fromIdx);
  const row = Math.floor(fromIdx / 8);
  const col = fromIdx % 8;
  const moves: ChessMove[] = [];

  if (type === "P") {
    const dir = color === "white" ? -1 : 1;
    const startRow = color === "white" ? 6 : 1;
    const promoRow = color === "white" ? 0 : 7;
    const oneRow = row + dir;

    if (inBounds(oneRow, col)) {
      const oneIdx = oneRow * 8 + col;
      if (!pos.board[oneIdx]) {
        const to = squareName(oneIdx);
        if (oneRow === promoRow) {
          for (const promotion of PROMOTION_PIECES) {
            moves.push({ from, to, fromIdx, toIdx: oneIdx, piece, promotion });
          }
        } else {
          moves.push({ from, to, fromIdx, toIdx: oneIdx, piece });
          if (row === startRow) {
            const twoRow = row + 2 * dir;
            const twoIdx = twoRow * 8 + col;
            if (inBounds(twoRow, col) && !pos.board[twoIdx]) {
              moves.push({ from, to: squareName(twoIdx), fromIdx, toIdx: twoIdx, piece });
            }
          }
        }
      }
    }

    for (const dc of [-1, 1]) {
      const capRow = row + dir;
      const capCol = col + dc;
      if (!inBounds(capRow, capCol)) continue;
      const capIdx = capRow * 8 + capCol;
      const capSq = squareName(capIdx);
      const target = pos.board[capIdx] ?? "";
      if (target && pieceColor(target) === enemy) {
        if (capRow === promoRow) {
          for (const promotion of PROMOTION_PIECES) {
            moves.push({
              from,
              to: capSq,
              fromIdx,
              toIdx: capIdx,
              piece,
              captured: target,
              promotion,
            });
          }
        } else {
          moves.push({ from, to: capSq, fromIdx, toIdx: capIdx, piece, captured: target });
        }
      } else if (pos.enPassant && pos.enPassant === capSq && !target) {
        const epPawnIdx = row * 8 + capCol;
        const epPawn = pos.board[epPawnIdx] ?? "";
        if (epPawn === `${enemy === "white" ? "w" : "b"}P`) {
          moves.push({
            from,
            to: capSq,
            fromIdx,
            toIdx: capIdx,
            piece,
            captured: epPawn,
            isEnPassant: true,
          });
        }
      }
    }
    return moves;
  }

  if (type === "N" || type === "K") {
    const offsets = type === "N" ? KNIGHT_OFFSETS : KING_OFFSETS;
    for (const [dr, dc] of offsets) {
      const nr = row + dr;
      const nc = col + dc;
      if (!inBounds(nr, nc)) continue;
      const toIdx = nr * 8 + nc;
      const target = pos.board[toIdx] ?? "";
      const targetCol = pieceColor(target);
      if (targetCol === color) continue;
      moves.push({
        from,
        to: squareName(toIdx),
        fromIdx,
        toIdx,
        piece,
        ...(target ? { captured: target } : {}),
      });
    }

    if (type === "K") {
      if (color === "white" && fromIdx === 60) {
        if (
          pos.castling.wK &&
          pos.board[63] === "wR" &&
          !pos.board[61] &&
          !pos.board[62] &&
          !isSquareAttacked(pos.board, 60, "black") &&
          !isSquareAttacked(pos.board, 61, "black") &&
          !isSquareAttacked(pos.board, 62, "black")
        ) {
          moves.push({
            from: "e1",
            to: "g1",
            fromIdx: 60,
            toIdx: 62,
            piece,
            isCastle: "kingside",
          });
        }
        if (
          pos.castling.wQ &&
          pos.board[56] === "wR" &&
          !pos.board[59] &&
          !pos.board[58] &&
          !pos.board[57] &&
          !isSquareAttacked(pos.board, 60, "black") &&
          !isSquareAttacked(pos.board, 59, "black") &&
          !isSquareAttacked(pos.board, 58, "black")
        ) {
          moves.push({
            from: "e1",
            to: "c1",
            fromIdx: 60,
            toIdx: 58,
            piece,
            isCastle: "queenside",
          });
        }
      } else if (color === "black" && fromIdx === 4) {
        if (
          pos.castling.bK &&
          pos.board[7] === "bR" &&
          !pos.board[5] &&
          !pos.board[6] &&
          !isSquareAttacked(pos.board, 4, "white") &&
          !isSquareAttacked(pos.board, 5, "white") &&
          !isSquareAttacked(pos.board, 6, "white")
        ) {
          moves.push({
            from: "e8",
            to: "g8",
            fromIdx: 4,
            toIdx: 6,
            piece,
            isCastle: "kingside",
          });
        }
        if (
          pos.castling.bQ &&
          pos.board[0] === "bR" &&
          !pos.board[3] &&
          !pos.board[2] &&
          !pos.board[1] &&
          !isSquareAttacked(pos.board, 4, "white") &&
          !isSquareAttacked(pos.board, 3, "white") &&
          !isSquareAttacked(pos.board, 2, "white")
        ) {
          moves.push({
            from: "e8",
            to: "c8",
            fromIdx: 4,
            toIdx: 2,
            piece,
            isCastle: "queenside",
          });
        }
      }
    }
    return moves;
  }

  const dirs =
    type === "B" ? BISHOP_DIRS : type === "R" ? ROOK_DIRS : KING_OFFSETS;
  for (const [dr, dc] of dirs) {
    let nr = row + dr;
    let nc = col + dc;
    while (inBounds(nr, nc)) {
      const toIdx = nr * 8 + nc;
      const target = pos.board[toIdx] ?? "";
      if (!target) {
        moves.push({ from, to: squareName(toIdx), fromIdx, toIdx, piece });
      } else {
        if (pieceColor(target) === enemy) {
          moves.push({
            from,
            to: squareName(toIdx),
            fromIdx,
            toIdx,
            piece,
            captured: target,
          });
        }
        break;
      }
      nr += dr;
      nc += dc;
    }
  }
  return moves;
}

export function getLegalMovesFrom(pos: ChessPosition, fromSquare: string): ChessMove[] {
  const fromIdx = squareIndex(fromSquare);
  if (fromIdx < 0) return [];
  const pseudo = generatePseudoMovesForSquare(pos, fromIdx);
  return pseudo.filter((mv) => !isInCheck(applyMoveToBoard(pos.board, mv), pos.turn));
}

export function getLegalMoves(pos: ChessPosition): ChessMove[] {
  const moves: ChessMove[] = [];
  for (let i = 0; i < 64; i++) {
    const p = pos.board[i] ?? "";
    if (pieceColor(p) === pos.turn) {
      for (const mv of generatePseudoMovesForSquare(pos, i)) {
        if (!isInCheck(applyMoveToBoard(pos.board, mv), pos.turn)) {
          moves.push(mv);
        }
      }
    }
  }
  return moves;
}

export function isInsufficientMaterial(board: readonly string[]): boolean {
  const nonKing: Array<{ color: ChessColor; type: PieceType; sqColor: number }> = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i] ?? "";
    if (!p) continue;
    const c = pieceColor(p);
    const t = pieceType(p);
    if (!c || !t || t === "K") continue;
    const row = Math.floor(i / 8);
    const col = i % 8;
    nonKing.push({ color: c, type: t, sqColor: (row + col) % 2 });
  }
  if (nonKing.length === 0) return true;
  if (nonKing.length === 1) {
    const only = nonKing[0]!;
    return only.type === "N" || only.type === "B";
  }
  if (
    nonKing.length === 2 &&
    nonKing[0]!.type === "B" &&
    nonKing[1]!.type === "B" &&
    nonKing[0]!.color !== nonKing[1]!.color &&
    nonKing[0]!.sqColor === nonKing[1]!.sqColor
  ) {
    return true;
  }
  return false;
}

/**
 * FIDE Article 6.9 check: If a player flags (runs out of time), the opponent
 * only wins if the opponent has sufficient material to theoretically checkmate;
 * otherwise (e.g. lone King, solitary minor piece vs bare King, or K+B vs K+B
 * on the same square color) it is a Draw.
 */
export function hasFideMatingMaterial(board: readonly string[], side: ChessColor): boolean {
  let pawnsOrHeavy = 0;
  let knights = 0;
  let lightBishops = 0;
  let darkBishops = 0;

  for (let i = 0; i < 64; i++) {
    const p = board[i] ?? "";
    if (!p || pieceColor(p) !== side) continue;
    const t = pieceType(p);
    if (!t || t === "K") continue;
    if (t === "P" || t === "R" || t === "Q") pawnsOrHeavy++;
    else if (t === "N") knights++;
    else if (t === "B") {
      const r = Math.floor(i / 8);
      const c = i % 8;
      if ((r + c) % 2 === 0) lightBishops++;
      else darkBishops++;
    }
  }

  const totalBishops = lightBishops + darkBishops;
  if (pawnsOrHeavy > 0) return true;
  if (lightBishops >= 1 && darkBishops >= 1) return true;
  if (totalBishops >= 1 && knights >= 1) return true;
  if (knights >= 2) return true;

  if (knights === 1 || totalBishops >= 1) {
    const otherSide = oppositeColor(side);
    const myBishopColor =
      knights === 0 ? (lightBishops > 0 ? "light" : "dark") : null;
    for (let i = 0; i < 64; i++) {
      const p = board[i] ?? "";
      if (!p || pieceColor(p) !== otherSide) continue;
      const t = pieceType(p);
      if (!t || t === "K") continue;
      if (myBishopColor && t === "B") {
        const r = Math.floor(i / 8);
        const c = i % 8;
        const oppColor = (r + c) % 2 === 0 ? "light" : "dark";
        if (oppColor !== myBishopColor) return true;
        continue;
      }
      return true;
    }
    return false;
  }
  return false;
}

export function evaluateOutcome(pos: ChessPosition): {
  outcome: GameOutcome;
  winner: ChessColor | null;
  inCheck: ChessColor | null;
} {
  const checked = isInCheck(pos.board, pos.turn);
  const inCheckColor = checked ? pos.turn : null;
  const legal = getLegalMoves(pos);
  if (legal.length === 0) {
    if (checked) {
      return {
        outcome: "checkmate",
        winner: oppositeColor(pos.turn),
        inCheck: inCheckColor,
      };
    }
    return {
      outcome: "stalemate",
      winner: null,
      inCheck: null,
    };
  }
  if (pos.halfMoveClock >= 100) {
    return { outcome: "draw_50move", winner: null, inCheck: inCheckColor };
  }
  if (pos.positionCounts) {
    const key = positionHashKey(pos);
    if ((pos.positionCounts[key] ?? 0) >= 3) {
      return { outcome: "draw_repetition", winner: null, inCheck: inCheckColor };
    }
  }
  if (isInsufficientMaterial(pos.board)) {
    return { outcome: "draw_insufficient", winner: null, inCheck: inCheckColor };
  }
  return { outcome: "playing", winner: null, inCheck: inCheckColor };
}

function buildSanBase(chosen: ChessMove, allLegal: readonly ChessMove[]): string {
  if (chosen.isCastle === "kingside") return "O-O";
  if (chosen.isCastle === "queenside") return "O-O-O";
  const t = pieceType(chosen.piece);
  if (t === "P") {
    const prefix = chosen.captured ? `${chosen.from[0]}x` : "";
    const promo = chosen.promotion ? `=${chosen.promotion}` : "";
    return `${prefix}${chosen.to}${promo}`;
  }
  const sameTypeDest = allLegal.filter(
    (m) => m.piece === chosen.piece && m.to === chosen.to && m.from !== chosen.from
  );
  let disambig = "";
  if (sameTypeDest.length > 0) {
    const sameFile = sameTypeDest.some((m) => m.from[0] === chosen.from[0]);
    const sameRank = sameTypeDest.some((m) => m.from[1] === chosen.from[1]);
    if (!sameFile) disambig = chosen.from[0]!;
    else if (!sameRank) disambig = chosen.from[1]!;
    else disambig = chosen.from;
  }
  const cap = chosen.captured ? "x" : "";
  return `${t ?? ""}${disambig}${cap}${chosen.to}`;
}

export function applyChessMove(
  pos: ChessPosition,
  from: string,
  toRaw: string,
  promotion?: PromotionPiece
): AppliedMoveResult | { error: string } {
  const to = resolveKingRookCastlingTarget(pos, from, toRaw);
  const fromIdx = squareIndex(from);
  const toIdx = squareIndex(to);
  if (fromIdx < 0 || toIdx < 0) {
    return { error: `Invalid square coordinate (${from}->${toRaw})` };
  }
  if (promotion !== undefined && !PROMOTION_PIECES.includes(promotion)) {
    return { error: `Invalid promotion piece: ${String(promotion)}` };
  }

  const allLegal = getLegalMoves(pos);
  const candidates = allLegal.filter((m) => m.from === from && m.to === to);
  if (candidates.length === 0) {
    return { error: `Illegal move: ${from}->${toRaw}` };
  }

  let chosen: ChessMove | undefined;
  const requiresPromo = candidates.some((m) => m.promotion !== undefined);
  if (requiresPromo) {
    const targetPromo = promotion ?? "Q";
    chosen = candidates.find((m) => m.promotion === targetPromo);
  } else {
    chosen = candidates[0];
  }
  if (!chosen) {
    return { error: `Illegal move: ${from}->${toRaw}` };
  }

  const nextBoard = applyMoveToBoard(pos.board, chosen);
  const nextCastling: CastlingRights = { ...pos.castling };

  if (chosen.piece === "wK") {
    nextCastling.wK = false;
    nextCastling.wQ = false;
  } else if (chosen.piece === "bK") {
    nextCastling.bK = false;
    nextCastling.bQ = false;
  }
  if (chosen.fromIdx === 63 || chosen.toIdx === 63) nextCastling.wK = false;
  if (chosen.fromIdx === 56 || chosen.toIdx === 56) nextCastling.wQ = false;
  if (chosen.fromIdx === 7 || chosen.toIdx === 7) nextCastling.bK = false;
  if (chosen.fromIdx === 0 || chosen.toIdx === 0) nextCastling.bQ = false;

  const fromRow = Math.floor(chosen.fromIdx / 8);
  const toRow = Math.floor(chosen.toIdx / 8);
  const fromCol = chosen.fromIdx % 8;
  let nextEnPassant: string | null = null;
  if (pieceType(chosen.piece) === "P" && Math.abs(toRow - fromRow) === 2) {
    const passedRow = (fromRow + toRow) / 2;
    nextEnPassant = squareName(passedRow * 8 + fromCol);
  }

  const isPawnOrCapture = pieceType(chosen.piece) === "P" || Boolean(chosen.captured);
  const nextHalfMove = isPawnOrCapture ? 0 : pos.halfMoveClock + 1;
  const nextTurn = oppositeColor(pos.turn);
  const nextFullMove = pos.turn === "black" ? pos.fullMoveNumber + 1 : pos.fullMoveNumber;

  const nextPos: ChessPosition = {
    board: nextBoard,
    turn: nextTurn,
    castling: nextCastling,
    enPassant: nextEnPassant,
    halfMoveClock: nextHalfMove,
    fullMoveNumber: nextFullMove,
  };
  const nextCounts: Record<string, number> = pos.positionCounts ? { ...pos.positionCounts } : {};
  const nextKey = positionHashKey(nextPos);
  nextCounts[nextKey] = (nextCounts[nextKey] ?? 0) + 1;
  nextPos.positionCounts = nextCounts;

  const evalRes = evaluateOutcome(nextPos);
  const sanBase = buildSanBase(chosen, allLegal);
  const checkSuffix =
    evalRes.outcome === "checkmate" ? "#" : evalRes.inCheck ? "+" : "";

  return {
    position: nextPos,
    move: chosen,
    san: `${sanBase}${checkSuffix}`,
    notation: `${chosen.from}->${chosen.to}`,
    inCheck: evalRes.inCheck,
    outcome: evalRes.outcome,
    winner: evalRes.winner,
  };
}

export function historyToPgn(
  history: readonly ChessMoveRecord[],
  meta?: { white?: string; black?: string; result?: string; event?: string }
): string {
  const result = meta?.result ?? "*";
  const headers = [
    `[Event "${meta?.event ?? "Mezon Clan Chess"}"]`,
    `[White "${meta?.white ?? "White"}"]`,
    `[Black "${meta?.black ?? "Black"}"]`,
    `[Result "${result}"]`,
  ];
  const tokens: string[] = [];
  for (let i = 0; i < history.length; i++) {
    const rec = history[i]!;
    if (i % 2 === 0) {
      tokens.push(`${Math.floor(i / 2) + 1}.`);
    }
    tokens.push(rec.san);
  }
  tokens.push(result);
  return `${headers.join("\n")}\n\n${tokens.join(" ")}`;
}

function sortCaptured(pieces: string[]): string[] {
  return [...pieces].sort((a, b) => {
    const ta = pieceType(a) ?? "P";
    const tb = pieceType(b) ?? "P";
    return PIECE_SORT_ORDER[ta] - PIECE_SORT_ORDER[tb];
  });
}

export function computeCapturedAndMaterial(
  board: readonly string[],
  history?: readonly ChessMoveRecord[]
): CapturedSummary {
  const capturedByWhite: string[] = [];
  const capturedByBlack: string[] = [];

  if (history && history.length > 0) {
    for (const rec of history) {
      if (!rec.captured) continue;
      if (rec.color === "white") capturedByWhite.push(rec.captured);
      else capturedByBlack.push(rec.captured);
    }
  } else {
    const counts: Record<string, number> = {};
    for (const p of board) {
      if (p) counts[p] = (counts[p] ?? 0) + 1;
    }
    for (const [piece, startCount] of Object.entries(INITIAL_COUNTS)) {
      const missing = Math.max(0, startCount - (counts[piece] ?? 0));
      for (let i = 0; i < missing; i++) {
        if (piece[0] === "b") capturedByWhite.push(piece);
        else capturedByBlack.push(piece);
      }
    }
  }

  let whiteMaterial = 0;
  let blackMaterial = 0;
  for (const p of board) {
    const c = pieceColor(p);
    const t = pieceType(p);
    if (!c || !t) continue;
    if (c === "white") whiteMaterial += PIECE_VALUES[t];
    else blackMaterial += PIECE_VALUES[t];
  }

  return {
    capturedByWhite: sortCaptured(capturedByWhite),
    capturedByBlack: sortCaptured(capturedByBlack),
    materialDiff: whiteMaterial - blackMaterial,
  };
}
