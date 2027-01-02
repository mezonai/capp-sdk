use mezon_capp_sdk::now_ms;

use crate::rules::{
    all_legal_moves, apply_move_fast, apply_move_with_san, is_in_check, is_white, piece_kind,
    sq_name, ChessMove, Outcome, Position, EMPTY,
};

const PIECE_VALUES: [i32; 7] = [0, 100, 320, 330, 500, 900, 20000];

const PST_PAWN: [i32; 64] = [
    0, 0, 0, 0, 0, 0, 0, 0,
    50, 50, 50, 50, 50, 50, 50, 50,
    10, 10, 20, 30, 30, 20, 10, 10,
    5, 5, 10, 27, 27, 10, 5, 5,
    0, 0, 0, 24, 24, 0, 0, 0,
    5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -22, -22, 10, 10, 5,
    0, 0, 0, 0, 0, 0, 0, 0,
];
const PST_KNIGHT: [i32; 64] = [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20, 0, 0, 0, 0, -20, -40,
    -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50,
];
const PST_BISHOP: [i32; 64] = [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20,
];
const PST_ROOK: [i32; 64] = [
    0, 0, 0, 0, 0, 0, 0, 0,
    5, 10, 10, 10, 10, 10, 10, 5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    0, 0, 0, 5, 5, 0, 0, 0,
];
const PST_QUEEN: [i32; 64] = [
    -20, -10, -10, -5, -5, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5,
    -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10,
    -20, -10, -10, -5, -5, -10, -10, -20,
];
const PST_KING_MID: [i32; 64] = [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20,
    20, 30, 10, 0, 0, 10, 30, 20,
];
const PST_KING_END: [i32; 64] = [
    -50, -40, -30, -20, -20, -30, -40, -50,
    -30, -20, -10, 0, 0, -10, -20, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -30, 0, 0, 0, 0, -30, -30,
    -50, -30, -30, -30, -30, -30, -30, -50,
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AiDifficulty {
    Easy,
    Medium,
    Hard,
    Master,
}

impl Default for AiDifficulty {
    fn default() -> Self {
        AiDifficulty::Medium
    }
}

impl AiDifficulty {
    pub fn as_str(self) -> &'static str {
        match self {
            AiDifficulty::Easy => "easy",
            AiDifficulty::Medium => "medium",
            AiDifficulty::Hard => "hard",
            AiDifficulty::Master => "master",
        }
    }
    pub fn elo(self) -> i32 {
        match self {
            AiDifficulty::Easy => 250,
            AiDifficulty::Medium => 600,
            AiDifficulty::Hard => 1500,
            AiDifficulty::Master => 2100,
        }
    }
    pub fn label_en(self) -> &'static str {
        match self {
            AiDifficulty::Easy => "\u{1F423} Fluffy Chick (250)",
            AiDifficulty::Medium => "\u{1F98A} Little Fox (600)",
            AiDifficulty::Hard => "\u{1F989} Prof. Owl (1500)",
            AiDifficulty::Master => "\u{1F409} Cosmic Dragon (2100)",
        }
    }
    pub fn label_vi(self) -> &'static str {
        match self {
            AiDifficulty::Easy => "\u{1F423} Robot G\u{00E0} B\u{00F4}ng (250)",
            AiDifficulty::Medium => "\u{1F98A} Robot C\u{00E1}o Nh\u{1ECF} (600)",
            AiDifficulty::Hard => "\u{1F989} Gi\u{00E1}o S\u{01B0} C\u{00FA} M\u{00E8}o (1500)",
            AiDifficulty::Master => "\u{1F409} R\u{1ED3}ng Th\u{1EA7}n V\u{0169} Tr\u{1EE5} (2100)",
        }
    }
    pub fn next(self) -> Self {
        match self {
            AiDifficulty::Easy => AiDifficulty::Medium,
            AiDifficulty::Medium => AiDifficulty::Hard,
            AiDifficulty::Hard => AiDifficulty::Master,
            AiDifficulty::Master => AiDifficulty::Easy,
        }
    }
}

const OPENING_BOOK: &[(&str, &str)] = &[
    ("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w", "e2e4"),
    ("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b", "c7c5"),
    ("rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b", "g8f6"),
    ("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w", "g1f3"),
    ("rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b", "b8c6"),
    ("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w", "f1c4"),
    ("r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b", "f8c5"),
    ("r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w", "c2c3"),
    ("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w", "g1f3"),
    ("rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b", "d7d6"),
    ("rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR w", "d2d4"),
    ("rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w", "c2c4"),
];

pub fn evaluate_white_cp(pos: &Position, ply: i32) -> i32 {
    let mut white_mat = 0i32;
    let mut black_mat = 0i32;
    let mut white_b = 0i32;
    let mut black_b = 0i32;

    for &p in &pos.board {
        if p == EMPTY { continue; }
        let k = piece_kind(p);
        if k == 6 { continue; }
        let v = PIECE_VALUES[k as usize];
        if is_white(p) {
            white_mat += v;
            if k == 3 { white_b += 1; }
        } else {
            black_mat += v;
            if k == 3 { black_b += 1; }
        }
    }

    let endgame = white_mat + black_mat <= 2600;
    let mut positional = 0i32;
    for (i, &p) in pos.board.iter().enumerate() {
        if p == EMPTY { continue; }
        let w = is_white(p);
        let r = i / 8;
        let c = i % 8;
        let idx = if w { r * 8 + c } else { (7 - r) * 8 + c };
        let bonus = match piece_kind(p) {
            1 => PST_PAWN[idx],
            2 => PST_KNIGHT[idx],
            3 => PST_BISHOP[idx],
            4 => PST_ROOK[idx],
            5 => PST_QUEEN[idx],
            6 => if endgame { PST_KING_END[idx] } else { PST_KING_MID[idx] },
            _ => 0,
        };
        if w { positional += bonus; } else { positional -= bonus; }
    }
    let _ = ply;
    let bishop_pair = (if white_b >= 2 { 30 } else { 0 }) - (if black_b >= 2 { 30 } else { 0 });
    white_mat - black_mat + positional + bishop_pair
}

fn eval_side(pos: &Position, ply: i32) -> i32 {
    let w = evaluate_white_cp(pos, ply);
    if pos.white_turn { w } else { -w }
}

fn move_order_score(mv: &ChessMove) -> i32 {
    let mut s = 0i32;
    if mv.promotion != 0 {
        s += 900 + match mv.promotion { b'Q' => 900, b'R' => 500, b'B' => 330, _ => 320 };
    }
    if mv.captured != EMPTY {
        s += 10 * PIECE_VALUES[piece_kind(mv.captured) as usize]
            - PIECE_VALUES[piece_kind(mv.piece) as usize]
            + 500;
    }
    if mv.is_castle != 0 { s += 60; }
    s
}

fn quiescence(pos: &Position, mut alpha: i32, beta: i32, q_left: i32, ply: i32, deadline: i64) -> i32 {
    let stand = eval_side(pos, ply);
    if stand >= beta { return beta; }
    if stand > alpha { alpha = stand; }
    if q_left <= 0 || now_ms() >= deadline { return stand; }

    let mut moves: Vec<ChessMove> = all_legal_moves(pos)
        .into_iter()
        .filter(|m| m.captured != EMPTY || m.promotion != 0)
        .collect();
    if moves.is_empty() { return stand; }
    moves.sort_by(|a, b| move_order_score(b).cmp(&move_order_score(a)));

    for mv in moves {
        let next = apply_move_fast(pos, &mv);
        let sc = -quiescence(&next, -beta, -alpha, q_left - 1, ply + 1, deadline);
        if sc >= beta { return beta; }
        if sc > alpha { alpha = sc; }
    }
    alpha
}

fn negamax(pos: &Position, depth: i32, mut alpha: i32, beta: i32, ply: i32, use_q: bool, deadline: i64) -> i32 {
    let legal = all_legal_moves(pos);
    if legal.is_empty() {
        return if is_in_check(&pos.board, pos.white_turn) { -(10000 - ply * 10) } else { 0 };
    }
    if pos.halfmove_clock >= 100 { return 0; }
    if depth <= 0 || now_ms() >= deadline {
        return if use_q { quiescence(pos, alpha, beta, 2, ply, deadline) } else { eval_side(pos, ply) };
    }
    let mut ordered = legal;
    ordered.sort_by(|a, b| move_order_score(b).cmp(&move_order_score(a)));
    let mut best = -30000;
    for mv in ordered {
        let next = apply_move_fast(pos, &mv);
        let sc = -negamax(&next, depth - 1, -beta, -alpha, ply + 1, use_q, deadline);
        if sc > best { best = sc; }
        if sc > alpha { alpha = sc; }
        if alpha >= beta { break; }
    }
    best
}

fn pseudo_jitter(seed: u64, amp: i32) -> i32 {
    if amp <= 0 { return 0; }
    let x = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    let u = ((x >> 33) % (amp as u64 * 2 + 1)) as i32;
    u - amp
}

/// Strictly bounded <= `max_budget_ms` (always call with <= 14 ms inside Wasm callbacks!).
pub fn choose_ai_move(pos: &Position, difficulty: AiDifficulty, max_budget_ms: i64) -> Option<ChessMove> {
    let mut legal = all_legal_moves(pos);
    if legal.is_empty() { return None; }
    if legal.len() == 1 { return Some(legal.remove(0)); }

    let seed = (now_ms() as u64) ^ pos.position_hash();

    if matches!(difficulty, AiDifficulty::Hard | AiDifficulty::Master) && pos.fullmove_number <= 6 {
        let key = format!("{} {}", pos.placement_fen(), if pos.white_turn { 'w' } else { 'b' });
        for &(k, uci) in OPENING_BOOK {
            if k == key {
                if let Some(m) = legal.iter().find(|m| format!("{}{}", sq_name(m.from_idx), sq_name(m.to_idx)) == uci) {
                    return Some(m.clone());
                }
            }
        }
    }

    if difficulty == AiDifficulty::Easy && (seed % 100) < 42 {
        let idx = (seed as usize) % legal.len();
        return Some(legal.remove(idx));
    }

    let (max_depth, noise_cp, use_q) = match difficulty {
        AiDifficulty::Easy => (1, 240, false),
        AiDifficulty::Medium => (1, 80, false),
        AiDifficulty::Hard => (2, 0, true),
        AiDifficulty::Master => (3, 0, true),
    };

    let budget = max_budget_ms.clamp(2, 14);
    let deadline = now_ms() + budget;
    legal.sort_by(|a, b| move_order_score(b).cmp(&move_order_score(a)));
    let mut chosen = legal[0].clone();

    for d in 1..=max_depth {
        if d > 1 && now_ms() >= deadline { break; }
        let mut iter_best = legal[0].clone();
        let mut iter_score = -30000;
        let mut aborted = false;

        for (i, mv) in legal.iter().enumerate() {
            if d > 1 && i > 0 && now_ms() >= deadline {
                aborted = true;
                break;
            }
            let next = apply_move_fast(pos, mv);
            let raw = -negamax(&next, d - 1, -30000, 30000, 1, use_q, deadline);
            let sc = raw + pseudo_jitter(seed.wrapping_add(i as u64 * 31), noise_cp);
            if sc > iter_score {
                iter_score = sc;
                iter_best = mv.clone();
            }
        }
        if !aborted || iter_score >= 9500 {
            chosen = iter_best;
        }
        if aborted { break; }
    }
    Some(chosen)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum MoveGrade {
    Book,
    Best,
    Good,
    Inaccuracy,
    Mistake,
    Blunder,
}

impl MoveGrade {
    pub fn label(self) -> &'static str {
        match self {
            MoveGrade::Book => "BOOK",
            MoveGrade::Best => "BEST",
            MoveGrade::Good => "GOOD",
            MoveGrade::Inaccuracy => "INACCURACY",
            MoveGrade::Mistake => "MISTAKE",
            MoveGrade::Blunder => "BLUNDER",
        }
    }
}

#[derive(Clone)]
pub struct AnalyzedPly {
    pub ply: usize,
    pub san: String,
    pub is_white: bool,
    pub eval_white_cp: i32,
    pub cp_loss: i32,
    pub grade: MoveGrade,
    pub best_san: String,
}

pub struct PostGameAnalyzer {
    pub moves: Vec<(usize, usize, u8)>, // (from_idx, to_idx, promo)
    pub pos: Position,
    pub next_idx: usize,
    pub results: Vec<AnalyzedPly>,
    pub white_cpls: Vec<i32>,
    pub black_cpls: Vec<i32>,
}

impl PostGameAnalyzer {
    pub fn new(moves: Vec<(usize, usize, u8)>) -> Self {
        Self {
            moves,
            pos: Position::initial(),
            next_idx: 0,
            results: Vec::new(),
            white_cpls: Vec::new(),
            black_cpls: Vec::new(),
        }
    }

    pub fn is_done(&self) -> bool {
        self.next_idx >= self.moves.len()
    }

    /// Processes as many plies as fit within `max_budget_ms` (<= 14 ms) so we never hit the Wasm watchdog.
    pub fn step(&mut self, max_budget_ms: i64) {
        let deadline = now_ms() + max_budget_ms.clamp(2, 14);
        while self.next_idx < self.moves.len() {
            if !self.results.is_empty() && now_ms() >= deadline {
                break;
            }
            let (fi, ti, promo) = self.moves[self.next_idx];
            let legal = all_legal_moves(&self.pos);
            let Some(actual_mv) = legal
                .iter()
                .find(|m| m.from_idx == fi && m.to_idx == ti && (promo == 0 || m.promotion == promo))
                .cloned()
            else {
                self.next_idx += 1;
                continue;
            };

            let mut ordered = legal.clone();
            ordered.sort_by(|a, b| move_order_score(b).cmp(&move_order_score(a)));
            let mut best_score = -30000;
            let mut best_mv = actual_mv.clone();
            for cand in ordered.iter().take(10) {
                let next = apply_move_fast(&self.pos, cand);
                let sc = -eval_side(&next, 1);
                if sc > best_score {
                    best_score = sc;
                    best_mv = cand.clone();
                }
            }

            let is_w = self.pos.white_turn;
            let (_, best_san, _) = apply_move_with_san(&self.pos, &best_mv, &legal);
            let (next_pos, actual_san, next_outcome) = apply_move_with_san(&self.pos, &actual_mv, &legal);
            let delivered_mate = matches!(next_outcome, Outcome::CheckmateWhite | Outcome::CheckmateBlack);
            let eval_white = evaluate_white_cp(&next_pos, 1).clamp(-9999, 9999);
            let actual_score = if delivered_mate { 10000 } else { -eval_side(&next_pos, 1) };
            let cp_loss = if delivered_mate || actual_san == best_san {
                0
            } else {
                (best_score - actual_score).clamp(0, 900)
            };
            let ply = self.next_idx + 1;
            let grade = if delivered_mate {
                MoveGrade::Best
            } else if ply <= 6 && cp_loss <= 25 {
                MoveGrade::Book
            } else if actual_san == best_san || cp_loss <= 18 {
                MoveGrade::Best
            } else if cp_loss <= 60 {
                MoveGrade::Good
            } else if cp_loss <= 140 {
                MoveGrade::Inaccuracy
            } else if cp_loss <= 280 {
                MoveGrade::Mistake
            } else {
                MoveGrade::Blunder
            };

            if is_w { self.white_cpls.push(cp_loss); } else { self.black_cpls.push(cp_loss); }
            self.results.push(AnalyzedPly {
                ply,
                san: actual_san,
                is_white: is_w,
                eval_white_cp: eval_white,
                cp_loss,
                grade,
                best_san,
            });
            self.pos = next_pos;
            self.next_idx += 1;
        }
    }

    pub fn accuracy_pct(cpls: &[i32]) -> f64 {
        if cpls.is_empty() { return 100.0; }
        let sum: i32 = cpls.iter().sum();
        let avg = (sum as f64) / (cpls.len() as f64);
        (100.0 * (-0.0042 * avg).exp()).clamp(5.0, 100.0)
    }

    pub fn count_grade(&self, is_white: bool, grade: MoveGrade) -> usize {
        self.results.iter().filter(|r| r.is_white == is_white && r.grade == grade).count()
    }
}
