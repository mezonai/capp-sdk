pub const FILES: [u8; 8] = [b'a', b'b', b'c', b'd', b'e', b'f', b'g', b'h'];
const KNIGHT_OFFSETS: [(i32, i32); 8] = [
    (-2, -1), (-2, 1), (-1, -2), (-1, 2), (1, -2), (1, 2), (2, -1), (2, 1),
];
const BISHOP_DIRS: [(i32, i32); 4] = [(-1, -1), (-1, 1), (1, -1), (1, 1)];
const ROOK_DIRS: [(i32, i32); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];
const KING_OFFSETS: [(i32, i32); 8] = [
    (-1, -1), (-1, 1), (1, -1), (1, 1), (-1, 0), (1, 0), (0, -1), (0, 1),
];

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct CastlingRights {
    pub w_k: bool,
    pub w_q: bool,
    pub b_k: bool,
    pub b_q: bool,
}

impl CastlingRights {
    pub fn initial() -> Self {
        Self { w_k: true, w_q: true, b_k: true, b_q: true }
    }

    pub fn to_fen(self) -> String {
        let mut s = String::new();
        if self.w_k { s.push('K'); }
        if self.w_q { s.push('Q'); }
        if self.b_k { s.push('k'); }
        if self.b_q { s.push('q'); }
        if s.is_empty() { s.push('-'); }
        s
    }

    pub fn bits(self) -> u8 {
        (if self.w_k { 1 } else { 0 })
            | (if self.w_q { 2 } else { 0 })
            | (if self.b_k { 4 } else { 0 })
            | (if self.b_q { 8 } else { 0 })
    }
}

#[derive(Clone, Debug)]
pub struct ChessMove {
    pub from_idx: usize,
    pub to_idx: usize,
    pub piece: u8, // encoded: 0=empty, 1..6=wP..wK, 7..12=bP..bK
    pub captured: u8,
    pub promotion: u8, // 0=none, b'Q', b'R', b'B', b'N'
    pub is_en_passant: bool,
    pub is_castle: u8, // 0=none, 1=kingside, 2=queenside
}

// Piece byte encoding:
// 0 = empty
// 1=wP 2=wN 3=wB 4=wR 5=wQ 6=wK
// 7=bP 8=bN 9=bB 10=bR 11=bQ 12=bK
pub const EMPTY: u8 = 0;
pub const WP: u8 = 1;
pub const WN: u8 = 2;
pub const WB: u8 = 3;
pub const WR: u8 = 4;
pub const WQ: u8 = 5;
pub const WK: u8 = 6;
pub const BP: u8 = 7;
pub const BN: u8 = 8;
pub const BB: u8 = 9;
pub const BR: u8 = 10;
pub const BQ: u8 = 11;
pub const BK: u8 = 12;

pub fn piece_from_code(s: &str) -> u8 {
    match s {
        "wP" => WP, "wN" => WN, "wB" => WB, "wR" => WR, "wQ" => WQ, "wK" => WK,
        "bP" => BP, "bN" => BN, "bB" => BB, "bR" => BR, "bQ" => BQ, "bK" => BK,
        _ => EMPTY,
    }
}

pub fn piece_to_code(p: u8) -> &'static str {
    match p {
        WP => "wP", WN => "wN", WB => "wB", WR => "wR", WQ => "wQ", WK => "wK",
        BP => "bP", BN => "bN", BB => "bB", BR => "bR", BQ => "bQ", BK => "bK",
        _ => "",
    }
}

pub fn piece_symbol(p: u8) -> &'static str {
    match p {
        WK => "\u{2654}", WQ => "\u{2655}", WR => "\u{2656}",
        WB => "\u{2657}", WN => "\u{2658}", WP => "\u{2659}",
        BK => "\u{265A}", BQ => "\u{265B}", BR => "\u{265C}",
        BB => "\u{265D}", BN => "\u{265E}", BP => "\u{265F}",
        _ => "",
    }
}

pub fn piece_symbol_str(s: &str) -> &'static str {
    piece_symbol(piece_from_code(s))
}

pub fn is_white(p: u8) -> bool { (1..=6).contains(&p) }
pub fn is_black(p: u8) -> bool { (7..=12).contains(&p) }
pub fn piece_is_color(p: u8, white_turn: bool) -> bool {
    if white_turn { is_white(p) } else { is_black(p) }
}
pub fn piece_kind(p: u8) -> u8 {
    if p == 0 { 0 } else { ((p - 1) % 6) + 1 } // 1=P 2=N 3=B 4=R 5=Q 6=K
}
pub fn make_piece(white: bool, kind: u8) -> u8 {
    if white { kind } else { kind + 6 }
}
pub fn promo_char_to_kind(ch: u8) -> u8 {
    match ch.to_ascii_uppercase() {
        b'N' => 2, b'B' => 3, b'R' => 4, _ => 5,
    }
}
pub fn promo_byte_from_kind(kind: u8) -> u8 {
    match kind { 2 => b'N', 3 => b'B', 4 => b'R', _ => b'Q' }
}
pub fn piece_value_pts(p: u8) -> i32 {
    match piece_kind(p) { 1 => 1, 2 => 3, 3 => 3, 4 => 5, 5 => 9, _ => 0 }
}

pub fn sq_name(idx: usize) -> String {
    let rank = 8 - (idx / 8);
    let file = FILES[idx % 8] as char;
    format!("{file}{rank}")
}

pub fn sq_index(name: &str) -> Option<usize> {
    let b = name.as_bytes();
    if b.len() != 2 { return None; }
    let f = match b[0] { b'a'..=b'h' => (b[0] - b'a') as usize, _ => return None };
    let r = match b[1] { b'1'..=b'8' => (b[1] - b'0') as usize, _ => return None };
    Some((8 - r) * 8 + f)
}

pub fn parse_uci(uci: &str) -> Option<(usize, usize, u8)> {
    let b = uci.trim().as_bytes();
    if b.len() < 4 || b.len() > 5 { return None; }
    let from = sq_index(core::str::from_utf8(&b[0..2]).ok()?)?;
    let to = sq_index(core::str::from_utf8(&b[2..4]).ok()?)?;
    let promo = if b.len() == 5 { b[4].to_ascii_uppercase() } else { 0 };
    if promo != 0 && !matches!(promo, b'Q' | b'R' | b'B' | b'N') { return None; }
    Some((from, to, promo))
}

#[derive(Clone)]
pub struct Position {
    pub board: [u8; 64],
    pub white_turn: bool,
    pub castling: CastlingRights,
    pub en_passant: Option<u8>,
    pub halfmove_clock: u16,
    pub fullmove_number: u16,
    pub hash_history: Vec<u64>,
}

impl Default for Position {
    fn default() -> Self {
        Self::initial()
    }
}

impl Position {
    pub fn initial() -> Self {
        let mut board = [EMPTY; 64];
        let back_b = [BR, BN, BB, BQ, BK, BB, BN, BR];
        let back_w = [WR, WN, WB, WQ, WK, WB, WN, WR];
        for c in 0..8 {
            board[c] = back_b[c];
            board[8 + c] = BP;
            board[48 + c] = WP;
            board[56 + c] = back_w[c];
        }
        let mut p = Self {
            board,
            white_turn: true,
            castling: CastlingRights::initial(),
            en_passant: None,
            halfmove_clock: 0,
            fullmove_number: 1,
            hash_history: Vec::with_capacity(64),
        };
        let h = p.position_hash();
        p.hash_history.push(h);
        p
    }

    pub fn from_fen(fen: &str) -> Option<Self> {
        let mut parts = fen.split_whitespace();
        let placement = parts.next()?;
        let turn_s = parts.next().unwrap_or("w");
        let castle_s = parts.next().unwrap_or("-");
        let ep_s = parts.next().unwrap_or("-");
        let half_s = parts.next().unwrap_or("0");
        let full_s = parts.next().unwrap_or("1");

        let mut board = [EMPTY; 64];
        let mut row = 0usize;
        let mut col = 0usize;
        for ch in placement.bytes() {
            if ch == b'/' {
                if col != 8 || row >= 7 { return None; }
                row += 1;
                col = 0;
            } else if ch.is_ascii_digit() {
                let skip = (ch - b'0') as usize;
                if col + skip > 8 { return None; }
                col += skip;
            } else {
                let p = match ch {
                    b'P' => WP, b'N' => WN, b'B' => WB, b'R' => WR, b'Q' => WQ, b'K' => WK,
                    b'p' => BP, b'n' => BN, b'b' => BB, b'r' => BR, b'q' => BQ, b'k' => BK,
                    _ => return None,
                };
                if col >= 8 { return None; }
                board[row * 8 + col] = p;
                col += 1;
            }
        }
        if row != 7 || col != 8 { return None; }
        let castling = CastlingRights {
            w_k: castle_s.contains('K'),
            w_q: castle_s.contains('Q'),
            b_k: castle_s.contains('k'),
            b_q: castle_s.contains('q'),
        };
        let en_passant = if ep_s == "-" { None } else { sq_index(ep_s).map(|i| i as u8) };
        let mut p = Self {
            board,
            white_turn: turn_s != "b",
            castling,
            en_passant,
            halfmove_clock: half_s.parse::<u16>().unwrap_or(0),
            fullmove_number: full_s.parse::<u16>().unwrap_or(1).max(1),
            hash_history: Vec::with_capacity(16),
        };
        let h = p.position_hash();
        p.hash_history.push(h);
        Some(p)
    }

    pub fn placement_fen(&self) -> String {
        let mut out = String::with_capacity(64);
        for r in 0..8 {
            if r > 0 { out.push('/'); }
            let mut empty = 0u8;
            for c in 0..8 {
                let p = self.board[r * 8 + c];
                if p == EMPTY {
                    empty += 1;
                } else {
                    if empty > 0 {
                        out.push((b'0' + empty) as char);
                        empty = 0;
                    }
                    let ch = match p {
                        WP => 'P', WN => 'N', WB => 'B', WR => 'R', WQ => 'Q', WK => 'K',
                        BP => 'p', BN => 'n', BB => 'b', BR => 'r', BQ => 'q', BK => 'k',
                        _ => '?',
                    };
                    out.push(ch);
                }
            }
            if empty > 0 { out.push((b'0' + empty) as char); }
        }
        out
    }

    pub fn to_fen(&self) -> String {
        let ep = match self.en_passant {
            Some(i) => sq_name(i as usize),
            None => "-".to_owned(),
        };
        format!(
            "{} {} {} {} {} {}",
            self.placement_fen(),
            if self.white_turn { 'w' } else { 'b' },
            self.castling.to_fen(),
            ep,
            self.halfmove_clock,
            self.fullmove_number
        )
    }

    pub fn position_hash(&self) -> u64 {
        // FNV-1a 64-bit hash over board, turn, castling rights, and en passant.
        let mut h: u64 = 0xcbf29ce484222325;
        for &b in &self.board {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        h ^= if self.white_turn { 1 } else { 2 };
        h = h.wrapping_mul(0x100000001b3);
        h ^= self.castling.bits() as u64;
        h = h.wrapping_mul(0x100000001b3);
        h ^= self.en_passant.unwrap_or(255) as u64;
        h = h.wrapping_mul(0x100000001b3);
        h
    }

    pub fn is_repetition_draw(&self) -> bool {
        let cur = self.position_hash();
        let mut count = 0usize;
        for &h in &self.hash_history {
            if h == cur { count += 1; }
        }
        count >= 3
    }

    pub fn from_string_board(
        board_codes: &[String],
        white_turn: bool,
        castling: CastlingRights,
        en_passant: Option<u8>,
        halfmove_clock: u16,
        fullmove_number: u16,
    ) -> Self {
        let mut board = [EMPTY; 64];
        for (i, code) in board_codes.iter().take(64).enumerate() {
            board[i] = piece_from_code(code);
        }
        let mut p = Self {
            board,
            white_turn,
            castling,
            en_passant,
            halfmove_clock,
            fullmove_number,
            hash_history: Vec::with_capacity(8),
        };
        let h = p.position_hash();
        p.hash_history.push(h);
        p
    }
}

#[inline]
fn in_bounds(r: i32, c: i32) -> bool {
    (0..8).contains(&r) && (0..8).contains(&c)
}

pub fn is_square_attacked(board: &[u8; 64], target_idx: usize, by_white: bool) -> bool {
    let tr = (target_idx / 8) as i32;
    let tc = (target_idx % 8) as i32;
    let pawn_src_row = if by_white { tr + 1 } else { tr - 1 };
    let e_pawn = make_piece(by_white, 1);
    for dc in [-1, 1] {
        let pc = tc + dc;
        if in_bounds(pawn_src_row, pc) && board[(pawn_src_row * 8 + pc) as usize] == e_pawn {
            return true;
        }
    }
    let e_knight = make_piece(by_white, 2);
    for (dr, dc) in KNIGHT_OFFSETS {
        let (nr, nc) = (tr + dr, tc + dc);
        if in_bounds(nr, nc) && board[(nr * 8 + nc) as usize] == e_knight {
            return true;
        }
    }
    let e_bishop = make_piece(by_white, 3);
    let e_queen = make_piece(by_white, 5);
    for (dr, dc) in BISHOP_DIRS {
        let (mut r, mut c) = (tr + dr, tc + dc);
        while in_bounds(r, c) {
            let p = board[(r * 8 + c) as usize];
            if p != EMPTY {
                if p == e_bishop || p == e_queen { return true; }
                break;
            }
            r += dr;
            c += dc;
        }
    }
    let e_rook = make_piece(by_white, 4);
    for (dr, dc) in ROOK_DIRS {
        let (mut r, mut c) = (tr + dr, tc + dc);
        while in_bounds(r, c) {
            let p = board[(r * 8 + c) as usize];
            if p != EMPTY {
                if p == e_rook || p == e_queen { return true; }
                break;
            }
            r += dr;
            c += dc;
        }
    }
    let e_king = make_piece(by_white, 6);
    for (dr, dc) in KING_OFFSETS {
        let (nr, nc) = (tr + dr, tc + dc);
        if in_bounds(nr, nc) && board[(nr * 8 + nc) as usize] == e_king {
            return true;
        }
    }
    false
}

pub fn is_in_check(board: &[u8; 64], white_king: bool) -> bool {
    let target = make_piece(white_king, 6);
    let Some(kidx) = board.iter().position(|&p| p == target) else { return false; };
    is_square_attacked(board, kidx, !white_king)
}

pub fn apply_move_board(board: &[u8; 64], mv: &ChessMove) -> [u8; 64] {
    let mut next = *board;
    let white = is_white(mv.piece);
    next[mv.from_idx] = EMPTY;
    if mv.is_en_passant {
        let from_row = mv.from_idx / 8;
        let to_col = mv.to_idx % 8;
        next[from_row * 8 + to_col] = EMPTY;
    }
    if mv.is_castle == 1 {
        let home_row = if white { 7 } else { 0 };
        next[home_row * 8 + 5] = next[home_row * 8 + 7];
        next[home_row * 8 + 7] = EMPTY;
    } else if mv.is_castle == 2 {
        let home_row = if white { 7 } else { 0 };
        next[home_row * 8 + 3] = next[home_row * 8];
        next[home_row * 8] = EMPTY;
    }
    next[mv.to_idx] = if mv.promotion != 0 {
        make_piece(white, promo_char_to_kind(mv.promotion))
    } else {
        mv.piece
    };
    next
}

pub fn resolve_king_rook_castle(pos: &Position, from_idx: usize, to_idx: usize) -> usize {
    let p = pos.board[from_idx];
    let t = pos.board[to_idx];
    if p == WK && from_idx == 60 && t == WR {
        if to_idx == 63 { return 62; }
        if to_idx == 56 { return 58; }
    } else if p == BK && from_idx == 4 && t == BR {
        if to_idx == 7 { return 6; }
        if to_idx == 0 { return 2; }
    }
    to_idx
}

pub fn legal_moves_from(pos: &Position, from_idx: usize) -> Vec<ChessMove> {
    let piece = pos.board[from_idx];
    if piece == EMPTY || !piece_is_color(piece, pos.white_turn) {
        return Vec::new();
    }
    let white = pos.white_turn;
    let pt = piece_kind(piece);
    let row = (from_idx / 8) as i32;
    let col = (from_idx % 8) as i32;
    let mut pseudo = Vec::with_capacity(16);

    match pt {
        1 => {
            let dir = if white { -1 } else { 1 };
            let start_row = if white { 6 } else { 1 };
            let promo_row = if white { 0 } else { 7 };
            let one_row = row + dir;
            if in_bounds(one_row, col) {
                let one_idx = (one_row * 8 + col) as usize;
                if pos.board[one_idx] == EMPTY {
                    if one_row == promo_row {
                        for pr in [b'Q', b'R', b'B', b'N'] {
                            pseudo.push(ChessMove { from_idx, to_idx: one_idx, piece, captured: EMPTY, promotion: pr, is_en_passant: false, is_castle: 0 });
                        }
                    } else {
                        pseudo.push(ChessMove { from_idx, to_idx: one_idx, piece, captured: EMPTY, promotion: 0, is_en_passant: false, is_castle: 0 });
                        if row == start_row {
                            let two_idx = ((row + 2 * dir) * 8 + col) as usize;
                            if pos.board[two_idx] == EMPTY {
                                pseudo.push(ChessMove { from_idx, to_idx: two_idx, piece, captured: EMPTY, promotion: 0, is_en_passant: false, is_castle: 0 });
                            }
                        }
                    }
                }
            }
            for dc in [-1, 1] {
                let cr = row + dir;
                let cc = col + dc;
                if !in_bounds(cr, cc) { continue; }
                let cidx = (cr * 8 + cc) as usize;
                let target = pos.board[cidx];
                if target != EMPTY && piece_is_color(target, !white) {
                    if cr == promo_row {
                        for pr in [b'Q', b'R', b'B', b'N'] {
                            pseudo.push(ChessMove { from_idx, to_idx: cidx, piece, captured: target, promotion: pr, is_en_passant: false, is_castle: 0 });
                        }
                    } else {
                        pseudo.push(ChessMove { from_idx, to_idx: cidx, piece, captured: target, promotion: 0, is_en_passant: false, is_castle: 0 });
                    }
                } else if pos.en_passant == Some(cidx as u8) && target == EMPTY {
                    let ep_pawn = pos.board[(row * 8 + cc) as usize];
                    if ep_pawn == make_piece(!white, 1) {
                        pseudo.push(ChessMove { from_idx, to_idx: cidx, piece, captured: ep_pawn, promotion: 0, is_en_passant: true, is_castle: 0 });
                    }
                }
            }
        }
        2 => {
            for (dr, dc) in KNIGHT_OFFSETS {
                let (nr, nc) = (row + dr, col + dc);
                if !in_bounds(nr, nc) { continue; }
                let to_idx = (nr * 8 + nc) as usize;
                let target = pos.board[to_idx];
                if target == EMPTY || piece_is_color(target, !white) {
                    pseudo.push(ChessMove { from_idx, to_idx, piece, captured: target, promotion: 0, is_en_passant: false, is_castle: 0 });
                }
            }
        }
        6 => {
            for (dr, dc) in KING_OFFSETS {
                let (nr, nc) = (row + dr, col + dc);
                if !in_bounds(nr, nc) { continue; }
                let to_idx = (nr * 8 + nc) as usize;
                let target = pos.board[to_idx];
                if target == EMPTY || piece_is_color(target, !white) {
                    pseudo.push(ChessMove { from_idx, to_idx, piece, captured: target, promotion: 0, is_en_passant: false, is_castle: 0 });
                }
            }
            if white && from_idx == 60 {
                if pos.castling.w_k && pos.board[63] == WR && pos.board[61] == EMPTY && pos.board[62] == EMPTY
                    && !is_square_attacked(&pos.board, 60, false) && !is_square_attacked(&pos.board, 61, false) && !is_square_attacked(&pos.board, 62, false)
                {
                    pseudo.push(ChessMove { from_idx: 60, to_idx: 62, piece, captured: EMPTY, promotion: 0, is_en_passant: false, is_castle: 1 });
                }
                if pos.castling.w_q && pos.board[56] == WR && pos.board[59] == EMPTY && pos.board[58] == EMPTY && pos.board[57] == EMPTY
                    && !is_square_attacked(&pos.board, 60, false) && !is_square_attacked(&pos.board, 59, false) && !is_square_attacked(&pos.board, 58, false)
                {
                    pseudo.push(ChessMove { from_idx: 60, to_idx: 58, piece, captured: EMPTY, promotion: 0, is_en_passant: false, is_castle: 2 });
                }
            } else if !white && from_idx == 4 {
                if pos.castling.b_k && pos.board[7] == BR && pos.board[5] == EMPTY && pos.board[6] == EMPTY
                    && !is_square_attacked(&pos.board, 4, true) && !is_square_attacked(&pos.board, 5, true) && !is_square_attacked(&pos.board, 6, true)
                {
                    pseudo.push(ChessMove { from_idx: 4, to_idx: 6, piece, captured: EMPTY, promotion: 0, is_en_passant: false, is_castle: 1 });
                }
                if pos.castling.b_q && pos.board[0] == BR && pos.board[3] == EMPTY && pos.board[2] == EMPTY && pos.board[1] == EMPTY
                    && !is_square_attacked(&pos.board, 4, true) && !is_square_attacked(&pos.board, 3, true) && !is_square_attacked(&pos.board, 2, true)
                {
                    pseudo.push(ChessMove { from_idx: 4, to_idx: 2, piece, captured: EMPTY, promotion: 0, is_en_passant: false, is_castle: 2 });
                }
            }
        }
        3 | 4 | 5 => {
            let dirs: &[(i32, i32)] = match pt { 3 => &BISHOP_DIRS, 4 => &ROOK_DIRS, _ => &KING_OFFSETS };
            for &(dr, dc) in dirs {
                let (mut r, mut c) = (row + dr, col + dc);
                while in_bounds(r, c) {
                    let to_idx = (r * 8 + c) as usize;
                    let target = pos.board[to_idx];
                    if target == EMPTY {
                        pseudo.push(ChessMove { from_idx, to_idx, piece, captured: EMPTY, promotion: 0, is_en_passant: false, is_castle: 0 });
                    } else {
                        if piece_is_color(target, !white) {
                            pseudo.push(ChessMove { from_idx, to_idx, piece, captured: target, promotion: 0, is_en_passant: false, is_castle: 0 });
                        }
                        break;
                    }
                    r += dr;
                    c += dc;
                }
            }
        }
        _ => {}
    }

    pseudo.into_iter().filter(|mv| !is_in_check(&apply_move_board(&pos.board, mv), white)).collect()
}

pub fn all_legal_moves(pos: &Position) -> Vec<ChessMove> {
    let mut out = Vec::with_capacity(40);
    for i in 0..64 {
        if piece_is_color(pos.board[i], pos.white_turn) {
            out.extend(legal_moves_from(pos, i));
        }
    }
    out
}

pub fn is_insufficient_material(board: &[u8; 64]) -> bool {
    let mut count = 0usize;
    let mut pieces = [(false, 0u8, 0u8); 4];
    for (i, &p) in board.iter().enumerate() {
        let k = piece_kind(p);
        if k == 0 || k == 6 { continue; }
        if count >= 4 { return false; }
        let sq_col = (((i / 8) + (i % 8)) % 2) as u8;
        pieces[count] = (is_white(p), k, sq_col);
        count += 1;
    }
    if count == 0 { return true; }
    if count == 1 { return pieces[0].1 == 2 || pieces[0].1 == 3; }
    if count == 2 && pieces[0].1 == 3 && pieces[1].1 == 3 && pieces[0].0 != pieces[1].0 && pieces[0].2 == pieces[1].2 {
        return true;
    }
    false
}

pub fn has_fide_mating_material(board: &[u8; 64], white: bool) -> bool {
    let mut knights = 0u8;
    let mut light_b = 0u8;
    let mut dark_b = 0u8;
    for (i, &p) in board.iter().enumerate() {
        if p == EMPTY || is_white(p) != white { continue; }
        match piece_kind(p) {
            1 | 4 | 5 => return true,
            2 => knights += 1,
            3 => {
                if ((i / 8) + (i % 8)) % 2 == 0 { light_b += 1; } else { dark_b += 1; }
            }
            _ => {}
        }
    }
    let total_b = light_b + dark_b;
    if (light_b >= 1 && dark_b >= 1) || (total_b >= 1 && knights >= 1) || knights >= 2 {
        return true;
    }
    if knights == 1 || total_b >= 1 {
        let my_light = knights == 0 && light_b > 0;
        let my_bishop_only = knights == 0;
        for (i, &p) in board.iter().enumerate() {
            if p == EMPTY || is_white(p) == white { continue; }
            let k = piece_kind(p);
            if k == 0 || k == 6 { continue; }
            if my_bishop_only && k == 3 {
                let opp_light = ((i / 8) + (i % 8)) % 2 == 0;
                if opp_light != my_light { return true; }
                continue;
            }
            return true;
        }
        return false;
    }
    false
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Outcome {
    Playing,
    CheckmateWhite,
    CheckmateBlack,
    Stalemate,
    DrawInsufficient,
    Draw50Move,
    DrawRepetition,
    ResignedWhite,
    ResignedBlack,
    Aborted,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Outcome::Playing => "playing",
            Outcome::CheckmateWhite | Outcome::CheckmateBlack => "checkmate",
            Outcome::Stalemate => "stalemate",
            Outcome::DrawInsufficient => "draw_insufficient",
            Outcome::Draw50Move => "draw_50move",
            Outcome::DrawRepetition => "draw_repetition",
            Outcome::ResignedWhite | Outcome::ResignedBlack => "resigned",
            Outcome::Aborted => "aborted",
        }
    }
    pub fn winner(self) -> Option<&'static str> {
        match self {
            Outcome::CheckmateWhite | Outcome::ResignedBlack => Some("white"),
            Outcome::CheckmateBlack | Outcome::ResignedWhite => Some("black"),
            _ => None,
        }
    }
}

pub fn evaluate_outcome(pos: &Position) -> (Outcome, Option<bool>) {
    let checked = is_in_check(&pos.board, pos.white_turn);
    let in_check = if checked { Some(pos.white_turn) } else { None };
    let legal = all_legal_moves(pos);
    if legal.is_empty() {
        return if checked {
            (if pos.white_turn { Outcome::CheckmateBlack } else { Outcome::CheckmateWhite }, in_check)
        } else {
            (Outcome::Stalemate, None)
        };
    }
    if pos.halfmove_clock >= 100 { return (Outcome::Draw50Move, in_check); }
    if pos.is_repetition_draw() { return (Outcome::DrawRepetition, in_check); }
    if is_insufficient_material(&pos.board) { return (Outcome::DrawInsufficient, in_check); }
    (Outcome::Playing, in_check)
}

pub fn format_san_with_legal(chosen: &ChessMove, all_legal: &[ChessMove], next_outcome: Outcome, next_in_check: bool) -> String {
    let base = if chosen.is_castle == 1 {
        "O-O".to_owned()
    } else if chosen.is_castle == 2 {
        "O-O-O".to_owned()
    } else {
        let from_sq = sq_name(chosen.from_idx);
        let to_sq = sq_name(chosen.to_idx);
        let k = piece_kind(chosen.piece);
        if k == 1 {
            let cap = if chosen.captured != EMPTY { format!("{}x", from_sq.as_bytes()[0] as char) } else { String::new() };
            let promo = if chosen.promotion != 0 { format!("={}", chosen.promotion as char) } else { String::new() };
            format!("{cap}{to_sq}{promo}")
        } else {
            let letter = match k { 2 => 'N', 3 => 'B', 4 => 'R', 5 => 'Q', _ => 'K' };
            let mut same_file = false;
            let mut same_rank = false;
            let mut any_same = false;
            for m in all_legal {
                if m.piece == chosen.piece && m.to_idx == chosen.to_idx && m.from_idx != chosen.from_idx {
                    any_same = true;
                    if m.from_idx % 8 == chosen.from_idx % 8 { same_file = true; }
                    if m.from_idx / 8 == chosen.from_idx / 8 { same_rank = true; }
                }
            }
            let disambig = if !any_same {
                String::new()
            } else if !same_file {
                (FILES[chosen.from_idx % 8] as char).to_string()
            } else if !same_rank {
                ((b'0' + (8 - (chosen.from_idx / 8)) as u8) as char)
                    .to_string()
            } else {
                from_sq
            };
            let cap = if chosen.captured != EMPTY { "x" } else { "" };
            format!("{letter}{disambig}{cap}{to_sq}")
        }
    };
    let suffix = match next_outcome {
        Outcome::CheckmateWhite | Outcome::CheckmateBlack => "#",
        _ if next_in_check => "+",
        _ => "",
    };
    format!("{base}{suffix}")
}

pub fn apply_move_with_san(pos: &Position, mv: &ChessMove, all_legal: &[ChessMove]) -> (Position, String, Outcome) {
    let next_board = apply_move_board(&pos.board, mv);
    let mut c = pos.castling;
    if mv.piece == WK { c.w_k = false; c.w_q = false; }
    else if mv.piece == BK { c.b_k = false; c.b_q = false; }
    if mv.from_idx == 63 || mv.to_idx == 63 { c.w_k = false; }
    if mv.from_idx == 56 || mv.to_idx == 56 { c.w_q = false; }
    if mv.from_idx == 7 || mv.to_idx == 7 { c.b_k = false; }
    if mv.from_idx == 0 || mv.to_idx == 0 { c.b_q = false; }

    let fr = mv.from_idx / 8;
    let tr = mv.to_idx / 8;
    let ep = if piece_kind(mv.piece) == 1 && fr.abs_diff(tr) == 2 {
        Some((((fr + tr) / 2) * 8 + (mv.from_idx % 8)) as u8)
    } else {
        None
    };
    let pawn_or_cap = piece_kind(mv.piece) == 1 || mv.captured != EMPTY;
    let next_half = if pawn_or_cap { 0 } else { pos.halfmove_clock.saturating_add(1) };
    let next_full = if pos.white_turn { pos.fullmove_number } else { pos.fullmove_number.saturating_add(1) };

    let mut next = Position {
        board: next_board,
        white_turn: !pos.white_turn,
        castling: c,
        en_passant: ep,
        halfmove_clock: next_half,
        fullmove_number: next_full,
        hash_history: pos.hash_history.clone(),
    };
    let h = next.position_hash();
    next.hash_history.push(h);
    let (outcome, in_check) = evaluate_outcome(&next);
    let san = format_san_with_legal(mv, all_legal, outcome, in_check.is_some());
    (next, san, outcome)
}

pub fn apply_move_fast(pos: &Position, mv: &ChessMove) -> Position {
    let next_board = apply_move_board(&pos.board, mv);
    let mut c = pos.castling;
    if mv.piece == WK { c.w_k = false; c.w_q = false; }
    else if mv.piece == BK { c.b_k = false; c.b_q = false; }
    if mv.from_idx == 63 || mv.to_idx == 63 { c.w_k = false; }
    if mv.from_idx == 56 || mv.to_idx == 56 { c.w_q = false; }
    if mv.from_idx == 7 || mv.to_idx == 7 { c.b_k = false; }
    if mv.from_idx == 0 || mv.to_idx == 0 { c.b_q = false; }
    let fr = mv.from_idx / 8;
    let tr = mv.to_idx / 8;
    let ep = if piece_kind(mv.piece) == 1 && fr.abs_diff(tr) == 2 {
        Some((((fr + tr) / 2) * 8 + (mv.from_idx % 8)) as u8)
    } else {
        None
    };
    let pawn_or_cap = piece_kind(mv.piece) == 1 || mv.captured != EMPTY;
    Position {
        board: next_board,
        white_turn: !pos.white_turn,
        castling: c,
        en_passant: ep,
        halfmove_clock: if pawn_or_cap { 0 } else { pos.halfmove_clock.saturating_add(1) },
        fullmove_number: if pos.white_turn { pos.fullmove_number } else { pos.fullmove_number.saturating_add(1) },
        hash_history: Vec::new(),
    }
}

pub fn is_valid_premove_geometry(pos: &Position, from_idx: usize, to_idx: usize, my_white: bool) -> bool {
    if from_idx == to_idx || from_idx >= 64 || to_idx >= 64 { return false; }
    let p = pos.board[from_idx];
    if !piece_is_color(p, my_white) { return false; }
    let k = piece_kind(p);
    let fr = (from_idx / 8) as i32;
    let fc = (from_idx % 8) as i32;
    let tr = (to_idx / 8) as i32;
    let tc = (to_idx % 8) as i32;
    let dr = tr - fr;
    let dc = tc - fc;
    let adr = dr.abs();
    let adc = dc.abs();
    match k {
        1 => {
            let dir = if my_white { -1 } else { 1 };
            let start_row = if my_white { 6 } else { 1 };
            (dc == 0 && dr == dir) || (dc == 0 && fr == start_row && dr == 2 * dir) || (adc == 1 && dr == dir)
        }
        2 => (adr == 2 && adc == 1) || (adr == 1 && adc == 2),
        3 => adr == adc && adr > 0,
        4 => (adr == 0) != (adc == 0),
        5 => (adr == adc || adr == 0 || adc == 0) && (adr > 0 || adc > 0),
        6 => {
            if adr <= 1 && adc <= 1 { return true; }
            let home_row = if my_white { 7 } else { 0 };
            if fr == home_row && fc == 4 && tr == home_row {
                if tc == 6 || tc == 7 { return if my_white { pos.castling.w_k } else { pos.castling.b_k }; }
                if tc == 2 || tc == 0 { return if my_white { pos.castling.w_q } else { pos.castling.b_q }; }
            }
            false
        }
        _ => false,
    }
}

pub fn material_diff(board: &[u8; 64]) -> i32 {
    let mut diff = 0i32;
    for &p in board {
        if is_white(p) { diff += piece_value_pts(p); }
        else if is_black(p) { diff -= piece_value_pts(p); }
    }
    diff
}
