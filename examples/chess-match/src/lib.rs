use mezon_capp_sdk::{
    cancel_timer, export_capp, json_escape, log_warn, parse_json, schedule_timer, CapClient,
    CapStatus, Capp, CommitBuilder, EventKind, HostMessage, MountConfig, NodeKind, PropId,
    PropList, TokenId, VideoFit, VideoQuality,
};

const CHESS_API_ORIGIN: &str = "https://chess.example.com";
const POLL_TIMER_ID: u32 = 1;
const POLL_INTERVAL_MS: u32 = 1500;

const NODE_ROOT_COL: u32 = 1;
const NODE_AUTH_TEXT: u32 = 2;
const NODE_HEADER_TEXT: u32 = 3;
const NODE_STATUS_TEXT: u32 = 4;
const NODE_BOARD_COL: u32 = 5;
const NODE_ACTION_ROW: u32 = 6;
const NODE_BTN_SYNC: u32 = 7;
const NODE_BTN_SHARE: u32 = 8;
const NODE_BTN_RESIGN: u32 = 9;
const NODE_BTN_REMATCH: u32 = 10;
const NODE_VOICE_COL: u32 = 11;
const NODE_VOICE_STATUS: u32 = 12;
const NODE_VOICE_BTNS: u32 = 13;
const NODE_VIDEO_ROW: u32 = 14;
const NODE_ROW_BASE: u32 = 20;
const NODE_SQ_BASE: u32 = 100; // 100..163

const H_SQUARE_BASE: u32 = 100; // 100..163
const H_SYNC: u32 = 200;
const H_SHARE: u32 = 201;
const H_RESIGN: u32 = 202;
const H_REMATCH: u32 = 203;
const H_VOICE_JOIN: u32 = 210;
const H_VOICE_LEAVE: u32 = 211;
const H_VOICE_MIC: u32 = 212;
const H_VOICE_CAM: u32 = 213;
const H_VOICE_SCREEN: u32 = 214;

const FILES: [u8; 8] = [b'a', b'b', b'c', b'd', b'e', b'f', b'g', b'h'];
const KNIGHT_OFFSETS: [(i32, i32); 8] = [
    (-2, -1), (-2, 1), (-1, -2), (-1, 2), (1, -2), (1, 2), (2, -1), (2, 1),
];
const BISHOP_DIRS: [(i32, i32); 4] = [(-1, -1), (-1, 1), (1, -1), (1, 1)];
const ROOK_DIRS: [(i32, i32); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];
const KING_OFFSETS: [(i32, i32); 8] = [
    (-1, -1), (-1, 1), (1, -1), (1, 1), (-1, 0), (1, 0), (0, -1), (0, 1),
];

#[derive(Clone, Copy, PartialEq, Eq)]
struct CastlingRights {
    w_k: bool,
    w_q: bool,
    b_k: bool,
    b_q: bool,
}

impl Default for CastlingRights {
    fn default() -> Self {
        Self {
            w_k: true,
            w_q: true,
            b_k: true,
            b_q: true,
        }
    }
}

#[derive(Clone)]
struct ChessMove {
    from_idx: usize,
    to_idx: usize,
    piece: String,
    is_en_passant: bool,
    is_castle: u8, // 0=none, 1=kingside, 2=queenside
}

#[derive(Clone)]
struct RemoteTrack {
    track_id: String,
    is_screen: bool,
}

#[derive(Clone)]
enum PendingAction {
    GetState,
    Move { from: String, to: String, expected_seq: u32 },
    Resign,
    Rematch,
}

fn sq_name(idx: usize) -> String {
    let rank = 8 - (idx / 8);
    let file = FILES[idx % 8] as char;
    format!("{file}{rank}")
}

fn sq_index(name: &str) -> Option<usize> {
    let b = name.as_bytes();
    if b.len() != 2 {
        return None;
    }
    let f = match b[0] {
        b'a'..=b'h' => (b[0] - b'a') as usize,
        _ => return None,
    };
    let r = match b[1] {
        b'1'..=b'8' => (b[1] - b'0') as usize,
        _ => return None,
    };
    Some((8 - r) * 8 + f)
}

fn piece_color(p: &str) -> Option<&'static str> {
    let b = p.as_bytes();
    if b.len() < 2 {
        return None;
    }
    match b[0] {
        b'w' => Some("white"),
        b'b' => Some("black"),
        _ => None,
    }
}

fn piece_type(p: &str) -> Option<u8> {
    let b = p.as_bytes();
    if b.len() < 2 {
        return None;
    }
    match b[1] {
        b'P' | b'N' | b'B' | b'R' | b'Q' | b'K' => Some(b[1]),
        _ => None,
    }
}

fn opposite_color(c: &str) -> &'static str {
    if c == "white" { "black" } else { "white" }
}

fn cap_color(c: &str) -> &'static str {
    if c == "white" { "White" } else { "Black" }
}

fn piece_symbol(p: &str) -> &'static str {
    match p {
        "wK" => "\u{2654}",
        "wQ" => "\u{2655}",
        "wR" => "\u{2656}",
        "wB" => "\u{2657}",
        "wN" => "\u{2658}",
        "wP" => "\u{2659}",
        "bK" => "\u{265A}",
        "bQ" => "\u{265B}",
        "bR" => "\u{265C}",
        "bB" => "\u{265D}",
        "bN" => "\u{265E}",
        "bP" => "\u{265F}",
        _ => "",
    }
}

fn in_bounds(r: i32, c: i32) -> bool {
    (0..8).contains(&r) && (0..8).contains(&c)
}

fn initial_board() -> Vec<String> {
    let mut b = vec![String::new(); 64];
    let back_white = ["wR", "wN", "wB", "wQ", "wK", "wB", "wN", "wR"];
    let back_black = ["bR", "bN", "bB", "bQ", "bK", "bB", "bN", "bR"];
    for c in 0..8 {
        b[c] = back_black[c].to_owned();
        b[8 + c] = "bP".to_owned();
        b[48 + c] = "wP".to_owned();
        b[56 + c] = back_white[c].to_owned();
    }
    b
}

fn is_square_attacked(board: &[String], target_idx: usize, by_color: &str) -> bool {
    let tr = (target_idx / 8) as i32;
    let tc = (target_idx % 8) as i32;
    let prefix = if by_color == "white" { 'w' } else { 'b' };

    let pawn_src_row = if by_color == "white" { tr + 1 } else { tr - 1 };
    let enemy_pawn = format!("{prefix}P");
    for dc in [-1, 1] {
        let pc = tc + dc;
        if in_bounds(pawn_src_row, pc) && board[(pawn_src_row * 8 + pc) as usize] == enemy_pawn {
            return true;
        }
    }

    let enemy_knight = format!("{prefix}N");
    for (dr, dc) in KNIGHT_OFFSETS {
        let (nr, nc) = (tr + dr, tc + dc);
        if in_bounds(nr, nc) && board[(nr * 8 + nc) as usize] == enemy_knight {
            return true;
        }
    }

    let enemy_bishop = format!("{prefix}B");
    let enemy_queen = format!("{prefix}Q");
    for (dr, dc) in BISHOP_DIRS {
        let (mut r, mut c) = (tr + dr, tc + dc);
        while in_bounds(r, c) {
            let p = &board[(r * 8 + c) as usize];
            if !p.is_empty() {
                if p == &enemy_bishop || p == &enemy_queen {
                    return true;
                }
                break;
            }
            r += dr;
            c += dc;
        }
    }

    let enemy_rook = format!("{prefix}R");
    for (dr, dc) in ROOK_DIRS {
        let (mut r, mut c) = (tr + dr, tc + dc);
        while in_bounds(r, c) {
            let p = &board[(r * 8 + c) as usize];
            if !p.is_empty() {
                if p == &enemy_rook || p == &enemy_queen {
                    return true;
                }
                break;
            }
            r += dr;
            c += dc;
        }
    }

    let enemy_king = format!("{prefix}K");
    for (dr, dc) in KING_OFFSETS {
        let (nr, nc) = (tr + dr, tc + dc);
        if in_bounds(nr, nc) && board[(nr * 8 + nc) as usize] == enemy_king {
            return true;
        }
    }
    false
}

fn is_in_check(board: &[String], color: &str) -> bool {
    let target = if color == "white" { "wK" } else { "bK" };
    let Some(kidx) = board.iter().position(|p| p == target) else {
        return false;
    };
    is_square_attacked(board, kidx, opposite_color(color))
}

fn apply_move_to_board(board: &[String], mv: &ChessMove) -> Vec<String> {
    let mut next = board.to_vec();
    let color = piece_color(&mv.piece).unwrap_or("white");
    next[mv.from_idx].clear();
    if mv.is_en_passant {
        let from_row = mv.from_idx / 8;
        let to_col = mv.to_idx % 8;
        next[from_row * 8 + to_col].clear();
    }
    if mv.is_castle == 1 {
        let home_row = if color == "white" { 7 } else { 0 };
        next[home_row * 8 + 5] = next[home_row * 8 + 7].clone();
        next[home_row * 8 + 7].clear();
    } else if mv.is_castle == 2 {
        let home_row = if color == "white" { 7 } else { 0 };
        next[home_row * 8 + 3] = next[home_row * 8].clone();
        next[home_row * 8].clear();
    }
    next[mv.to_idx] = mv.piece.clone();
    next
}

fn legal_moves_from(
    board: &[String],
    turn: &str,
    castling: CastlingRights,
    en_passant: Option<&str>,
    from_idx: usize,
) -> Vec<ChessMove> {
    let piece = &board[from_idx];
    let Some(color) = piece_color(piece) else { return Vec::new(); };
    let Some(pt) = piece_type(piece) else { return Vec::new(); };
    if color != turn {
        return Vec::new();
    }
    let enemy = opposite_color(color);
    let row = (from_idx / 8) as i32;
    let col = (from_idx % 8) as i32;
    let mut pseudo = Vec::new();

    match pt {
        b'P' => {
            let dir = if color == "white" { -1 } else { 1 };
            let start_row = if color == "white" { 6 } else { 1 };
            let one_row = row + dir;
            if in_bounds(one_row, col) {
                let one_idx = (one_row * 8 + col) as usize;
                if board[one_idx].is_empty() {
                    pseudo.push(ChessMove {
                        from_idx,
                        to_idx: one_idx,
                        piece: piece.clone(),
                        is_en_passant: false,
                        is_castle: 0,
                    });
                    if row == start_row {
                        let two_row = row + 2 * dir;
                        let two_idx = (two_row * 8 + col) as usize;
                        if in_bounds(two_row, col) && board[two_idx].is_empty() {
                            pseudo.push(ChessMove {
                                from_idx,
                                to_idx: two_idx,
                                piece: piece.clone(),
                                is_en_passant: false,
                                is_castle: 0,
                            });
                        }
                    }
                }
            }
            for dc in [-1, 1] {
                let (cr, cc) = (row + dir, col + dc);
                if !in_bounds(cr, cc) {
                    continue;
                }
                let cap_idx = (cr * 8 + cc) as usize;
                let target = &board[cap_idx];
                if !target.is_empty() && piece_color(target) == Some(enemy) {
                    pseudo.push(ChessMove {
                        from_idx,
                        to_idx: cap_idx,
                        piece: piece.clone(),
                        is_en_passant: false,
                        is_castle: 0,
                    });
                } else if let Some(ep) = en_passant {
                    if target.is_empty() && sq_name(cap_idx) == ep {
                        let ep_pawn_idx = (row * 8 + cc) as usize;
                        let enemy_pawn = if enemy == "white" { "wP" } else { "bP" };
                        if board[ep_pawn_idx] == enemy_pawn {
                            pseudo.push(ChessMove {
                                from_idx,
                                to_idx: cap_idx,
                                piece: piece.clone(),
                                is_en_passant: true,
                                is_castle: 0,
                            });
                        }
                    }
                }
            }
        }
        b'N' | b'K' => {
            let offsets: &[(i32, i32)] = if pt == b'N' { &KNIGHT_OFFSETS } else { &KING_OFFSETS };
            for &(dr, dc) in offsets {
                let (nr, nc) = (row + dr, col + dc);
                if !in_bounds(nr, nc) {
                    continue;
                }
                let to_idx = (nr * 8 + nc) as usize;
                if piece_color(&board[to_idx]) == Some(color) {
                    continue;
                }
                pseudo.push(ChessMove {
                    from_idx,
                    to_idx,
                    piece: piece.clone(),
                    is_en_passant: false,
                    is_castle: 0,
                });
            }
            if pt == b'K' {
                if color == "white" && from_idx == 60 {
                    if castling.w_k
                        && board[63] == "wR"
                        && board[61].is_empty()
                        && board[62].is_empty()
                        && !is_square_attacked(board, 60, "black")
                        && !is_square_attacked(board, 61, "black")
                        && !is_square_attacked(board, 62, "black")
                    {
                        pseudo.push(ChessMove {
                            from_idx: 60, to_idx: 62, piece: piece.clone(), is_en_passant: false, is_castle: 1,
                        });
                    }
                    if castling.w_q
                        && board[56] == "wR"
                        && board[59].is_empty()
                        && board[58].is_empty()
                        && board[57].is_empty()
                        && !is_square_attacked(board, 60, "black")
                        && !is_square_attacked(board, 59, "black")
                        && !is_square_attacked(board, 58, "black")
                    {
                        pseudo.push(ChessMove {
                            from_idx: 60, to_idx: 58, piece: piece.clone(), is_en_passant: false, is_castle: 2,
                        });
                    }
                } else if color == "black" && from_idx == 4 {
                    if castling.b_k
                        && board[7] == "bR"
                        && board[5].is_empty()
                        && board[6].is_empty()
                        && !is_square_attacked(board, 4, "white")
                        && !is_square_attacked(board, 5, "white")
                        && !is_square_attacked(board, 6, "white")
                    {
                        pseudo.push(ChessMove {
                            from_idx: 4, to_idx: 6, piece: piece.clone(), is_en_passant: false, is_castle: 1,
                        });
                    }
                    if castling.b_q
                        && board[0] == "bR"
                        && board[3].is_empty()
                        && board[2].is_empty()
                        && board[1].is_empty()
                        && !is_square_attacked(board, 4, "white")
                        && !is_square_attacked(board, 3, "white")
                        && !is_square_attacked(board, 2, "white")
                    {
                        pseudo.push(ChessMove {
                            from_idx: 4, to_idx: 2, piece: piece.clone(), is_en_passant: false, is_castle: 2,
                        });
                    }
                }
            }
        }
        _ => {
            let dirs: &[(i32, i32)] = match pt {
                b'B' => &BISHOP_DIRS,
                b'R' => &ROOK_DIRS,
                _ => &KING_OFFSETS,
            };
            for &(dr, dc) in dirs {
                let (mut nr, mut nc) = (row + dr, col + dc);
                while in_bounds(nr, nc) {
                    let to_idx = (nr * 8 + nc) as usize;
                    let target = &board[to_idx];
                    if target.is_empty() {
                        pseudo.push(ChessMove {
                            from_idx, to_idx, piece: piece.clone(), is_en_passant: false, is_castle: 0,
                        });
                    } else {
                        if piece_color(target) == Some(enemy) {
                            pseudo.push(ChessMove {
                                from_idx, to_idx, piece: piece.clone(), is_en_passant: false, is_castle: 0,
                            });
                        }
                        break;
                    }
                    nr += dr;
                    nc += dc;
                }
            }
        }
    }

    pseudo
        .into_iter()
        .filter(|mv| !is_in_check(&apply_move_to_board(board, mv), color))
        .collect()
}

struct ChessMatchApp {
    commit_seq: u32,
    ack_event_seq: u32,
    caps: CapClient,
    channel_id: String,
    display_name: String,
    username: String,
    can_post_card: bool,
    has_remote_video: bool,
    has_voice_room: bool,

    // Auth / network state
    access_token: String,
    host_session_req_id: u32,
    login_req_id: u32,
    game_req_id: u32,
    pending_action: Option<PendingAction>,
    refreshing_auth: bool,
    refreshed_for_pending: bool,
    game_req_in_flight: bool,

    // Game state
    seq: u32,
    turn: String,
    your_color: String,
    last_move: Option<String>,
    outcome: String,
    winner: Option<String>,
    board: Vec<String>,
    castling: CastlingRights,
    en_passant: Option<String>,
    voice_room_key: String,
    selected_idx: Option<usize>,
    legal_targets: Vec<usize>,
    status_override: Option<String>,

    // Voice & remote video
    remote_video_sub_id: u32,
    voice_sub_id: u32,
    voice_action_req_id: u32,
    voice_connected: bool,
    voice_participant_count: usize,
    voice_mic_on: bool,
    voice_cam_on: bool,
    voice_screen_on: bool,
    voice_btn_ids: Vec<u32>,
    remote_tracks: Vec<RemoteTrack>,
    video_node_ids: Vec<u32>,
    next_dyn_node_id: u32,
}

impl Default for ChessMatchApp {
    fn default() -> Self {
        Self {
            commit_seq: 0,
            ack_event_seq: 0,
            caps: CapClient::new(),
            channel_id: "default".to_owned(),
            display_name: "Player".to_owned(),
            username: "player".to_owned(),
            can_post_card: false,
            has_remote_video: false,
            has_voice_room: false,
            access_token: String::new(),
            host_session_req_id: 0,
            login_req_id: 0,
            game_req_id: 0,
            pending_action: None,
            refreshing_auth: false,
            refreshed_for_pending: false,
            game_req_in_flight: false,
            seq: 1,
            turn: "white".to_owned(),
            your_color: "spectator".to_owned(),
            last_move: None,
            outcome: "playing".to_owned(),
            winner: None,
            board: initial_board(),
            castling: CastlingRights::default(),
            en_passant: None,
            voice_room_key: String::new(),
            selected_idx: None,
            legal_targets: Vec::new(),
            status_override: None,
            remote_video_sub_id: 0,
            voice_sub_id: 0,
            voice_action_req_id: 0,
            voice_connected: false,
            voice_participant_count: 0,
            voice_mic_on: false,
            voice_cam_on: false,
            voice_screen_on: false,
            voice_btn_ids: Vec::new(),
            remote_tracks: Vec::new(),
            video_node_ids: Vec::new(),
            next_dyn_node_id: 500,
        }
    }
}

impl ChessMatchApp {
    fn next_commit(&mut self) -> CommitBuilder {
        self.commit_seq += 1;
        CommitBuilder::new(self.commit_seq, self.ack_event_seq)
    }

    fn alloc_dyn_node(&mut self) -> u32 {
        let id = self.next_dyn_node_id;
        self.next_dyn_node_id += 1;
        id
    }

    fn auth_label(&self) -> String {
        format!("Signed in: {} (@{})", self.display_name, self.username)
    }

    fn header_label(&self) -> String {
        format!("Seq {} | Turn: {} | You: {}", self.seq, self.turn, self.your_color)
    }

    fn outcome_banner(&self) -> Option<String> {
        match self.outcome.as_str() {
            "checkmate" => {
                let w = self.winner.as_deref().unwrap_or("white");
                Some(format!("CHECKMATE — {} wins!", cap_color(w)))
            }
            "resigned" => {
                let w = self.winner.as_deref().unwrap_or("white");
                Some(format!("RESIGNED — {} wins!", cap_color(w)))
            }
            "stalemate" => Some("STALEMATE — Draw".to_owned()),
            "draw_insufficient" => Some("DRAW — Insufficient material".to_owned()),
            "draw_50move" => Some("DRAW — 50-move rule".to_owned()),
            _ => None,
        }
    }

    fn effective_status(&self) -> String {
        if let Some(ref ov) = self.status_override {
            return ov.clone();
        }
        if let Some(banner) = self.outcome_banner() {
            return banner;
        }
        if self.your_color == "spectator" {
            format!("Spectating — {} to move", self.turn)
        } else if self.turn == self.your_color {
            "Your turn".to_owned()
        } else {
            format!("Waiting for {}", cap_color(&self.turn))
        }
    }

    fn square_label(&self, idx: usize) -> String {
        let sym = piece_symbol(&self.board[idx]);
        if self.selected_idx == Some(idx) {
            if sym.is_empty() {
                "[]".to_owned()
            } else {
                format!("[{sym}]")
            }
        } else if sym.is_empty() && self.legal_targets.contains(&idx) {
            "\u{2022}".to_owned()
        } else {
            sym.to_owned()
        }
    }

    fn push_game_ui(&mut self) {
        let auth = self.auth_label();
        let header = self.header_label();
        let status = self.effective_status();
        let mut c = self.next_commit();
        c.set_text(NODE_AUTH_TEXT, &auth, 0)
            .set_text(NODE_HEADER_TEXT, &header, 0)
            .set_text(NODE_STATUS_TEXT, &status, 0);
        for idx in 0..64 {
            let lbl = self.square_label(idx);
            c.patch_props(NODE_SQ_BASE + idx as u32, PropList::new().label(lbl));
        }
        c.send();
    }

    fn push_voice_ui(&mut self) {
        let status = if self.voice_connected {
            format!("Voice: Connected ({} in room)", self.voice_participant_count)
        } else {
            "Voice: Disconnected".to_owned()
        };
        let old_btns = std::mem::take(&mut self.voice_btn_ids);
        let mut c = self.next_commit();
        c.set_text(NODE_VOICE_STATUS, &status, 0);
        for bid in old_btns {
            c.destroy_subtree(bid);
        }
        if !self.voice_connected {
            let join_id = self.alloc_dyn_node();
            c.create_node(join_id, NodeKind::Button, NODE_VOICE_BTNS, 0)
                .patch_props(
                    join_id,
                    PropList::new()
                        .label("Join Voice")
                        .str(PropId::AccessibilityLabel, "Join Voice")
                        .variant("secondary"),
                )
                .bind_handler(join_id, EventKind::Press, H_VOICE_JOIN);
            self.voice_btn_ids.push(join_id);
        } else {
            let mic_lbl = if self.voice_mic_on { "Mic: On" } else { "Mic: Off" };
            let cam_lbl = if self.voice_cam_on { "Cam: On" } else { "Cam: Off" };
            let scr_lbl = if self.voice_screen_on { "Stop Screen" } else { "Share Screen" };
            let specs = [
                (mic_lbl, H_VOICE_MIC),
                (cam_lbl, H_VOICE_CAM),
                (scr_lbl, H_VOICE_SCREEN),
                ("Leave Voice", H_VOICE_LEAVE),
            ];
            for (i, (lbl, hid)) in specs.iter().enumerate() {
                let bid = self.alloc_dyn_node();
                c.create_node(bid, NodeKind::Button, NODE_VOICE_BTNS, i as u32)
                    .patch_props(
                        bid,
                        PropList::new()
                            .label(*lbl)
                            .str(PropId::AccessibilityLabel, *lbl)
                            .variant("secondary"),
                    )
                    .bind_handler(bid, EventKind::Press, *hid);
                self.voice_btn_ids.push(bid);
            }
        }
        c.send();
    }

    fn push_video_ui(&mut self) {
        if self.video_node_ids.is_empty() && self.remote_tracks.is_empty() {
            return;
        }
        let old_ids = std::mem::take(&mut self.video_node_ids);
        let tracks = self.remote_tracks.clone();
        let mut c = self.next_commit();
        for nid in old_ids {
            c.destroy_subtree(nid);
        }
        for (i, t) in tracks.iter().enumerate() {
            let nid = self.alloc_dyn_node();
            let fit = if t.is_screen {
                VideoFit::Contain as i32
            } else {
                VideoFit::Cover as i32
            };
            c.create_node(nid, NodeKind::VideoTile, NODE_VIDEO_ROW, i as u32)
                .patch_props(
                    nid,
                    PropList::new()
                        .str(PropId::TrackId, &t.track_id)
                        .i32(PropId::VideoFit, fit)
                        .bool(PropId::Mirror, false)
                        .i32(PropId::VideoQuality, VideoQuality::High as i32)
                        .width_dp(240.0)
                        .height_dp(135.0),
                );
            self.video_node_ids.push(nid);
        }
        c.send();
    }

    fn dispatch_action(&mut self, action: PendingAction, reset_refresh_flag: bool) {
        if self.access_token.is_empty() {
            self.pending_action = Some(action);
            if !self.refreshing_auth {
                self.refreshing_auth = true;
                self.host_session_req_id = self.caps.auth_get_host_session(false);
            }
            return;
        }
        if reset_refresh_flag {
            self.refreshed_for_pending = false;
        }
        self.pending_action = Some(action.clone());
        self.game_req_in_flight = true;
        let bearer = format!("Bearer {}", self.access_token);
        let base = format!("{CHESS_API_ORIGIN}/v1/games/{}", self.channel_id);
        match action {
            PendingAction::GetState => {
                self.game_req_id = self.caps.net_fetch(&base, "GET", &[("Authorization", &bearer)], None);
            }
            PendingAction::Move { from, to, expected_seq } => {
                let body = format!(
                    r#"{{"from":{},"to":{},"expectedSeq":{},"promotion":"Q"}}"#,
                    json_escape(&from),
                    json_escape(&to),
                    expected_seq
                );
                let url = format!("{base}/move");
                self.game_req_id = self.caps.net_fetch(
                    &url,
                    "POST",
                    &[("Authorization", &bearer), ("content-type", "application/json")],
                    Some(&body),
                );
            }
            PendingAction::Resign => {
                let url = format!("{base}/resign");
                self.game_req_id = self.caps.net_fetch(
                    &url,
                    "POST",
                    &[("Authorization", &bearer), ("content-type", "application/json")],
                    Some("{}"),
                );
            }
            PendingAction::Rematch => {
                let url = format!("{base}/rematch");
                self.game_req_id = self.caps.net_fetch(
                    &url,
                    "POST",
                    &[("Authorization", &bearer), ("content-type", "application/json")],
                    Some("{}"),
                );
            }
        }
    }

    fn apply_game_state_json(&mut self, body: &str) {
        let Some(val) = parse_json(body) else { return; };
        if let Some(seq) = val.get("seq").and_then(|v| v.as_u64()) {
            self.seq = seq as u32;
        }
        if let Some(t) = val.get("turn").and_then(|v| v.as_str()) {
            self.turn = t.to_owned();
        }
        if let Some(c) = val.get("yourColor").and_then(|v| v.as_str()) {
            self.your_color = c.to_owned();
        }
        self.last_move = match val.get("lastMove") {
            Some(v) if v.is_null() => None,
            Some(v) => v.as_str().map(str::to_owned),
            None => None,
        };
        self.outcome = val
            .get("outcome")
            .and_then(|v| v.as_str())
            .unwrap_or("playing")
            .to_owned();
        self.winner = match val.get("winner") {
            Some(v) if v.is_null() => None,
            Some(v) => v.as_str().map(str::to_owned),
            None => None,
        };
        if let Some(arr) = val.get("board").and_then(|v| v.as_array()) {
            if arr.len() == 64 {
                self.board = arr
                    .iter()
                    .map(|item| item.as_str().unwrap_or("").to_owned())
                    .collect();
            }
        }
        self.castling = if let Some(cast) = val.get("castling") {
            CastlingRights {
                w_k: cast.get("wK").and_then(|v| v.as_bool()).unwrap_or(true),
                w_q: cast.get("wQ").and_then(|v| v.as_bool()).unwrap_or(true),
                b_k: cast.get("bK").and_then(|v| v.as_bool()).unwrap_or(true),
                b_q: cast.get("bQ").and_then(|v| v.as_bool()).unwrap_or(true),
            }
        } else {
            CastlingRights::default()
        };
        self.en_passant = match val.get("enPassant") {
            Some(v) if v.is_null() => None,
            Some(v) => v.as_str().map(str::to_owned),
            None => None,
        };
        if let Some(vk) = val.get("voiceRoomKey").and_then(|v| v.as_str()) {
            if !vk.is_empty() {
                self.voice_room_key = vk.to_owned();
            }
        }
        self.selected_idx = None;
        self.legal_targets.clear();
        self.status_override = None;
        self.push_game_ui();
    }

    fn apply_voice_snapshot_json(&mut self, json_str: &str) {
        let Some(root) = parse_json(json_str) else { return; };
        let snap = root.get("snapshot").unwrap_or(&root);
        let state = snap.get("state").and_then(|v| v.as_str()).unwrap_or("disconnected");
        self.voice_connected = state == "connected";
        self.voice_mic_on = snap.get("localMicEnabled").and_then(|v| v.as_bool()).unwrap_or(false);
        self.voice_cam_on = snap.get("localCameraEnabled").and_then(|v| v.as_bool()).unwrap_or(false);
        self.voice_screen_on = snap.get("localScreenEnabled").and_then(|v| v.as_bool()).unwrap_or(false);
        self.voice_participant_count = snap
            .get("participants")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        self.push_voice_ui();
    }

    fn apply_remote_video_json(&mut self, json_str: &str) {
        let Some(root) = parse_json(json_str) else { return; };
        let snap = root.get("snapshot").unwrap_or(&root);
        let call_active = snap.get("callActive").and_then(|v| v.as_bool()).unwrap_or(false);
        let mut next = Vec::new();
        if call_active {
            if let Some(tracks) = snap.get("tracks").and_then(|v| v.as_array()) {
                for t in tracks {
                    let enabled = t.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
                    let muted = t.get("muted").and_then(|v| v.as_bool()).unwrap_or(false);
                    if enabled && !muted {
                        if let Some(tid) = t.get("trackId").and_then(|v| v.as_str()) {
                            let is_screen = t.get("source").and_then(|v| v.as_str()) == Some("screen");
                            next.push(RemoteTrack {
                                track_id: tid.to_owned(),
                                is_screen,
                            });
                        }
                    }
                }
            }
        }
        self.remote_tracks = next;
        self.push_video_ui();
    }

    fn handle_square_press(&mut self, idx: usize) {
        if self.your_color == "spectator" {
            self.status_override = Some("Spectating live match — moves are disabled".to_owned());
            self.push_game_ui();
            return;
        }
        if self.outcome != "playing" {
            return;
        }
        if self.turn != self.your_color {
            self.status_override = Some(format!("Waiting for {}", cap_color(&self.turn)));
            self.push_game_ui();
            return;
        }

        if let Some(sel_idx) = self.selected_idx {
            if sel_idx == idx {
                self.selected_idx = None;
                self.legal_targets.clear();
                self.status_override = None;
                self.push_game_ui();
                return;
            }
            if self.legal_targets.contains(&idx) {
                let from = sq_name(sel_idx);
                let to = sq_name(idx);
                let expected_seq = self.seq;
                self.selected_idx = None;
                self.legal_targets.clear();
                self.status_override = None;
                self.push_game_ui();
                self.dispatch_action(PendingAction::Move { from, to, expected_seq }, true);
                return;
            }
            // Clicking another illegal destination from selected square shows error and clears selection.
            let from = sq_name(sel_idx);
            let to = sq_name(idx);
            self.selected_idx = None;
            self.legal_targets.clear();
            self.status_override = Some(format!("Illegal move: {from}->{to}"));
            self.push_game_ui();
            return;
        }

        let piece = &self.board[idx];
        if piece.is_empty() || piece_color(piece) != Some(self.your_color.as_str()) {
            return;
        }
        let moves = legal_moves_from(
            &self.board,
            &self.turn,
            self.castling,
            self.en_passant.as_deref(),
            idx,
        );
        if moves.is_empty() {
            self.selected_idx = None;
            self.legal_targets.clear();
            self.status_override = Some(format!("No legal moves from {}", sq_name(idx)));
            self.push_game_ui();
            return;
        }
        self.selected_idx = Some(idx);
        self.legal_targets = moves.into_iter().map(|m| m.to_idx).collect();
        self.status_override = None;
        self.push_game_ui();
    }
}

impl Capp for ChessMatchApp {
    fn mount(&mut self, cfg: &MountConfig) {
        self.channel_id = if cfg.channel_id.is_empty() {
            "default".to_owned()
        } else {
            cfg.channel_id.clone()
        };
        self.display_name = if cfg.display_name.is_empty() {
            "Player".to_owned()
        } else {
            cfg.display_name.clone()
        };
        self.username = self.display_name.to_lowercase();
        self.can_post_card = cfg.supports("chat_card_post");
        self.has_remote_video = cfg.supports("sfu_remote_video");
        self.has_voice_room = cfg.supports("sfu_voice_room");

        let mut c = self.next_commit();
        c.create_node(NODE_ROOT_COL, NodeKind::Column, 0, 0)
            .patch_props(
                NODE_ROOT_COL,
                PropList::new()
                    .gap(TokenId::SpaceSm)
                    .padding(TokenId::SpaceMd)
                    .surface(TokenId::SurfaceCard)
                    .radius(TokenId::RadiusLg)
                    .width_fill(),
            )
            .create_node(NODE_AUTH_TEXT, NodeKind::Text, NODE_ROOT_COL, 0)
            .patch_props(
                NODE_AUTH_TEXT,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextMuted),
            )
            .set_text(NODE_AUTH_TEXT, "Signing in...", 0)
            .create_node(NODE_HEADER_TEXT, NodeKind::Text, NODE_ROOT_COL, 1)
            .patch_props(
                NODE_HEADER_TEXT,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeSubtitle)
                    .tone(TokenId::TextPrimary),
            )
            .set_text(NODE_HEADER_TEXT, &self.header_label(), 0)
            .create_node(NODE_STATUS_TEXT, NodeKind::Text, NODE_ROOT_COL, 2)
            .patch_props(
                NODE_STATUS_TEXT,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeBody)
                    .tone(TokenId::TextSecondary),
            )
            .set_text(NODE_STATUS_TEXT, "Loading match...", 0)
            .create_node(NODE_BOARD_COL, NodeKind::Column, NODE_ROOT_COL, 3)
            .patch_props(NODE_BOARD_COL, PropList::new().gap(TokenId::SpaceXs));

        for r in 0..8 {
            let row_id = NODE_ROW_BASE + r as u32;
            c.create_node(row_id, NodeKind::Row, NODE_BOARD_COL, r as u32)
                .patch_props(row_id, PropList::new().gap(TokenId::SpaceXs));
            for col in 0..8 {
                let idx = r * 8 + col;
                let sq_id = NODE_SQ_BASE + idx as u32;
                let a11y = format!("square-{}", sq_name(idx));
                let sym = piece_symbol(&self.board[idx]);
                c.create_node(sq_id, NodeKind::Button, row_id, col as u32)
                    .patch_props(
                        sq_id,
                        PropList::new()
                            .label(sym)
                            .str(PropId::AccessibilityLabel, a11y)
                            .width_dp(36.0)
                            .height_dp(36.0)
                            .variant(if (r + col) % 2 == 0 { "secondary" } else { "primary" }),
                    )
                    .bind_handler(sq_id, EventKind::Press, H_SQUARE_BASE + idx as u32);
            }
        }

        c.create_node(NODE_ACTION_ROW, NodeKind::Row, NODE_ROOT_COL, 4)
            .patch_props(NODE_ACTION_ROW, PropList::new().gap(TokenId::SpaceSm).width_fill())
            .create_node(NODE_BTN_SYNC, NodeKind::Button, NODE_ACTION_ROW, 0)
            .patch_props(
                NODE_BTN_SYNC,
                PropList::new()
                    .label("Sync Turn")
                    .str(PropId::AccessibilityLabel, "Sync Turn")
                    .variant("secondary"),
            )
            .bind_handler(NODE_BTN_SYNC, EventKind::Press, H_SYNC)
            .create_node(NODE_BTN_SHARE, NodeKind::Button, NODE_ACTION_ROW, 1)
            .patch_props(
                NODE_BTN_SHARE,
                PropList::new()
                    .label("Share Move")
                    .str(PropId::AccessibilityLabel, "Share Move")
                    .variant("primary"),
            )
            .bind_handler(NODE_BTN_SHARE, EventKind::Press, H_SHARE)
            .create_node(NODE_BTN_RESIGN, NodeKind::Button, NODE_ACTION_ROW, 2)
            .patch_props(
                NODE_BTN_RESIGN,
                PropList::new()
                    .label("Resign")
                    .str(PropId::AccessibilityLabel, "Resign")
                    .variant("danger"),
            )
            .bind_handler(NODE_BTN_RESIGN, EventKind::Press, H_RESIGN)
            .create_node(NODE_BTN_REMATCH, NodeKind::Button, NODE_ACTION_ROW, 3)
            .patch_props(
                NODE_BTN_REMATCH,
                PropList::new()
                    .label("Rematch")
                    .str(PropId::AccessibilityLabel, "Rematch")
                    .variant("secondary"),
            )
            .bind_handler(NODE_BTN_REMATCH, EventKind::Press, H_REMATCH)
            .create_node(NODE_VOICE_COL, NodeKind::Column, NODE_ROOT_COL, 5)
            .patch_props(NODE_VOICE_COL, PropList::new().gap(TokenId::SpaceXs).width_fill())
            .create_node(NODE_VOICE_STATUS, NodeKind::Text, NODE_VOICE_COL, 0)
            .patch_props(
                NODE_VOICE_STATUS,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextMuted),
            )
            .set_text(NODE_VOICE_STATUS, "Voice: Disconnected", 0)
            .create_node(NODE_VOICE_BTNS, NodeKind::Row, NODE_VOICE_COL, 1)
            .patch_props(NODE_VOICE_BTNS, PropList::new().gap(TokenId::SpaceXs))
            .create_node(NODE_VIDEO_ROW, NodeKind::Row, NODE_ROOT_COL, 6)
            .patch_props(NODE_VIDEO_ROW, PropList::new().gap(TokenId::SpaceSm));
        c.send();

        self.push_voice_ui();
        let _ = schedule_timer(POLL_TIMER_ID, POLL_INTERVAL_MS, true);

        if self.has_remote_video {
            self.remote_video_sub_id = self.caps.media_subscribe_remote_video();
        }
        if self.has_voice_room {
            self.voice_sub_id = self.caps.media_subscribe_voice_session();
        }

        self.pending_action = Some(PendingAction::GetState);
        self.refreshing_auth = true;
        self.host_session_req_id = self.caps.auth_get_host_session(false);
    }

    fn on_timer(&mut self, timer_id: u32) {
        if timer_id == POLL_TIMER_ID && !self.access_token.is_empty() && !self.game_req_in_flight && !self.refreshing_auth {
            self.dispatch_action(PendingAction::GetState, true);
        }
    }

    fn unmount(&mut self) {
        cancel_timer(POLL_TIMER_ID);
    }

    fn on_message(&mut self, msg: HostMessage) {
        match msg {
            HostMessage::UiEvent(ev) => {
                self.ack_event_seq = ev.event_seq;
                if (H_SQUARE_BASE..H_SQUARE_BASE + 64).contains(&ev.handler_id) {
                    let idx = (ev.handler_id - H_SQUARE_BASE) as usize;
                    self.handle_square_press(idx);
                } else if ev.handler_id == H_SYNC {
                    self.dispatch_action(PendingAction::GetState, true);
                } else if ev.handler_id == H_SHARE {
                    if self.can_post_card {
                        let title = format!("Chess Match (#{})", self.seq);
                        let subtitle = format!(
                            "Turn: {} \u{00b7} {} ({})",
                            self.turn, self.display_name, self.your_color
                        );
                        let body = match (&self.outcome, &self.last_move) {
                            (o, Some(lm)) if o == "checkmate" => {
                                let w = self.winner.as_deref().unwrap_or("white");
                                format!("CHECKMATE \u{2014} {} wins! \u{00b7} Last move: {lm}", cap_color(w))
                            }
                            (_, Some(lm)) => format!("Last move: {lm}"),
                            _ => "Opening position".to_owned(),
                        };
                        let _ = self.caps.chat_post_card(&title, &subtitle, Some(&body), ev.gesture_token);
                    }
                } else if ev.handler_id == H_RESIGN {
                    self.dispatch_action(PendingAction::Resign, true);
                } else if ev.handler_id == H_REMATCH {
                    self.dispatch_action(PendingAction::Rematch, true);
                } else if ev.handler_id == H_VOICE_JOIN {
                    let rk = if self.voice_room_key.is_empty() {
                        self.channel_id.clone()
                    } else {
                        self.voice_room_key.clone()
                    };
                    self.voice_action_req_id =
                        self.caps.media_join_voice_room(&rk, true, false, ev.gesture_token);
                } else if ev.handler_id == H_VOICE_LEAVE {
                    self.voice_action_req_id = self.caps.media_leave_voice_room();
                } else if ev.handler_id == H_VOICE_MIC {
                    self.voice_action_req_id =
                        self.caps.media_set_mic(!self.voice_mic_on, ev.gesture_token);
                } else if ev.handler_id == H_VOICE_CAM {
                    self.voice_action_req_id =
                        self.caps.media_set_camera(!self.voice_cam_on, ev.gesture_token);
                } else if ev.handler_id == H_VOICE_SCREEN {
                    self.voice_action_req_id =
                        self.caps.media_set_screen(!self.voice_screen_on, ev.gesture_token);
                }
            }
            HostMessage::CapStreamChunk { req_id, payload, .. } => {
                if req_id == self.remote_video_sub_id {
                    self.apply_remote_video_json(&payload);
                } else if req_id == self.voice_sub_id {
                    self.apply_voice_snapshot_json(&payload);
                }
            }
            HostMessage::CapResult {
                req_id,
                status,
                payload,
            } => {
                if status != CapStatus::Ok as u16 {
                    if req_id == self.game_req_id {
                        self.game_req_in_flight = false;
                    }
                    if req_id == self.host_session_req_id || req_id == self.login_req_id {
                        self.refreshing_auth = false;
                    }
                    log_warn(&format!("chess cap {req_id} failed status={status}"));
                    return;
                }

                if req_id == self.remote_video_sub_id {
                    self.apply_remote_video_json(&payload);
                } else if req_id == self.voice_sub_id || req_id == self.voice_action_req_id {
                    self.apply_voice_snapshot_json(&payload);
                } else if req_id == self.host_session_req_id {
                    let Some(val) = parse_json(&payload) else {
                        self.refreshing_auth = false;
                        return;
                    };
                    let wad = val.get("webAppData").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                    if let Some(u) = val.get("user") {
                        if let Some(dn) = u.get("displayName").and_then(|v| v.as_str()) {
                            if !dn.is_empty() {
                                self.display_name = dn.to_owned();
                            }
                        }
                        if let Some(un) = u.get("username").and_then(|v| v.as_str()) {
                            if !un.is_empty() {
                                self.username = un.to_owned();
                            }
                        }
                    }
                    let url = format!("{CHESS_API_ORIGIN}/v1/auth/mezon");
                    let body = format!(r#"{{"webAppData":{}}}"#, json_escape(&wad));
                    self.login_req_id = self.caps.net_fetch(
                        &url,
                        "POST",
                        &[("content-type", "application/json")],
                        Some(&body),
                    );
                } else if req_id == self.login_req_id {
                    self.refreshing_auth = false;
                    let Some(net_resp) = parse_json(&payload) else { return; };
                    let http_status = net_resp.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                    let resp_body = net_resp.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                    if (200..300).contains(&http_status) {
                        if let Some(tok) = parse_json(resp_body)
                            .and_then(|v| v.get("accessToken").and_then(|t| t.as_str()).map(str::to_owned))
                        {
                            self.access_token = tok;
                            self.push_game_ui();
                            if let Some(action) = self.pending_action.clone() {
                                self.dispatch_action(action, false);
                            }
                        }
                    } else {
                        self.status_override = Some(format!("Auth failed (HTTP {http_status})"));
                        self.push_game_ui();
                    }
                } else if req_id == self.game_req_id {
                    self.game_req_in_flight = false;
                    let Some(net_resp) = parse_json(&payload) else { return; };
                    let http_status = net_resp.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                    let resp_body = net_resp.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                    if http_status == 401 && !self.refreshed_for_pending {
                        self.refreshed_for_pending = true;
                        self.access_token.clear();
                        self.refreshing_auth = true;
                        self.host_session_req_id = self.caps.auth_get_host_session(true);
                    } else if (200..300).contains(&http_status) {
                        self.pending_action = None;
                        self.refreshed_for_pending = false;
                        self.apply_game_state_json(resp_body);
                    } else {
                        self.pending_action = None;
                        let err_msg = parse_json(resp_body)
                            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_owned))
                            .unwrap_or_else(|| format!("HTTP {http_status}"));
                        self.status_override = Some(err_msg);
                        self.push_game_ui();
                    }
                }
            }
            _ => {}
        }
    }
}

export_capp!(ChessMatchApp);
