mod ai;
mod elo_test;
mod i18n;
mod openings;
mod puzzles;
mod rules;

use mezon_capp_sdk::{
    cancel_timer, export_capp, json_escape, log_warn, now_ms, parse_json, schedule_timer,
    CapClient, CapStatus, Capp, CommitBuilder, EventKind, HostMessage, JsonVal, MountConfig,
    NodeKind, PropId, PropList, Surface2dBuilder, TokenId, VideoFit, VideoQuality,
};

use crate::ai::{choose_ai_move, evaluate_white_cp, AiDifficulty, MoveGrade, PostGameAnalyzer};
use crate::elo_test::{
    elo_test_badge, estimate_external_ratings, grade_decision_cp_loss, pick_adaptive_index,
    puzzle_rd_to_margin, puzzle_to_real_elo, update_glicko2, ELO_TEST_BANK,
    ELO_TEST_START_PUZZLE_RD, ELO_TEST_START_PUZZLE_RATING, ELO_TEST_TOTAL_QUESTIONS,
};
use crate::i18n::{cheer_text, compute_badges, kid_rank, support_topic_answer, Lang, KID_EMOJIS};
use crate::openings::detect_opening;
use crate::puzzles::{daily_puzzle_index, KID_PUZZLES};
use crate::rules::{
    apply_move_with_san, legal_moves_from, material_diff, parse_uci, piece_is_color, piece_symbol,
    resolve_king_rook_castle, sq_index, sq_name, CastlingRights, Outcome, Position, EMPTY,
};

pub const CHESS_API_ORIGIN: &str = "https://chess.example.com";

const POLL_TIMER_ID: u32 = 1;
const POLL_INTERVAL_MS: u32 = 1500;
const CLOCK_TIMER_ID: u32 = 2;
const CLOCK_INTERVAL_MS: u32 = 500;
const ANALYZE_TIMER_ID: u32 = 3;
const ANALYZE_INTERVAL_MS: u32 = 60;
const AI_TIMER_ID: u32 = 4;
const AI_DELAY_MS: u32 = 80;

const KV_PROFILE_KEY: &str = "clan_chess_profile_v1";

const TIME_CONTROLS: [(&str, &str, i64, i64); 8] = [
    ("1+1", "Bullet 1+1", 60_000, 1_000),
    ("3+0", "Bullet 3+0", 180_000, 0),
    ("3+2", "Blitz 3+2", 180_000, 2_000),
    ("5+0", "Blitz 5+0", 300_000, 0),
    ("5+3", "Blitz 5+3", 300_000, 3_000),
    ("10+0", "Rapid 10+0", 600_000, 0),
    ("15+10", "Rapid 15+10", 900_000, 10_000),
    ("unlimited", "Unlimited", 0, 0),
];

// Persistent Root & Shell Nodes
const NODE_ROOT_COL: u32 = 1;
const NODE_AUTH_TEXT: u32 = 2;
const NODE_NAV_ROW: u32 = 3;
const NODE_TAB_ARENA_BTN: u32 = 4;
const NODE_TAB_LOBBY_BTN: u32 = 5;
const NODE_TAB_PUZZLES_BTN: u32 = 6;
const NODE_TAB_ELO_BTN: u32 = 7;
const NODE_TAB_HOF_BTN: u32 = 8;
const NODE_LANG_BTN: u32 = 9;
const NODE_HELP_BTN: u32 = 10;

// Arena Panel Nodes (10..299)
const NODE_ARENA_CONTAINER: u32 = 11;
const NODE_HEADER_TEXT: u32 = 12;
const NODE_META_ROW: u32 = 13;
const NODE_CLOCK_TEXT: u32 = 14;
const NODE_OPENING_TEXT: u32 = 15;
const NODE_STATUS_TEXT: u32 = 16;
const NODE_EVAL_SURFACE: u32 = 17;
const NODE_BOARD_COL: u32 = 18;
const NODE_ACTION_ROW: u32 = 19;
const NODE_BTN_SYNC: u32 = 20;
const NODE_BTN_SHARE: u32 = 21;
const NODE_BTN_RESIGN: u32 = 22;
const NODE_BTN_REMATCH: u32 = 23;
const NODE_TOOLS_ROW: u32 = 24;
const NODE_BTN_FLIP: u32 = 25;
const NODE_BTN_DRAW: u32 = 26;
const NODE_BTN_HINT: u32 = 27;
const NODE_BTN_UNDO: u32 = 28;
const NODE_BTN_ANALYZE: u32 = 29;
const NODE_BTN_OFFLINE_AI: u32 = 30;
const NODE_TOGGLES_ROW: u32 = 31;
const NODE_CONFIRM_SWITCH: u32 = 32;
const NODE_CONFIRM_LABEL: u32 = 33;
const NODE_PREMOVE_SWITCH: u32 = 34;
const NODE_PREMOVE_LABEL: u32 = 35;
const NODE_CONFIRM_BAR: u32 = 36;
const NODE_CONFIRM_TEXT: u32 = 37;
const NODE_BTN_CONFIRM_OK: u32 = 38;
const NODE_BTN_CONFIRM_CANCEL: u32 = 39;
const NODE_REACT_ROW: u32 = 40;
const NODE_HISTORY_TEXT: u32 = 41;
const NODE_ANALYSIS_TEXT: u32 = 42;
const NODE_VOICE_COL: u32 = 43;
const NODE_VOICE_STATUS: u32 = 44;
const NODE_VOICE_BTNS: u32 = 45;
const NODE_VIDEO_ROW: u32 = 46;
const NODE_ROW_BASE: u32 = 60; // 60..67
const NODE_SQ_BASE: u32 = 100; // 100..163
const NODE_REACT_BTN_BASE: u32 = 170; // 170..177
const NODE_VOICE_BTN_BASE: u32 = 180; // 180..185
const NODE_VIDEO_TILE_BASE: u32 = 190; // 190..199

// Secondary Dynamic Tab Container & Modals
const NODE_DYNAMIC_PANEL: u32 = 300;
const NODE_PROMO_MODAL: u32 = 400;
const NODE_PROMO_TITLE: u32 = 401;
const NODE_PROMO_ROW: u32 = 402;
const NODE_PROMO_Q: u32 = 403;
const NODE_PROMO_R: u32 = 404;
const NODE_PROMO_B: u32 = 405;
const NODE_PROMO_N: u32 = 406;
const NODE_PROMO_CANCEL: u32 = 407;

const NODE_HELP_MODAL: u32 = 420;
const NODE_HELP_TITLE: u32 = 421;
const NODE_HELP_TOPICS_ROW: u32 = 422;
const NODE_HELP_BODY: u32 = 423;
const NODE_HELP_CLOSE: u32 = 424;

// Dynamic ID allocation starts at 1000
const DYN_NODE_START: u32 = 1000;

// Handlers
const H_TAB_ARENA: u32 = 1;
const H_TAB_LOBBY: u32 = 2;
const H_TAB_PUZZLES: u32 = 3;
const H_TAB_ELO: u32 = 4;
const H_TAB_HOF: u32 = 5;
const H_LANG_TOGGLE: u32 = 6;
const H_HELP_OPEN: u32 = 7;
const H_HELP_CLOSE: u32 = 8;
const H_HELP_TOPIC_BASE: u32 = 10; // 10..13

const H_SQUARE_BASE: u32 = 100; // 100..163
const H_SYNC: u32 = 200;
const H_SHARE: u32 = 201;
const H_RESIGN: u32 = 202;
const H_REMATCH: u32 = 203;
const H_FLIP: u32 = 204;
const H_DRAW: u32 = 205;
const H_HINT: u32 = 206;
const H_UNDO: u32 = 207;
const H_ANALYZE: u32 = 208;
const H_OFFLINE_AI: u32 = 209;
const H_VOICE_JOIN: u32 = 210;
const H_VOICE_LEAVE: u32 = 211;
const H_VOICE_MIC: u32 = 212;
const H_VOICE_CAM: u32 = 213;
const H_VOICE_SCREEN: u32 = 214;
const H_CONFIRM_TOGGLE: u32 = 215;
const H_PREMOVE_TOGGLE: u32 = 216;
const H_CONFIRM_OK: u32 = 217;
const H_CONFIRM_CANCEL: u32 = 218;
const H_REACT_BASE: u32 = 220; // 220..226
const H_PROMO_Q: u32 = 230;
const H_PROMO_R: u32 = 231;
const H_PROMO_B: u32 = 232;
const H_PROMO_N: u32 = 233;
const H_PROMO_CANCEL: u32 = 234;

// Lobby handlers
const H_LOBBY_REFRESH: u32 = 300;
const H_LOBBY_SEARCH_INPUT: u32 = 301;
const H_LOBBY_TC_CYCLE: u32 = 302;
const H_LOBBY_COLOR_CYCLE: u32 = 303;
const H_LOBBY_AI_DIFF_CYCLE: u32 = 304;
const H_LOBBY_START_AI_ONLINE: u32 = 305;
const H_LOBBY_START_AI_OFFLINE: u32 = 306;
const H_LOBBY_OPEN_CHALLENGE: u32 = 307;
const H_LOBBY_POST_CHALLENGE_CARD: u32 = 308;
const H_LOBBY_LOCAL_2P: u32 = 309;
const H_CHALLENGE_MEMBER_BASE: u32 = 1000;
const H_ACCEPT_CH_BASE: u32 = 1200;
const H_DECLINE_CH_BASE: u32 = 1400;
const H_CANCEL_CH_BASE: u32 = 1600;
const H_SPECTATE_MATCH_BASE: u32 = 1800;

// Puzzle handlers
const H_PUZ_FILTER_ALL: u32 = 400;
const H_PUZ_FILTER_STARTER: u32 = 401;
const H_PUZ_FILTER_TACTICS: u32 = 402;
const H_PUZ_FILTER_MASTER: u32 = 403;
const H_PUZ_DAILY: u32 = 404;
const H_PUZ_PREV: u32 = 405;
const H_PUZ_NEXT: u32 = 406;
const H_PUZ_RETRY: u32 = 407;
const H_PUZ_HINT: u32 = 408;
const H_PUZ_SHARE: u32 = 409;
const H_PUZ_SQ_BASE: u32 = 2000; // 2000..2063

// ELO Test handlers
const H_ELO_START: u32 = 500;
const H_ELO_SKIP: u32 = 501;
const H_ELO_SHARE: u32 = 502;
const H_ELO_FIND_OPP: u32 = 503;
const H_ELO_PLAY_REC_AI: u32 = 504;
const H_ELO_SQ_BASE: u32 = 2100; // 2100..2163

// HoF handlers
const H_HOF_PVP: u32 = 600;
const H_HOF_TEST: u32 = 601;
const H_HOF_RECENT: u32 = 602;
const H_HOF_BADGES: u32 = 603;

#[derive(Clone, Copy, PartialEq, Eq, Default)]
enum Tab {
    #[default]
    Arena,
    Lobby,
    Puzzles,
    EloTest,
    Hof,
}

#[derive(Clone, Copy, PartialEq, Eq, Default)]
enum GameMode {
    #[default]
    Online,
    OfflineAi,
    Offline2P,
}

#[derive(Clone, Copy, PartialEq, Eq, Default)]
enum HofSubView {
    #[default]
    Pvp,
    TestElo,
    Recent,
    Badges,
}

#[derive(Clone)]
struct RemoteTrack {
    track_id: String,
    is_screen: bool,
}

#[derive(Clone)]
struct LobbyMember {
    user_id: String,
    display_name: String,
    elo: i32,
    same_voice: bool,
    voice_label: String,
}

#[derive(Clone)]
struct LobbyChallenge {
    id: String,
    challenger_id: String,
    challenger_name: String,
    opponent_id: String,
    time_control: String,
    is_open: bool,
}

#[derive(Clone)]
struct LobbyMatch {
    id: String,
    white_name: String,
    black_name: String,
    tc: String,
    moves_count: u32,
    spectators: u32,
}

#[derive(Clone)]
struct LeaderboardRow {
    rank: u32,
    display_name: String,
    elo: i32,
    record: String,
}

#[derive(Clone)]
struct RecentMatchRow {
    white: String,
    black: String,
    outcome: String,
    tc: String,
}

#[derive(Clone)]
enum PendingAction {
    GetState,
    Move { from: String, to: String, promo: Option<u8>, expected_seq: u32 },
    Resign,
    Rematch,
    DrawOfferOrAccept,
    Reaction(String),
}

fn cap_color(c: &str) -> &'static str {
    if c == "white" { "White" } else { "Black" }
}

fn opposite_color(c: &str) -> &'static str {
    if c == "white" { "black" } else { "white" }
}

fn format_clock_ms(ms: i64) -> String {
    let clamped = ms.max(0);
    let total_sec = clamped / 1000;
    let m = total_sec / 60;
    let s = total_sec % 60;
    format!("{m:02}:{s:02}")
}

fn url_encode_segment(s: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
    }
    out
}

fn color_pref_label(idx: usize) -> &'static str {
    match idx % 3 { 0 => "white", 1 => "black", _ => "random" }
}

struct ChessMatchApp {
    commit_seq: u32,
    ack_event_seq: u32,
    caps: CapClient,
    dyn_node_seq: u32,
    dyn_panel_built: bool,
    arena_built: bool,
    surface_frame_seq: u32,

    // Host capabilities & identity
    user_id: String,
    display_name: String,
    username: String,
    channel_id: String,
    active_game_id: String,
    can_post_card: bool,
    has_surface2d: bool,
    has_remote_video: bool,
    has_voice_room: bool,
    lang: Lang,
    active_tab: Tab,
    mode: GameMode,

    // Auth / Net state
    online_ready: bool,
    offline_mode: bool,
    access_token: String,
    refreshing_auth: bool,
    refreshed_for_pending: bool,
    host_session_req_id: u32,
    login_req_id: u32,
    game_req_id: u32,
    game_req_in_flight: bool,
    side_req_id: u32,
    side_req_kind: u8, // 1=lobby, 2=create_ch, 3=resp_ch, 4=create_ai, 5=lb_pvp, 6=lb_test, 7=recent, 8=opps, 9=puz_solve
    kv_get_req_id: u32,
    pending_action: Option<PendingAction>,

    // Arena Game State
    seq: u32,
    pos: Position,
    your_color: String,
    last_move: Option<String>,
    last_move_san: Option<String>,
    moves_san: Vec<String>,
    moves_uci: Vec<(usize, usize, u8)>,
    outcome: String,
    winner: Option<String>,
    in_check: Option<String>,
    white_name: String,
    black_name: String,
    white_elo: i32,
    black_elo: i32,
    server_status: String,
    status_override: Option<String>,
    draw_offer_by: Option<String>,
    time_control_key: String,
    initial_time_ms: i64,
    increment_ms: i64,
    white_rem_ms: i64,
    black_rem_ms: i64,
    last_clock_tick_ms: i64,
    clock_timer_active: bool,
    reactions_feed: Vec<String>,

    // Arena UX State
    board_flipped: bool,
    selected_sq: Option<usize>,
    hint_move: Option<(usize, usize)>,
    confirm_move: bool,
    staged_move: Option<(usize, usize, Option<u8>)>,
    premove_enabled: bool,
    premove_queue: Option<(usize, usize)>,
    pending_promo: Option<(usize, usize)>,
    offline_ai_diff: AiDifficulty,
    help_modal_open: bool,
    help_topic_idx: usize,
    eval_white_cp: i32,
    analyzer: Option<PostGameAnalyzer>,
    analysis_summary: String,

    // Persistent Local Profile (KV)
    my_elo: i32,
    my_games: u32,
    my_wins: u32,
    my_losses: u32,
    my_draws: u32,
    my_streak: u32,
    solved_puzzles: Vec<String>,
    total_stars: u32,
    best_test_elo: Option<i32>,
    test_elo_attempts: u32,

    // Voice & Video
    voice_room_key: String,
    voice_connected: bool,
    voice_mic_on: bool,
    voice_cam_on: bool,
    voice_screen_on: bool,
    voice_participants: usize,
    voice_sub_id: u32,
    voice_action_req_id: u32,
    remote_video_sub_id: u32,
    remote_tracks: Vec<RemoteTrack>,
    live_voice_btns: Vec<u32>,
    live_video_tiles: Vec<u32>,

    // Lobby State
    lobby_search: String,
    lobby_search_rev: u32,
    lobby_tc_idx: usize,
    lobby_color_idx: usize,
    lobby_ai_diff: AiDifficulty,
    lobby_members: Vec<LobbyMember>,
    lobby_challenges: Vec<LobbyChallenge>,
    lobby_matches: Vec<LobbyMatch>,
    lobby_msg: String,

    // Puzzles State
    puz_filter: u8, // 0=all, 1=starter, 2=tactics, 3=master
    puz_index: usize,
    puz_step: usize,
    puz_pos: Position,
    puz_selected: Option<usize>,
    puz_status: String,
    puz_solved_current: bool,
    puz_hint: Option<(usize, usize)>,

    // ELO Test State
    elo_active: bool,
    elo_finished: bool,
    elo_q_idx: usize,
    elo_puzzle_r: f64,
    elo_puzzle_rd: f64,
    elo_correct: u32,
    elo_streak: u32,
    elo_last_score: Option<f64>,
    elo_used: Vec<usize>,
    elo_bank_idx: usize,
    elo_step: usize,
    elo_pos: Position,
    elo_selected: Option<usize>,
    elo_status: String,
    elo_opponents: Vec<String>,

    // HoF State
    hof_sub: HofSubView,
    lb_pvp: Vec<LeaderboardRow>,
    lb_test: Vec<LeaderboardRow>,
    recent_matches: Vec<RecentMatchRow>,
}

impl Default for ChessMatchApp {
    fn default() -> Self {
        Self {
            commit_seq: 0,
            ack_event_seq: 0,
            caps: CapClient::new(),
            dyn_node_seq: DYN_NODE_START,
            dyn_panel_built: false,
            arena_built: false,
            surface_frame_seq: 0,

            user_id: String::new(),
            display_name: "Player".to_owned(),
            username: String::new(),
            channel_id: String::new(),
            active_game_id: String::new(),
            can_post_card: false,
            has_surface2d: false,
            has_remote_video: false,
            has_voice_room: false,
            lang: Lang::En,
            active_tab: Tab::Arena,
            mode: GameMode::Online,

            online_ready: false,
            offline_mode: false,
            access_token: String::new(),
            refreshing_auth: false,
            refreshed_for_pending: false,
            host_session_req_id: 0,
            login_req_id: 0,
            game_req_id: 0,
            game_req_in_flight: false,
            side_req_id: 0,
            side_req_kind: 0,
            kv_get_req_id: 0,
            pending_action: None,

            seq: 1,
            pos: Position::initial(),
            your_color: "spectator".to_owned(),
            last_move: None,
            last_move_san: None,
            moves_san: Vec::new(),
            moves_uci: Vec::new(),
            outcome: "playing".to_owned(),
            winner: None,
            in_check: None,
            white_name: "White".to_owned(),
            black_name: "Black".to_owned(),
            white_elo: 800,
            black_elo: 800,
            server_status: "Signing in...".to_owned(),
            status_override: None,
            draw_offer_by: None,
            time_control_key: "unlimited".to_owned(),
            initial_time_ms: 0,
            increment_ms: 0,
            white_rem_ms: 0,
            black_rem_ms: 0,
            last_clock_tick_ms: 0,
            clock_timer_active: false,
            reactions_feed: Vec::new(),

            board_flipped: false,
            selected_sq: None,
            hint_move: None,
            confirm_move: false,
            staged_move: None,
            premove_enabled: false,
            premove_queue: None,
            pending_promo: None,
            offline_ai_diff: AiDifficulty::Medium,
            help_modal_open: false,
            help_topic_idx: 0,
            eval_white_cp: 0,
            analyzer: None,
            analysis_summary: String::new(),

            my_elo: 800,
            my_games: 0,
            my_wins: 0,
            my_losses: 0,
            my_draws: 0,
            my_streak: 0,
            solved_puzzles: Vec::new(),
            total_stars: 0,
            best_test_elo: None,
            test_elo_attempts: 0,

            voice_room_key: String::new(),
            voice_connected: false,
            voice_mic_on: false,
            voice_cam_on: false,
            voice_screen_on: false,
            voice_participants: 0,
            voice_sub_id: 0,
            voice_action_req_id: 0,
            remote_video_sub_id: 0,
            remote_tracks: Vec::new(),
            live_voice_btns: Vec::new(),
            live_video_tiles: Vec::new(),

            lobby_search: String::new(),
            lobby_search_rev: 0,
            lobby_tc_idx: 5, // 10+0 default
            lobby_color_idx: 0,
            lobby_ai_diff: AiDifficulty::Medium,
            lobby_members: Vec::new(),
            lobby_challenges: Vec::new(),
            lobby_matches: Vec::new(),
            lobby_msg: String::new(),

            puz_filter: 0,
            puz_index: 0,
            puz_step: 0,
            puz_pos: Position::from_fen(KID_PUZZLES[0].fen).unwrap_or_default(),
            puz_selected: None,
            puz_status: String::new(),
            puz_solved_current: false,
            puz_hint: None,

            elo_active: false,
            elo_finished: false,
            elo_q_idx: 0,
            elo_puzzle_r: ELO_TEST_START_PUZZLE_RATING,
            elo_puzzle_rd: ELO_TEST_START_PUZZLE_RD,
            elo_correct: 0,
            elo_streak: 0,
            elo_last_score: None,
            elo_used: Vec::new(),
            elo_bank_idx: 0,
            elo_step: 0,
            elo_pos: Position::initial(),
            elo_selected: None,
            elo_status: String::new(),
            elo_opponents: Vec::new(),

            hof_sub: HofSubView::Pvp,
            lb_pvp: Vec::new(),
            lb_test: Vec::new(),
            recent_matches: Vec::new(),
        }
    }
}

impl ChessMatchApp {
    fn next_commit(&mut self) -> CommitBuilder {
        self.commit_seq += 1;
        CommitBuilder::new(self.commit_seq, self.ack_event_seq)
    }

    fn alloc_dyn(&mut self) -> u32 {
        let id = self.dyn_node_seq;
        self.dyn_node_seq = self.dyn_node_seq.wrapping_add(1).max(DYN_NODE_START);
        id
    }

    fn current_turn_str(&self) -> &'static str {
        if self.pos.white_turn { "white" } else { "black" }
    }

    fn game_api_url(&self, suffix: &str) -> String {
        let gid = if self.active_game_id.is_empty() {
            &self.channel_id
        } else {
            &self.active_game_id
        };
        format!("{CHESS_API_ORIGIN}/v1/games/{}{suffix}", url_encode_segment(gid))
    }

    fn save_local_profile(&mut self) {
        let mut solved_json = String::from("[");
        for (i, id) in self.solved_puzzles.iter().enumerate() {
            if i > 0 { solved_json.push(','); }
            solved_json.push_str(&json_escape(id));
        }
        solved_json.push(']');
        let best_elo_json = match self.best_test_elo {
            Some(v) => v.to_string(),
            None => "null".to_owned(),
        };
        let payload = format!(
            r#"{{"elo":{},"games":{},"wins":{},"losses":{},"draws":{},"streak":{},"stars":{},"bestTestElo":{},"testAttempts":{},"solved":{}}}"#,
            self.my_elo, self.my_games, self.my_wins, self.my_losses, self.my_draws,
            self.my_streak, self.total_stars, best_elo_json, self.test_elo_attempts, solved_json
        );
        let _ = self.caps.kv_set(KV_PROFILE_KEY, &payload);
    }

    fn load_local_profile(&mut self, kv_payload: &str) {
        let Some(outer) = parse_json(kv_payload) else { return; };
        let raw_val = outer
            .as_str()
            .or_else(|| outer.get("value").and_then(|v| v.as_str()))
            .unwrap_or("");
        if raw_val.is_empty() { return; }
        let Some(obj) = parse_json(raw_val) else { return; };
        if let Some(v) = obj.get("elo").and_then(|x| x.as_i64()) { self.my_elo = v as i32; }
        if let Some(v) = obj.get("games").and_then(|x| x.as_i64()) { self.my_games = v.max(0) as u32; }
        if let Some(v) = obj.get("wins").and_then(|x| x.as_i64()) { self.my_wins = v.max(0) as u32; }
        if let Some(v) = obj.get("losses").and_then(|x| x.as_i64()) { self.my_losses = v.max(0) as u32; }
        if let Some(v) = obj.get("draws").and_then(|x| x.as_i64()) { self.my_draws = v.max(0) as u32; }
        if let Some(v) = obj.get("streak").and_then(|x| x.as_i64()) { self.my_streak = v.max(0) as u32; }
        if let Some(v) = obj.get("stars").and_then(|x| x.as_i64()) { self.total_stars = v.max(0) as u32; }
        if let Some(v) = obj.get("bestTestElo").and_then(|x| x.as_i64()) { self.best_test_elo = Some(v as i32); }
        if let Some(v) = obj.get("testAttempts").and_then(|x| x.as_i64()) { self.test_elo_attempts = v.max(0) as u32; }
        if let Some(arr) = obj.get("solved").and_then(|x| x.as_array()) {
            self.solved_puzzles.clear();
            for item in arr {
                if let Some(s) = item.as_str() {
                    if !self.solved_puzzles.iter().any(|x| x == s) {
                        self.solved_puzzles.push(s.to_owned());
                    }
                }
            }
        }
    }

    fn auth_line(&self) -> String {
        if self.offline_mode {
            return format!("Offline Mode: {} \u{00B7} Local AI & Puzzles", self.display_name);
        }
        if !self.access_token.is_empty() {
            if !self.username.is_empty() {
                format!("Signed in: {} (@{})", self.display_name, self.username)
            } else {
                format!("Signed in: {}", self.display_name)
            }
        } else if self.refreshing_auth {
            format!("Signing in via Mezon ({})...", self.display_name)
        } else {
            "Waiting for Mezon session...".to_owned()
        }
    }

    fn sync_clock_timer(&mut self) {
        let should_run = self.initial_time_ms > 0
            && !self.moves_san.is_empty()
            && self.outcome == "playing"
            && self.active_tab == Tab::Arena;
        if should_run && !self.clock_timer_active {
            let _ = schedule_timer(CLOCK_TIMER_ID, CLOCK_INTERVAL_MS, true);
            self.clock_timer_active = true;
            self.last_clock_tick_ms = now_ms();
        } else if !should_run && self.clock_timer_active {
            cancel_timer(CLOCK_TIMER_ID);
            self.clock_timer_active = false;
        }
    }

    fn computed_status_text(&self) -> String {
        if let Some(ref ov) = self.status_override {
            return ov.clone();
        }
        if self.outcome == "checkmate" {
            let w = self.winner.as_deref().unwrap_or("white");
            return format!("CHECKMATE \u{2014} {} wins!", cap_color(w));
        }
        if self.outcome == "stalemate" {
            return "STALEMATE \u{2014} Draw".to_owned();
        }
        if self.outcome == "draw_insufficient" {
            return "DRAW \u{2014} Insufficient material".to_owned();
        }
        if self.outcome == "draw_50move" {
            return "DRAW \u{2014} 50-move rule".to_owned();
        }
        if self.outcome == "draw_repetition" {
            return "DRAW \u{2014} Threefold repetition".to_owned();
        }
        if self.outcome == "aborted" {
            return "ABORTED \u{2014} 0 ELO change".to_owned();
        }
        if self.outcome == "resigned" {
            let w = self.winner.as_deref().unwrap_or("white");
            return format!("{} RESIGNED \u{2014} {} wins", cap_color(opposite_color(w)), cap_color(w));
        }
        if let Some(ref c) = self.in_check {
            return format!("CHECK on {}! {}", cap_color(c), self.server_status);
        }
        if let Some(ref p) = self.draw_offer_by {
            if p != &self.your_color {
                return format!("{} offered a draw \u{00B7} click Accept Draw", cap_color(p));
            }
        }
        if self.server_status.is_empty() {
            format!("{} to move", cap_color(self.current_turn_str()))
        } else {
            self.server_status.clone()
        }
    }

    fn emit_eval_surface(&mut self) {
        if !self.has_surface2d || self.active_tab != Tab::Arena {
            return;
        }
        self.surface_frame_seq = self.surface_frame_seq.wrapping_add(1).max(1);
        let clamped = self.eval_white_cp.clamp(-900, 900) as f32;
        let white_frac = ((clamped + 900.0) / 1800.0).clamp(0.08, 0.92);
        let total_w = 320.0f32;
        let white_w = total_w * white_frac;
        let label = if self.eval_white_cp >= 9000 {
            "M+ (White)".to_owned()
        } else if self.eval_white_cp <= -9000 {
            "M- (Black)".to_owned()
        } else {
            let pawns = (self.eval_white_cp as f32) / 100.0;
            format!("Eval {:+.2}", pawns)
        };
        let mut s = Surface2dBuilder::new(NODE_EVAL_SURFACE, self.surface_frame_seq);
        s.clear(0x1E29_3BFF)
            .fill_rect(0.0, 0.0, white_w, 22.0, 4.0, 0xF8FA_FCFF)
            .draw_text(8.0, 15.0, 12.0, if white_frac > 0.35 { 0x0F17_2AFF } else { 0xF8FA_FCFF }, &label);
        let _ = s.send();
    }

    fn build_nav_bar(&self, c: &mut CommitBuilder) {
        let vi = self.lang == Lang::Vi;
        let pending_n = self.lobby_challenges.len();
        let lobby_lbl = if pending_n > 0 {
            format!("{} ({pending_n})", if vi { "S\u{1EA3}nh" } else { "Lobby" })
        } else {
            (if vi { "S\u{1EA3}nh" } else { "Lobby" }).to_owned()
        };
        let tabs: [(u32, &str, Tab, u32); 5] = [
            (NODE_TAB_ARENA_BTN, if vi { "B\u{00E0}n c\u{1EDD}" } else { "Arena" }, Tab::Arena, H_TAB_ARENA),
            (NODE_TAB_LOBBY_BTN, &lobby_lbl, Tab::Lobby, H_TAB_LOBBY),
            (NODE_TAB_PUZZLES_BTN, if vi { "C\u{00E2}u \u{0111}\u{1ED1}" } else { "Puzzles" }, Tab::Puzzles, H_TAB_PUZZLES),
            (NODE_TAB_ELO_BTN, if vi { "Test ELO" } else { "ELO Test" }, Tab::EloTest, H_TAB_ELO),
            (NODE_TAB_HOF_BTN, if vi { "B\u{1EA3}ng v\u{00E0}ng" } else { "Hall of Fame" }, Tab::Hof, H_TAB_HOF),
        ];
        c.create_node(NODE_NAV_ROW, NodeKind::Row, NODE_ROOT_COL, 1)
            .patch_props(NODE_NAV_ROW, PropList::new().gap(TokenId::SpaceXs).width_fill());
        for (idx, (nid, lbl, tab, hid)) in tabs.into_iter().enumerate() {
            c.create_node(nid, NodeKind::Button, NODE_NAV_ROW, idx as u32)
                .patch_props(
                    nid,
                    PropList::new()
                        .label(lbl)
                        .str(PropId::AccessibilityLabel, lbl)
                        .variant(if self.active_tab == tab { "primary" } else { "secondary" }),
                )
                .bind_handler(nid, EventKind::Press, hid);
        }
        let lang_lbl = if vi { "VI" } else { "EN" };
        c.create_node(NODE_LANG_BTN, NodeKind::Button, NODE_NAV_ROW, 5)
            .patch_props(
                NODE_LANG_BTN,
                PropList::new().label(lang_lbl).str(PropId::AccessibilityLabel, "Toggle Language").variant("secondary"),
            )
            .bind_handler(NODE_LANG_BTN, EventKind::Press, H_LANG_TOGGLE)
            .create_node(NODE_HELP_BTN, NodeKind::Button, NODE_NAV_ROW, 6)
            .patch_props(
                NODE_HELP_BTN,
                PropList::new().label("?").str(PropId::AccessibilityLabel, "Help").variant("secondary"),
            )
            .bind_handler(NODE_HELP_BTN, EventKind::Press, H_HELP_OPEN);
    }

    fn patch_nav_bar(&self, c: &mut CommitBuilder) {
        let vi = self.lang == Lang::Vi;
        let pending_n = self.lobby_challenges.len();
        let lobby_lbl = if pending_n > 0 {
            format!("{} ({pending_n})", if vi { "S\u{1EA3}nh" } else { "Lobby" })
        } else {
            (if vi { "S\u{1EA3}nh" } else { "Lobby" }).to_owned()
        };
        let tabs: [(u32, &str, Tab); 5] = [
            (NODE_TAB_ARENA_BTN, if vi { "B\u{00E0}n c\u{1EDD}" } else { "Arena" }, Tab::Arena),
            (NODE_TAB_LOBBY_BTN, &lobby_lbl, Tab::Lobby),
            (NODE_TAB_PUZZLES_BTN, if vi { "C\u{00E2}u \u{0111}\u{1ED1}" } else { "Puzzles" }, Tab::Puzzles),
            (NODE_TAB_ELO_BTN, if vi { "Test ELO" } else { "ELO Test" }, Tab::EloTest),
            (NODE_TAB_HOF_BTN, if vi { "B\u{1EA3}ng v\u{00E0}ng" } else { "Hall of Fame" }, Tab::Hof),
        ];
        for (nid, lbl, tab) in tabs {
            c.patch_props(
                nid,
                PropList::new()
                    .label(lbl)
                    .str(PropId::AccessibilityLabel, lbl)
                    .variant(if self.active_tab == tab { "primary" } else { "secondary" }),
            );
        }
        c.patch_props(
            NODE_LANG_BTN,
            PropList::new().label(if vi { "VI" } else { "EN" }),
        );
    }

    fn build_arena_subtree(&mut self, c: &mut CommitBuilder) {
        c.create_node(NODE_ARENA_CONTAINER, NodeKind::Column, NODE_ROOT_COL, 2)
            .patch_props(NODE_ARENA_CONTAINER, PropList::new().gap(TokenId::SpaceXs).width_fill())
            .create_node(NODE_HEADER_TEXT, NodeKind::Text, NODE_ARENA_CONTAINER, 0)
            .patch_props(NODE_HEADER_TEXT, PropList::new().token(PropId::Variant, TokenId::TypeSubtitle))
            .set_text(NODE_HEADER_TEXT, "Seq 1 | Turn: white | You: spectator", 0)
            .create_node(NODE_META_ROW, NodeKind::Row, NODE_ARENA_CONTAINER, 1)
            .patch_props(NODE_META_ROW, PropList::new().gap(TokenId::SpaceSm).i32(PropId::Justify, 3).width_fill())
            .create_node(NODE_CLOCK_TEXT, NodeKind::Text, NODE_META_ROW, 0)
            .patch_props(NODE_CLOCK_TEXT, PropList::new().token(PropId::Variant, TokenId::TypeCaption).tone(TokenId::TextSecondary))
            .set_text(NODE_CLOCK_TEXT, "", 0)
            .create_node(NODE_OPENING_TEXT, NodeKind::Text, NODE_META_ROW, 1)
            .patch_props(NODE_OPENING_TEXT, PropList::new().token(PropId::Variant, TokenId::TypeCaption).tone(TokenId::TextMuted))
            .set_text(NODE_OPENING_TEXT, "", 0)
            .create_node(NODE_STATUS_TEXT, NodeKind::Text, NODE_ARENA_CONTAINER, 2)
            .patch_props(NODE_STATUS_TEXT, PropList::new().token(PropId::Variant, TokenId::TypeBody).tone(TokenId::TextSecondary))
            .set_text(NODE_STATUS_TEXT, &self.computed_status_text(), 0)
            .create_node(NODE_EVAL_SURFACE, NodeKind::Surface2d, NODE_ARENA_CONTAINER, 3)
            .patch_props(NODE_EVAL_SURFACE, PropList::new().width_fill().height_dp(22.0))
            .create_node(NODE_BOARD_COL, NodeKind::Column, NODE_ARENA_CONTAINER, 4)
            .patch_props(NODE_BOARD_COL, PropList::new().gap(TokenId::SpaceXs));

        for r in 0..8usize {
            let row_id = NODE_ROW_BASE + r as u32;
            c.create_node(row_id, NodeKind::Row, NODE_BOARD_COL, r as u32)
                .patch_props(row_id, PropList::new().gap(TokenId::SpaceXs));
            for col in 0..8usize {
                let slot = r * 8 + col;
                let sq_id = NODE_SQ_BASE + slot as u32;
                let alg_idx = if self.board_flipped { 63 - slot } else { slot };
                let aria = format!("square-{}", sq_name(alg_idx));
                c.create_node(sq_id, NodeKind::Button, row_id, col as u32)
                    .patch_props(
                        sq_id,
                        PropList::new()
                            .width_dp(40.0)
                            .height_dp(40.0)
                            .label(piece_symbol(self.pos.board[alg_idx]))
                            .str(PropId::AccessibilityLabel, aria)
                            .variant(if (r + col) % 2 == 0 { "secondary" } else { "primary" }),
                    )
                    .bind_handler(sq_id, EventKind::Press, H_SQUARE_BASE + slot as u32);
            }
        }

        // Core Conformance Action Row (exact labels in Lang::En!)
        c.create_node(NODE_ACTION_ROW, NodeKind::Row, NODE_ARENA_CONTAINER, 5)
            .patch_props(NODE_ACTION_ROW, PropList::new().gap(TokenId::SpaceXs))
            .create_node(NODE_BTN_SYNC, NodeKind::Button, NODE_ACTION_ROW, 0)
            .patch_props(NODE_BTN_SYNC, PropList::new().label("Sync Turn").str(PropId::AccessibilityLabel, "Sync Turn").variant("secondary"))
            .bind_handler(NODE_BTN_SYNC, EventKind::Press, H_SYNC)
            .create_node(NODE_BTN_SHARE, NodeKind::Button, NODE_ACTION_ROW, 1)
            .patch_props(NODE_BTN_SHARE, PropList::new().label("Share Move").str(PropId::AccessibilityLabel, "Share Move").variant("primary"))
            .bind_handler(NODE_BTN_SHARE, EventKind::Press, H_SHARE)
            .create_node(NODE_BTN_RESIGN, NodeKind::Button, NODE_ACTION_ROW, 2)
            .patch_props(NODE_BTN_RESIGN, PropList::new().label("Resign").str(PropId::AccessibilityLabel, "Resign").variant("danger"))
            .bind_handler(NODE_BTN_RESIGN, EventKind::Press, H_RESIGN)
            .create_node(NODE_BTN_REMATCH, NodeKind::Button, NODE_ACTION_ROW, 3)
            .patch_props(NODE_BTN_REMATCH, PropList::new().label("Rematch").str(PropId::AccessibilityLabel, "Rematch").variant("secondary"))
            .bind_handler(NODE_BTN_REMATCH, EventKind::Press, H_REMATCH);

        // Clan Chess Tools Row
        c.create_node(NODE_TOOLS_ROW, NodeKind::Row, NODE_ARENA_CONTAINER, 6)
            .patch_props(NODE_TOOLS_ROW, PropList::new().gap(TokenId::SpaceXs))
            .create_node(NODE_BTN_FLIP, NodeKind::Button, NODE_TOOLS_ROW, 0)
            .patch_props(NODE_BTN_FLIP, PropList::new().label("Flip").str(PropId::AccessibilityLabel, "Flip Board").variant("secondary"))
            .bind_handler(NODE_BTN_FLIP, EventKind::Press, H_FLIP)
            .create_node(NODE_BTN_DRAW, NodeKind::Button, NODE_TOOLS_ROW, 1)
            .patch_props(NODE_BTN_DRAW, PropList::new().label("Offer Draw").str(PropId::AccessibilityLabel, "Offer Draw").variant("secondary"))
            .bind_handler(NODE_BTN_DRAW, EventKind::Press, H_DRAW)
            .create_node(NODE_BTN_HINT, NodeKind::Button, NODE_TOOLS_ROW, 2)
            .patch_props(NODE_BTN_HINT, PropList::new().label("Hint").str(PropId::AccessibilityLabel, "Hint").variant("secondary"))
            .bind_handler(NODE_BTN_HINT, EventKind::Press, H_HINT)
            .create_node(NODE_BTN_UNDO, NodeKind::Button, NODE_TOOLS_ROW, 3)
            .patch_props(NODE_BTN_UNDO, PropList::new().label("Undo").str(PropId::AccessibilityLabel, "Undo").variant("secondary"))
            .bind_handler(NODE_BTN_UNDO, EventKind::Press, H_UNDO)
            .create_node(NODE_BTN_ANALYZE, NodeKind::Button, NODE_TOOLS_ROW, 4)
            .patch_props(NODE_BTN_ANALYZE, PropList::new().label("Analyze").str(PropId::AccessibilityLabel, "Analyze").variant("secondary"))
            .bind_handler(NODE_BTN_ANALYZE, EventKind::Press, H_ANALYZE)
            .create_node(NODE_BTN_OFFLINE_AI, NodeKind::Button, NODE_TOOLS_ROW, 5)
            .patch_props(NODE_BTN_OFFLINE_AI, PropList::new().label("vs AI").str(PropId::AccessibilityLabel, "Play AI").variant("secondary"))
            .bind_handler(NODE_BTN_OFFLINE_AI, EventKind::Press, H_OFFLINE_AI);

        // Switches Row (Confirm Move & Premove)
        c.create_node(NODE_TOGGLES_ROW, NodeKind::Row, NODE_ARENA_CONTAINER, 7)
            .patch_props(NODE_TOGGLES_ROW, PropList::new().gap(TokenId::SpaceSm))
            .create_node(NODE_CONFIRM_SWITCH, NodeKind::Switch, NODE_TOGGLES_ROW, 0)
            .patch_props(NODE_CONFIRM_SWITCH, PropList::new().checked(self.confirm_move).str(PropId::AccessibilityLabel, "Confirm Move"))
            .bind_handler(NODE_CONFIRM_SWITCH, EventKind::Change, H_CONFIRM_TOGGLE)
            .create_node(NODE_CONFIRM_LABEL, NodeKind::Text, NODE_TOGGLES_ROW, 1)
            .patch_props(NODE_CONFIRM_LABEL, PropList::new().token(PropId::Variant, TokenId::TypeCaption).tone(TokenId::TextMuted))
            .set_text(NODE_CONFIRM_LABEL, "Confirm Move", 0)
            .create_node(NODE_PREMOVE_SWITCH, NodeKind::Switch, NODE_TOGGLES_ROW, 2)
            .patch_props(NODE_PREMOVE_SWITCH, PropList::new().checked(self.premove_enabled).str(PropId::AccessibilityLabel, "Premove"))
            .bind_handler(NODE_PREMOVE_SWITCH, EventKind::Change, H_PREMOVE_TOGGLE)
            .create_node(NODE_PREMOVE_LABEL, NodeKind::Text, NODE_TOGGLES_ROW, 3)
            .patch_props(NODE_PREMOVE_LABEL, PropList::new().token(PropId::Variant, TokenId::TypeCaption).tone(TokenId::TextMuted))
            .set_text(NODE_PREMOVE_LABEL, "Premove", 0);

        // Anti-slip confirmation bar (hidden/empty unless staged_move is Some)
        c.create_node(NODE_CONFIRM_BAR, NodeKind::Row, NODE_ARENA_CONTAINER, 8)
            .patch_props(NODE_CONFIRM_BAR, PropList::new().gap(TokenId::SpaceXs))
            .create_node(NODE_CONFIRM_TEXT, NodeKind::Text, NODE_CONFIRM_BAR, 0)
            .set_text(NODE_CONFIRM_TEXT, "", 0)
            .create_node(NODE_BTN_CONFIRM_OK, NodeKind::Button, NODE_CONFIRM_BAR, 1)
            .patch_props(NODE_BTN_CONFIRM_OK, PropList::new().label("Confirm").variant("primary").disabled(true))
            .bind_handler(NODE_BTN_CONFIRM_OK, EventKind::Press, H_CONFIRM_OK)
            .create_node(NODE_BTN_CONFIRM_CANCEL, NodeKind::Button, NODE_CONFIRM_BAR, 2)
            .patch_props(NODE_BTN_CONFIRM_CANCEL, PropList::new().label("Cancel").variant("secondary").disabled(true))
            .bind_handler(NODE_BTN_CONFIRM_CANCEL, EventKind::Press, H_CONFIRM_CANCEL);

        // Reactions Row
        c.create_node(NODE_REACT_ROW, NodeKind::Row, NODE_ARENA_CONTAINER, 9)
            .patch_props(NODE_REACT_ROW, PropList::new().gap(TokenId::SpaceXs));
        for (i, &em) in KID_EMOJIS.iter().enumerate() {
            let rid = NODE_REACT_BTN_BASE + i as u32;
            c.create_node(rid, NodeKind::Button, NODE_REACT_ROW, i as u32)
                .patch_props(rid, PropList::new().label(em).str(PropId::AccessibilityLabel, format!("react-{i}")).variant("secondary"))
                .bind_handler(rid, EventKind::Press, H_REACT_BASE + i as u32);
        }
        let cheer_id = NODE_REACT_BTN_BASE + KID_EMOJIS.len() as u32;
        c.create_node(cheer_id, NodeKind::Button, NODE_REACT_ROW, KID_EMOJIS.len() as u32)
            .patch_props(cheer_id, PropList::new().label("Cheer").str(PropId::AccessibilityLabel, "Cheer").variant("secondary"))
            .bind_handler(cheer_id, EventKind::Press, H_REACT_BASE + KID_EMOJIS.len() as u32);

        // History + Analysis Texts
        c.create_node(NODE_HISTORY_TEXT, NodeKind::Text, NODE_ARENA_CONTAINER, 10)
            .patch_props(NODE_HISTORY_TEXT, PropList::new().token(PropId::Variant, TokenId::TypeCaption).tone(TokenId::TextMuted))
            .set_text(NODE_HISTORY_TEXT, "", 0)
            .create_node(NODE_ANALYSIS_TEXT, NodeKind::Text, NODE_ARENA_CONTAINER, 11)
            .patch_props(NODE_ANALYSIS_TEXT, PropList::new().token(PropId::Variant, TokenId::TypeCaption).tone(TokenId::TextSecondary))
            .set_text(NODE_ANALYSIS_TEXT, "", 0);

        // Voice & Video Section (exact conformance node layout!)
        c.create_node(NODE_VOICE_COL, NodeKind::Column, NODE_ARENA_CONTAINER, 12)
            .patch_props(NODE_VOICE_COL, PropList::new().gap(TokenId::SpaceXs).width_fill())
            .create_node(NODE_VOICE_STATUS, NodeKind::Text, NODE_VOICE_COL, 0)
            .patch_props(NODE_VOICE_STATUS, PropList::new().token(PropId::Variant, TokenId::TypeCaption).tone(TokenId::TextMuted))
            .set_text(NODE_VOICE_STATUS, "Voice: Disconnected", 0)
            .create_node(NODE_VOICE_BTNS, NodeKind::Row, NODE_VOICE_COL, 1)
            .patch_props(NODE_VOICE_BTNS, PropList::new().gap(TokenId::SpaceXs))
            .create_node(NODE_VIDEO_ROW, NodeKind::Row, NODE_ARENA_CONTAINER, 13)
            .patch_props(NODE_VIDEO_ROW, PropList::new().gap(TokenId::SpaceSm));

        self.arena_built = true;
    }

    fn push_game_ui(&mut self) {
        self.sync_clock_timer();
        let mut c = self.next_commit();
        self.patch_nav_bar(&mut c);
        c.set_text(NODE_AUTH_TEXT, &self.auth_line(), 0);

        if self.active_tab != Tab::Arena || !self.arena_built {
            c.send();
            return;
        }

        let turn_str = self.current_turn_str();
        let header = if self.mode == GameMode::OfflineAi {
            format!("Seq {} | Turn: {} | You: {} \u{00B7} AI {}", self.seq, turn_str, self.your_color, self.offline_ai_diff.elo())
        } else if self.mode == GameMode::Offline2P {
            format!("Seq {} | Turn: {} | You: {}", self.seq, turn_str, self.your_color)
        } else {
            format!("Seq {} | Turn: {} | You: {}", self.seq, turn_str, self.your_color)
        };
        c.set_text(NODE_HEADER_TEXT, &header, 0)
            .set_text(NODE_STATUS_TEXT, &self.computed_status_text(), 0);

        // Clock & material bar
        let mat = material_diff(&self.pos.board);
        let mat_txt = if mat > 0 { format!("W+{mat}") } else if mat < 0 { format!("B+{}", -mat) } else { "=".to_owned() };
        let clock_txt = if self.initial_time_ms > 0 {
            format!(
                "{} {} ({}) vs {} {} ({}) \u{00B7} {} \u{00B7} Mat {mat_txt}",
                self.white_name, format_clock_ms(self.white_rem_ms), self.white_elo,
                self.black_name, format_clock_ms(self.black_rem_ms), self.black_elo,
                self.time_control_key
            )
        } else {
            let (wr, _) = kid_rank(self.white_elo, self.lang);
            let (br, _) = kid_rank(self.black_elo, self.lang);
            format!("{wr} {} vs {br} {} \u{00B7} Mat {mat_txt}", self.white_name, self.black_name)
        };
        c.set_text(NODE_CLOCK_TEXT, &clock_txt, 0);

        let opening_txt = if let Some(op) = detect_opening(&self.moves_san) {
            let name = if self.lang == Lang::Vi { op.vi_name } else { op.en_name };
            format!("\u{1F4D8} {} {name}", op.eco)
        } else {
            String::new()
        };
        c.set_text(NODE_OPENING_TEXT, &opening_txt, 0);

        // Legal targets from selected square
        let mut legal_targets: Vec<usize> = Vec::new();
        if let Some(sel) = self.selected_sq {
            for mv in legal_moves_from(&self.pos, sel) {
                if !legal_targets.contains(&mv.to_idx) {
                    legal_targets.push(mv.to_idx);
                }
            }
        }

        for slot in 0..64usize {
            let alg_idx = if self.board_flipped { 63 - slot } else { slot };
            let r = slot / 8;
            let col = slot % 8;
            let p = self.pos.board[alg_idx];
            let is_sel = self.selected_sq == Some(alg_idx);
            let is_target = legal_targets.contains(&alg_idx);
            let is_hint = matches!(self.hint_move, Some((f, t)) if f == alg_idx || t == alg_idx);
            let is_premove = matches!(self.premove_queue, Some((f, t)) if f == alg_idx || t == alg_idx);
            let label = if is_sel {
                format!("[{}]", piece_symbol(p))
            } else if p != EMPTY {
                piece_symbol(p).to_owned()
            } else if is_target {
                "\u{2022}".to_owned()
            } else {
                String::new()
            };
            let is_light = (r + col) % 2 == 0;
            let variant = if is_sel || is_premove || is_hint {
                "danger"
            } else if is_light {
                "secondary"
            } else {
                "primary"
            };
            let aria = format!("square-{}", sq_name(alg_idx));
            let sq_id = NODE_SQ_BASE + slot as u32;
            c.patch_props(
                sq_id,
                PropList::new().label(label).str(PropId::AccessibilityLabel, aria).variant(variant),
            );
        }

        // Update draw button label
        let draw_lbl = match &self.draw_offer_by {
            Some(p) if p != &self.your_color => "Accept Draw",
            Some(_) => "Draw Sent",
            None => if self.lang == Lang::Vi { "C\u{1EA7}u h\u{00F2}a" } else { "Offer Draw" },
        };
        c.patch_props(NODE_BTN_DRAW, PropList::new().label(draw_lbl));

        // Update staged confirm move bar
        if let Some((f, t, pr)) = self.staged_move {
            let pr_s = pr.map(|b| format!("={}", b as char)).unwrap_or_default();
            c.set_text(NODE_CONFIRM_TEXT, &format!("Staged: {}->{}{pr_s}", sq_name(f), sq_name(t)), 0)
                .patch_props(NODE_BTN_CONFIRM_OK, PropList::new().disabled(false))
                .patch_props(NODE_BTN_CONFIRM_CANCEL, PropList::new().disabled(false));
        } else {
            c.set_text(NODE_CONFIRM_TEXT, "", 0)
                .patch_props(NODE_BTN_CONFIRM_OK, PropList::new().disabled(true))
                .patch_props(NODE_BTN_CONFIRM_CANCEL, PropList::new().disabled(true));
        }
        c.patch_props(NODE_CONFIRM_SWITCH, PropList::new().checked(self.confirm_move))
            .patch_props(NODE_PREMOVE_SWITCH, PropList::new().checked(self.premove_enabled));

        // Move history & reactions line
        let mut hist = String::new();
        let start_pair = self.moves_san.len().saturating_sub(12);
        let even_start = start_pair - (start_pair % 2);
        for i in even_start..self.moves_san.len() {
            if i % 2 == 0 {
                hist.push_str(&format!("{}. ", (i / 2) + 1));
            }
            hist.push_str(&self.moves_san[i]);
            hist.push(' ');
        }
        if let Some(last_rx) = self.reactions_feed.last() {
            hist.push_str(&format!(" | {last_rx}"));
        }
        c.set_text(NODE_HISTORY_TEXT, hist.trim(), 0)
            .set_text(NODE_ANALYSIS_TEXT, &self.analysis_summary, 0);

        // Promotion modal
        self.sync_promo_modal(&mut c);
        self.sync_help_modal(&mut c);
        c.send();
        self.emit_eval_surface();
    }

    fn sync_promo_modal(&self, c: &mut CommitBuilder) {
        let open = self.pending_promo.is_some();
        c.patch_props(NODE_PROMO_MODAL, PropList::new().open(open));
    }

    fn sync_help_modal(&self, c: &mut CommitBuilder) {
        let (title, body) = support_topic_answer(self.help_topic_idx, self.lang);
        c.patch_props(NODE_HELP_MODAL, PropList::new().open(self.help_modal_open))
            .set_text(NODE_HELP_TITLE, title, 0)
            .set_text(NODE_HELP_BODY, body, 0);
    }

    fn push_voice_ui(&mut self) {
        if self.active_tab != Tab::Arena || !self.arena_built {
            return;
        }
        let mut c = self.next_commit();
        let status = if !self.has_voice_room {
            "Voice: Unavailable on host".to_owned()
        } else if self.voice_connected {
            format!("Voice: Connected ({} in room)", self.voice_participants)
        } else {
            "Voice: Disconnected".to_owned()
        };
        c.set_text(NODE_VOICE_STATUS, &status, 0);

        // Rebuild voice buttons cleanly under NODE_VOICE_BTNS
        for id in self.live_voice_btns.drain(..) {
            c.destroy_subtree(id);
        }
        if self.has_voice_room {
            if !self.voice_connected {
                let bid = NODE_VOICE_BTN_BASE;
                c.create_node(bid, NodeKind::Button, NODE_VOICE_BTNS, 0)
                    .patch_props(bid, PropList::new().label("Join Voice").str(PropId::AccessibilityLabel, "Join Voice").variant("primary"))
                    .bind_handler(bid, EventKind::Press, H_VOICE_JOIN);
                self.live_voice_btns.push(bid);
            } else {
                let mic_lbl = if self.voice_mic_on { "Mic: On" } else { "Mic: Off" };
                let cam_lbl = if self.voice_cam_on { "Cam: On" } else { "Cam: Off" };
                let scr_lbl = if self.voice_screen_on { "Stop Screen" } else { "Share Screen" };
                let items = [
                    (0u32, "Leave Voice", "danger", H_VOICE_LEAVE),
                    (1u32, mic_lbl, if self.voice_mic_on { "primary" } else { "secondary" }, H_VOICE_MIC),
                    (2u32, cam_lbl, if self.voice_cam_on { "primary" } else { "secondary" }, H_VOICE_CAM),
                    (3u32, scr_lbl, if self.voice_screen_on { "primary" } else { "secondary" }, H_VOICE_SCREEN),
                ];
                for (idx, lbl, var, hid) in items {
                    let bid = NODE_VOICE_BTN_BASE + idx;
                    c.create_node(bid, NodeKind::Button, NODE_VOICE_BTNS, idx)
                        .patch_props(bid, PropList::new().label(lbl).str(PropId::AccessibilityLabel, lbl).variant(var))
                        .bind_handler(bid, EventKind::Press, hid);
                    self.live_voice_btns.push(bid);
                }
            }
        }

        // Rebuild VideoTile children under NODE_VIDEO_ROW
        for id in self.live_video_tiles.drain(..) {
            c.destroy_subtree(id);
        }
        if self.has_remote_video || self.has_voice_room {
            for (idx, tr) in self.remote_tracks.iter().take(4).enumerate() {
                let vid = NODE_VIDEO_TILE_BASE + idx as u32;
                let fit = if tr.is_screen { VideoFit::Contain } else { VideoFit::Cover };
                c.create_node(vid, NodeKind::VideoTile, NODE_VIDEO_ROW, idx as u32)
                    .patch_props(
                        vid,
                        PropList::new()
                            .width_dp(if tr.is_screen { 220.0 } else { 140.0 })
                            .height_dp(if tr.is_screen { 130.0 } else { 100.0 })
                            .str(PropId::TrackId, &tr.track_id)
                            .i32(PropId::VideoFit, fit as i32)
                            .i32(PropId::VideoQuality, VideoQuality::Auto as i32)
                            .bool(PropId::Mirror, false),
                    );
                self.live_video_tiles.push(vid);
            }
        }
        c.send();
    }

    fn switch_tab(&mut self, target: Tab) {
        if self.active_tab == target {
            return;
        }
        self.active_tab = target;
        let mut c = self.next_commit();
        // Destroy old dynamic panel and Arena subtree cleanly to keep live node count tiny & zero duplicate aria-labels.
        if self.dyn_panel_built {
            c.destroy_subtree(NODE_DYNAMIC_PANEL);
            self.dyn_panel_built = false;
        }
        if target != Tab::Arena && self.arena_built {
            c.destroy_subtree(NODE_ARENA_CONTAINER);
            self.arena_built = false;
            self.live_voice_btns.clear();
            self.live_video_tiles.clear();
        }
        if target == Tab::Arena && !self.arena_built {
            self.build_arena_subtree(&mut c);
        }
        self.patch_nav_bar(&mut c);
        c.send();

        match target {
            Tab::Arena => {
                self.push_game_ui();
                self.push_voice_ui();
            }
            Tab::Lobby => {
                self.render_lobby_tab();
                if !self.access_token.is_empty() && !self.offline_mode {
                    self.fetch_clan_lobby();
                }
            }
            Tab::Puzzles => {
                self.render_puzzles_tab();
            }
            Tab::EloTest => {
                if !self.elo_active && !self.elo_finished {
                    self.start_elo_test_local();
                } else {
                    self.render_elo_test_tab();
                }
            }
            Tab::Hof => {
                self.render_hof_tab();
                if !self.access_token.is_empty() && !self.offline_mode {
                    self.fetch_hof_data();
                }
            }
        }
    }

    fn render_lobby_tab(&mut self) {
        let vi = self.lang == Lang::Vi;
        let mut c = self.next_commit();
        if self.dyn_panel_built {
            c.destroy_subtree(NODE_DYNAMIC_PANEL);
        }
        self.dyn_panel_built = true;
        self.patch_nav_bar(&mut c);
        c.create_node(NODE_DYNAMIC_PANEL, NodeKind::Column, NODE_ROOT_COL, 2)
            .patch_props(NODE_DYNAMIC_PANEL, PropList::new().gap(TokenId::SpaceSm).width_fill());

        let mut slot = 0u32;

        // My Clan Rank Summary
        let (re, rt) = kid_rank(self.my_elo, self.lang);
        let card_id = self.alloc_dyn();
        let rank_txt = self.alloc_dyn();
        let test_txt = match self.best_test_elo {
            Some(v) => format!(" \u{00B7} Test ELO: {v}"),
            None => String::new(),
        };
        c.create_node(card_id, NodeKind::Column, NODE_DYNAMIC_PANEL, slot)
            .patch_props(card_id, PropList::new().padding(TokenId::SpaceSm).surface(TokenId::SurfaceCard).radius(TokenId::RadiusMd).gap(TokenId::SpaceXs).width_fill())
            .create_node(rank_txt, NodeKind::Text, card_id, 0)
            .set_text(
                rank_txt,
                &format!("{re} {} ({rt}) \u{00B7} ELO {} ({}W/{}L/{}D){test_txt}", self.display_name, self.my_elo, self.my_wins, self.my_losses, self.my_draws),
                0,
            );
        slot += 1;

        // AI & Quick Match Controls
        let ai_row = self.alloc_dyn();
        let ai_diff_btn = self.alloc_dyn();
        let tc_btn = self.alloc_dyn();
        let col_btn = self.alloc_dyn();
        let play_ai_offline = self.alloc_dyn();
        let play_2p = self.alloc_dyn();
        let tc_label = TIME_CONTROLS[self.lobby_tc_idx % TIME_CONTROLS.len()].0;
        let col_lbl = color_pref_label(self.lobby_color_idx);
        let ai_lbl = if vi { self.lobby_ai_diff.label_vi() } else { self.lobby_ai_diff.label_en() };

        c.create_node(ai_row, NodeKind::Row, NODE_DYNAMIC_PANEL, slot)
            .patch_props(ai_row, PropList::new().gap(TokenId::SpaceXs))
            .create_node(ai_diff_btn, NodeKind::Button, ai_row, 0)
            .patch_props(ai_diff_btn, PropList::new().label(ai_lbl).variant("secondary"))
            .bind_handler(ai_diff_btn, EventKind::Press, H_LOBBY_AI_DIFF_CYCLE)
            .create_node(tc_btn, NodeKind::Button, ai_row, 1)
            .patch_props(tc_btn, PropList::new().label(format!("\u{23F1} {tc_label}")).variant("secondary"))
            .bind_handler(tc_btn, EventKind::Press, H_LOBBY_TC_CYCLE)
            .create_node(col_btn, NodeKind::Button, ai_row, 2)
            .patch_props(col_btn, PropList::new().label(format!("Color: {col_lbl}")).variant("secondary"))
            .bind_handler(col_btn, EventKind::Press, H_LOBBY_COLOR_CYCLE)
            .create_node(play_ai_offline, NodeKind::Button, ai_row, 3)
            .patch_props(play_ai_offline, PropList::new().label(if vi { "Ch\u{01A1}i AI" } else { "Play AI (Local)" }).str(PropId::AccessibilityLabel, "Play AI (Local)").variant("primary"))
            .bind_handler(play_ai_offline, EventKind::Press, H_LOBBY_START_AI_OFFLINE)
            .create_node(play_2p, NodeKind::Button, ai_row, 4)
            .patch_props(play_2p, PropList::new().label("Local 2P").variant("secondary"))
            .bind_handler(play_2p, EventKind::Press, H_LOBBY_LOCAL_2P);
        slot += 1;

        // Online challenge / lobby actions
        let online_row = self.alloc_dyn();
        let b_ai_on = self.alloc_dyn();
        let b_open = self.alloc_dyn();
        let b_post = self.alloc_dyn();
        let b_ref = self.alloc_dyn();
        c.create_node(online_row, NodeKind::Row, NODE_DYNAMIC_PANEL, slot)
            .patch_props(online_row, PropList::new().gap(TokenId::SpaceXs))
            .create_node(b_ai_on, NodeKind::Button, online_row, 0)
            .patch_props(b_ai_on, PropList::new().label("Online AI").variant("secondary").disabled(self.offline_mode))
            .bind_handler(b_ai_on, EventKind::Press, H_LOBBY_START_AI_ONLINE)
            .create_node(b_open, NodeKind::Button, online_row, 1)
            .patch_props(b_open, PropList::new().label("Open Challenge").variant("primary").disabled(self.offline_mode))
            .bind_handler(b_open, EventKind::Press, H_LOBBY_OPEN_CHALLENGE)
            .create_node(b_post, NodeKind::Button, online_row, 2)
            .patch_props(b_post, PropList::new().label("Post Challenge Card").variant("secondary").disabled(!self.can_post_card))
            .bind_handler(b_post, EventKind::Press, H_LOBBY_POST_CHALLENGE_CARD)
            .create_node(b_ref, NodeKind::Button, online_row, 3)
            .patch_props(b_ref, PropList::new().label("Refresh Lobby").variant("secondary").disabled(self.offline_mode))
            .bind_handler(b_ref, EventKind::Press, H_LOBBY_REFRESH);
        slot += 1;

        // IME-safe Search Input
        let search_id = self.alloc_dyn();
        c.create_node(search_id, NodeKind::Input, NODE_DYNAMIC_PANEL, slot)
            .patch_props(search_id, PropList::new().placeholder(if vi { "T\u{00EC}m b\u{1EA1}n trong Clan..." } else { "Search Clan members..." }).width_fill())
            .set_text(search_id, &self.lobby_search, self.lobby_search_rev)
            .bind_handler(search_id, EventKind::Change, H_LOBBY_SEARCH_INPUT);
        slot += 1;

        if !self.lobby_msg.is_empty() {
            let msg_id = self.alloc_dyn();
            c.create_node(msg_id, NodeKind::Text, NODE_DYNAMIC_PANEL, slot)
                .patch_props(msg_id, PropList::new().token(PropId::Variant, TokenId::TypeCaption).tone(TokenId::StatusInfo))
                .set_text(msg_id, &self.lobby_msg, 0);
            slot += 1;
        }

        // Pending Challenges list
        let ch_hdr = self.alloc_dyn();
        c.create_node(ch_hdr, NodeKind::Text, NODE_DYNAMIC_PANEL, slot)
            .patch_props(ch_hdr, PropList::new().token(PropId::Variant, TokenId::TypeSubtitle))
            .set_text(ch_hdr, &format!("{} ({})", if vi { "L\u{1EDD}i m\u{1EDD}i th\u{00E1}ch \u{0111}\u{1EA5}u" } else { "Challenges" }, self.lobby_challenges.len()), 0);
        slot += 1;
        let challenges_snap: Vec<LobbyChallenge> = self.lobby_challenges.iter().take(6).cloned().collect();
        for (i, ch) in challenges_snap.iter().enumerate() {
            let row = self.alloc_dyn();
            let txt = self.alloc_dyn();
            let label = if ch.is_open {
                format!("Open {} \u{00B7} {}", ch.time_control, ch.challenger_name)
            } else {
                format!("1v1 {} \u{00B7} {}", ch.time_control, ch.challenger_name)
            };
            c.create_node(row, NodeKind::Row, NODE_DYNAMIC_PANEL, slot)
                .patch_props(row, PropList::new().gap(TokenId::SpaceXs).padding(TokenId::SpaceXs).surface(TokenId::SurfaceSubtle).radius(TokenId::RadiusSm).width_fill())
                .create_node(txt, NodeKind::Text, row, 0)
                .set_text(txt, &label, 0);
            if ch.challenger_id == self.user_id {
                let b = self.alloc_dyn();
                c.create_node(b, NodeKind::Button, row, 1)
                    .patch_props(b, PropList::new().label("Cancel").variant("danger"))
                    .bind_handler(b, EventKind::Press, H_CANCEL_CH_BASE + i as u32);
            } else {
                let ba = self.alloc_dyn();
                c.create_node(ba, NodeKind::Button, row, 1)
                    .patch_props(ba, PropList::new().label("Accept").str(PropId::AccessibilityLabel, format!("accept-challenge-{i}")).variant("primary"))
                    .bind_handler(ba, EventKind::Press, H_ACCEPT_CH_BASE + i as u32);
                if !ch.is_open && ch.opponent_id == self.user_id {
                    let bd = self.alloc_dyn();
                    c.create_node(bd, NodeKind::Button, row, 2)
                        .patch_props(bd, PropList::new().label("Decline").variant("secondary"))
                        .bind_handler(bd, EventKind::Press, H_DECLINE_CH_BASE + i as u32);
                }
            }
            slot += 1;
        }

        // Same Voice Room & Online Members
        let mem_hdr = self.alloc_dyn();
        c.create_node(mem_hdr, NodeKind::Text, NODE_DYNAMIC_PANEL, slot)
            .patch_props(mem_hdr, PropList::new().token(PropId::Variant, TokenId::TypeSubtitle))
            .set_text(mem_hdr, &format!("{} ({})", if vi { "Th\u{00E0}nh vi\u{00EA}n Clan" } else { "Clan Members" }, self.lobby_members.len()), 0);
        slot += 1;
        let members_snap: Vec<LobbyMember> = self.lobby_members.iter().take(10).cloned().collect();
        for (i, m) in members_snap.iter().enumerate() {
            let row = self.alloc_dyn();
            let txt = self.alloc_dyn();
            let tag = if m.same_voice { format!(" \u{1F3A4} {}", m.voice_label) } else { String::new() };
            c.create_node(row, NodeKind::Row, NODE_DYNAMIC_PANEL, slot)
                .patch_props(row, PropList::new().gap(TokenId::SpaceXs).padding(TokenId::SpaceXs).surface(TokenId::SurfaceSubtle).radius(TokenId::RadiusSm).width_fill())
                .create_node(txt, NodeKind::Text, row, 0)
                .set_text(txt, &format!("{} ({} ELO){tag}", m.display_name, m.elo), 0);
            if m.user_id != self.user_id {
                let cb = self.alloc_dyn();
                c.create_node(cb, NodeKind::Button, row, 1)
                    .patch_props(cb, PropList::new().label("Challenge").str(PropId::AccessibilityLabel, format!("challenge-{}", m.user_id)).variant("primary"))
                    .bind_handler(cb, EventKind::Press, H_CHALLENGE_MEMBER_BASE + i as u32);
            }
            slot += 1;
        }

        // Active Matches (Spectate!)
        let m_hdr = self.alloc_dyn();
        c.create_node(m_hdr, NodeKind::Text, NODE_DYNAMIC_PANEL, slot)
            .patch_props(m_hdr, PropList::new().token(PropId::Variant, TokenId::TypeSubtitle))
            .set_text(m_hdr, &format!("{} ({})", if vi { "B\u{00E0}n \u{0111}ang \u{0111}\u{1EA5}u" } else { "Live Matches" }, self.lobby_matches.len()), 0);
        slot += 1;
        let matches_snap: Vec<LobbyMatch> = self.lobby_matches.iter().take(6).cloned().collect();
        for (i, m) in matches_snap.iter().enumerate() {
            let row = self.alloc_dyn();
            let txt = self.alloc_dyn();
            let sb = self.alloc_dyn();
            c.create_node(row, NodeKind::Row, NODE_DYNAMIC_PANEL, slot)
                .patch_props(row, PropList::new().gap(TokenId::SpaceXs).width_fill())
                .create_node(txt, NodeKind::Text, row, 0)
                .set_text(txt, &format!("{} vs {} ({}, {} plies, {} watching)", m.white_name, m.black_name, m.tc, m.moves_count, m.spectators), 0)
                .create_node(sb, NodeKind::Button, row, 1)
                .patch_props(sb, PropList::new().label("Spectate").variant("secondary"))
                .bind_handler(sb, EventKind::Press, H_SPECTATE_MATCH_BASE + i as u32);
            slot += 1;
        }
        c.send();
    }

    fn filtered_puzzle_indices(&self) -> Vec<usize> {
        let want = match self.puz_filter { 1 => Some("starter"), 2 => Some("tactics"), 3 => Some("master"), _ => None };
        KID_PUZZLES.iter().enumerate()
            .filter(|(_, p)| want.map_or(true, |t| p.tier == t))
            .map(|(i, _)| i)
            .collect()
    }

    fn load_puzzle_at(&mut self, idx: usize) {
        let clamped = idx % KID_PUZZLES.len();
        self.puz_index = clamped;
        let p = &KID_PUZZLES[clamped];
        self.puz_pos = Position::from_fen(p.fen).unwrap_or_default();
        self.puz_step = 0;
        self.puz_selected = None;
        self.puz_hint = None;
        self.puz_solved_current = false;
        self.puz_status = p.prompt_vi.to_owned();
    }

    fn render_puzzles_tab(&mut self) {
        let vi = self.lang == Lang::Vi;
        let p = &KID_PUZZLES[self.puz_index % KID_PUZZLES.len()];
        let is_done = self.solved_puzzles.iter().any(|x| x == p.id);

        let mut c = self.next_commit();
        if self.dyn_panel_built { c.destroy_subtree(NODE_DYNAMIC_PANEL); }
        self.dyn_panel_built = true;
        self.patch_nav_bar(&mut c);
        c.create_node(NODE_DYNAMIC_PANEL, NodeKind::Column, NODE_ROOT_COL, 2)
            .patch_props(NODE_DYNAMIC_PANEL, PropList::new().gap(TokenId::SpaceXs).width_fill());

        // Filter row
        let frow = self.alloc_dyn();
        c.create_node(frow, NodeKind::Row, NODE_DYNAMIC_PANEL, 0).patch_props(frow, PropList::new().gap(TokenId::SpaceXs));
        for (i, (lbl, hid, fid)) in [
            ("All", H_PUZ_FILTER_ALL, 0u8),
            ("\u{1F331} Starter", H_PUZ_FILTER_STARTER, 1),
            ("\u{1F98A} Tactics", H_PUZ_FILTER_TACTICS, 2),
            ("\u{1F409} Master", H_PUZ_FILTER_MASTER, 3),
        ].into_iter().enumerate() {
            let b = self.alloc_dyn();
            c.create_node(b, NodeKind::Button, frow, i as u32)
                .patch_props(b, PropList::new().label(lbl).variant(if self.puz_filter == fid { "primary" } else { "secondary" }))
                .bind_handler(b, EventKind::Press, hid);
        }
        let daily_b = self.alloc_dyn();
        c.create_node(daily_b, NodeKind::Button, frow, 4)
            .patch_props(daily_b, PropList::new().label("Daily").variant("secondary"))
            .bind_handler(daily_b, EventKind::Press, H_PUZ_DAILY);

        let prog = self.alloc_dyn();
        let hdr = self.alloc_dyn();
        let st = self.alloc_dyn();
        c.create_node(prog, NodeKind::Text, NODE_DYNAMIC_PANEL, 1)
            .patch_props(prog, PropList::new().token(PropId::Variant, TokenId::TypeCaption).tone(TokenId::TextMuted))
            .set_text(prog, &format!("Solved {}/{} \u{00B7} \u{2B50} {} Stars", self.solved_puzzles.len(), KID_PUZZLES.len(), self.total_stars), 0)
            .create_node(hdr, NodeKind::Text, NODE_DYNAMIC_PANEL, 2)
            .patch_props(hdr, PropList::new().token(PropId::Variant, TokenId::TypeSubtitle))
            .set_text(hdr, &format!("#{} {} ({}){} \u{00B7} {}", p.order, p.title_vi, p.theme_vi, if is_done { " \u{2705}" } else { "" }, if p.white_to_move { "White" } else { "Black" }), 0)
            .create_node(st, NodeKind::Text, NODE_DYNAMIC_PANEL, 3)
            .set_text(st, if self.puz_status.is_empty() { p.prompt_vi } else { &self.puz_status }, 0);

        // 8x8 Puzzle Board
        let bcol = self.alloc_dyn();
        c.create_node(bcol, NodeKind::Column, NODE_DYNAMIC_PANEL, 4).patch_props(bcol, PropList::new().gap(TokenId::SpaceXs));
        let mut legal_targets: Vec<usize> = Vec::new();
        if let Some(sel) = self.puz_selected {
            for mv in legal_moves_from(&self.puz_pos, sel) { legal_targets.push(mv.to_idx); }
        }
        for r in 0..8usize {
            let rid = self.alloc_dyn();
            c.create_node(rid, NodeKind::Row, bcol, r as u32).patch_props(rid, PropList::new().gap(TokenId::SpaceXs));
            for col in 0..8usize {
                let idx = r * 8 + col;
                let sq = self.alloc_dyn();
                let piece = self.puz_pos.board[idx];
                let is_sel = self.puz_selected == Some(idx);
                let is_hint = matches!(self.puz_hint, Some((f, t)) if f == idx || t == idx);
                let lbl = if is_sel {
                    format!("[{}]", piece_symbol(piece))
                } else if piece != EMPTY {
                    piece_symbol(piece).to_owned()
                } else if legal_targets.contains(&idx) {
                    "\u{2022}".to_owned()
                } else {
                    String::new()
                };
                let var = if is_sel || is_hint { "danger" } else if (r + col) % 2 == 0 { "secondary" } else { "primary" };
                c.create_node(sq, NodeKind::Button, rid, col as u32)
                    .patch_props(sq, PropList::new().width_dp(40.0).height_dp(40.0).label(lbl).str(PropId::AccessibilityLabel, format!("puz-sq-{}", sq_name(idx))).variant(var))
                    .bind_handler(sq, EventKind::Press, H_PUZ_SQ_BASE + idx as u32);
            }
        }

        // Actions
        let arow = self.alloc_dyn();
        c.create_node(arow, NodeKind::Row, NODE_DYNAMIC_PANEL, 5).patch_props(arow, PropList::new().gap(TokenId::SpaceXs));
        for (i, (lbl, hid)) in [
            ("Prev", H_PUZ_PREV),
            ("Next", H_PUZ_NEXT),
            ("Retry", H_PUZ_RETRY),
            (if vi { "G\u{1EE3}i \u{00FD}" } else { "Hint" }, H_PUZ_HINT),
            ("Share Badge", H_PUZ_SHARE),
        ].into_iter().enumerate() {
            let b = self.alloc_dyn();
            c.create_node(b, NodeKind::Button, arow, i as u32)
                .patch_props(b, PropList::new().label(lbl).str(PropId::AccessibilityLabel, lbl).variant(if hid == H_PUZ_NEXT { "primary" } else { "secondary" }))
                .bind_handler(b, EventKind::Press, hid);
        }
        c.send();
    }

    fn start_elo_test_local(&mut self) {
        self.elo_active = true;
        self.elo_finished = false;
        self.elo_q_idx = 0;
        self.elo_puzzle_r = ELO_TEST_START_PUZZLE_RATING;
        self.elo_puzzle_rd = ELO_TEST_START_PUZZLE_RD;
        self.elo_correct = 0;
        self.elo_streak = 0;
        self.elo_last_score = None;
        self.elo_used.clear();
        let first = pick_adaptive_index(self.elo_puzzle_r, &self.elo_used, None, 0, 0);
        self.elo_used.push(first);
        self.elo_bank_idx = first;
        self.elo_step = 0;
        self.elo_pos = Position::from_fen(ELO_TEST_BANK[first].fen).unwrap_or_default();
        self.elo_selected = None;
        self.elo_status = format!("Find the strongest move for {}!", if ELO_TEST_BANK[first].white_to_move { "White" } else { "Black" });
        self.render_elo_test_tab();
    }

    fn render_elo_test_tab(&mut self) {
        let mut c = self.next_commit();
        if self.dyn_panel_built { c.destroy_subtree(NODE_DYNAMIC_PANEL); }
        self.dyn_panel_built = true;
        self.patch_nav_bar(&mut c);
        c.create_node(NODE_DYNAMIC_PANEL, NodeKind::Column, NODE_ROOT_COL, 2)
            .patch_props(NODE_DYNAMIC_PANEL, PropList::new().gap(TokenId::SpaceXs).width_fill());

        let cur_elo = puzzle_to_real_elo(self.elo_puzzle_r);
        let cur_margin = puzzle_rd_to_margin(self.elo_puzzle_rd);
        if self.elo_finished {
            let (be, bt, rec_ai) = elo_test_badge(cur_elo);
            let (cc, lichess, fide) = estimate_external_ratings(cur_elo);
            let fide_s = fide.map(|v| format!(" \u{00B7} FIDE ~{v}")).unwrap_or_default();
            let t1 = self.alloc_dyn();
            let t2 = self.alloc_dyn();
            let row = self.alloc_dyn();
            let b_restart = self.alloc_dyn();
            let b_ai = self.alloc_dyn();
            let b_opp = self.alloc_dyn();
            let b_share = self.alloc_dyn();
            c.create_node(t1, NodeKind::Text, NODE_DYNAMIC_PANEL, 0)
                .patch_props(t1, PropList::new().token(PropId::Variant, TokenId::TypeTitle))
                .set_text(t1, &format!("{be} Test ELO: {cur_elo} \u{00B1} {cur_margin} ({bt})"), 0)
                .create_node(t2, NodeKind::Text, NODE_DYNAMIC_PANEL, 1)
                .set_text(t2, &format!("Score: {}/{} \u{00B7} Chess.com ~{cc} \u{00B7} Lichess ~{lichess}{fide_s} \u{00B7} Recommended AI: {}", self.elo_correct, ELO_TEST_TOTAL_QUESTIONS, rec_ai.label_en()), 0)
                .create_node(row, NodeKind::Row, NODE_DYNAMIC_PANEL, 2).patch_props(row, PropList::new().gap(TokenId::SpaceXs))
                .create_node(b_restart, NodeKind::Button, row, 0).patch_props(b_restart, PropList::new().label("Retake Test").variant("secondary")).bind_handler(b_restart, EventKind::Press, H_ELO_START)
                .create_node(b_ai, NodeKind::Button, row, 1).patch_props(b_ai, PropList::new().label("Play Rec AI").variant("primary")).bind_handler(b_ai, EventKind::Press, H_ELO_PLAY_REC_AI)
                .create_node(b_opp, NodeKind::Button, row, 2).patch_props(b_opp, PropList::new().label("Find Opponents").variant("secondary").disabled(self.offline_mode)).bind_handler(b_opp, EventKind::Press, H_ELO_FIND_OPP)
                .create_node(b_share, NodeKind::Button, row, 3).patch_props(b_share, PropList::new().label("Share ELO").variant("secondary").disabled(!self.can_post_card)).bind_handler(b_share, EventKind::Press, H_ELO_SHARE);
            let opp_snap: Vec<String> = self.elo_opponents.iter().take(5).cloned().collect();
            for (i, line) in opp_snap.iter().enumerate() {
                let tid = self.alloc_dyn();
                c.create_node(tid, NodeKind::Text, NODE_DYNAMIC_PANEL, 3 + i as u32).set_text(tid, line, 0);
            }
            c.send();
            return;
        }

        let item = &ELO_TEST_BANK[self.elo_bank_idx % ELO_TEST_BANK.len()];
        let hdr = self.alloc_dyn();
        let st = self.alloc_dyn();
        c.create_node(hdr, NodeKind::Text, NODE_DYNAMIC_PANEL, 0)
            .patch_props(hdr, PropList::new().token(PropId::Variant, TokenId::TypeSubtitle))
            .set_text(hdr, &format!("Q{}/{} \u{00B7} Est. {cur_elo} \u{00B1} {cur_margin} ELO \u{00B7} {} (Lichess {})", self.elo_q_idx + 1, ELO_TEST_TOTAL_QUESTIONS, if item.is_decision { "Decision" } else { "Tactics" }, item.rating), 0)
            .create_node(st, NodeKind::Text, NODE_DYNAMIC_PANEL, 1)
            .set_text(st, &self.elo_status, 0);

        let bcol = self.alloc_dyn();
        c.create_node(bcol, NodeKind::Column, NODE_DYNAMIC_PANEL, 2).patch_props(bcol, PropList::new().gap(TokenId::SpaceXs));
        let setup_to = parse_uci(item.setup_move).map(|(_, t, _)| t);
        let mut legal_targets: Vec<usize> = Vec::new();
        if let Some(sel) = self.elo_selected {
            for mv in legal_moves_from(&self.elo_pos, sel) { legal_targets.push(mv.to_idx); }
        }
        for r in 0..8usize {
            let rid = self.alloc_dyn();
            c.create_node(rid, NodeKind::Row, bcol, r as u32).patch_props(rid, PropList::new().gap(TokenId::SpaceXs));
            for col in 0..8usize {
                let idx = r * 8 + col;
                let sq = self.alloc_dyn();
                let piece = self.elo_pos.board[idx];
                let is_sel = self.elo_selected == Some(idx);
                let is_setup = setup_to == Some(idx);
                let lbl = if is_sel {
                    format!("[{}]", piece_symbol(piece))
                } else if piece != EMPTY {
                    piece_symbol(piece).to_owned()
                } else if legal_targets.contains(&idx) {
                    "\u{2022}".to_owned()
                } else {
                    String::new()
                };
                let var = if is_sel || is_setup { "danger" } else if (r + col) % 2 == 0 { "secondary" } else { "primary" };
                c.create_node(sq, NodeKind::Button, rid, col as u32)
                    .patch_props(sq, PropList::new().width_dp(40.0).height_dp(40.0).label(lbl).str(PropId::AccessibilityLabel, format!("elo-sq-{}", sq_name(idx))).variant(var))
                    .bind_handler(sq, EventKind::Press, H_ELO_SQ_BASE + idx as u32);
            }
        }
        let arow = self.alloc_dyn();
        let b_skip = self.alloc_dyn();
        let b_restart = self.alloc_dyn();
        c.create_node(arow, NodeKind::Row, NODE_DYNAMIC_PANEL, 3).patch_props(arow, PropList::new().gap(TokenId::SpaceXs))
            .create_node(b_skip, NodeKind::Button, arow, 0).patch_props(b_skip, PropList::new().label("Skip Question").str(PropId::AccessibilityLabel, "Skip Question").variant("secondary")).bind_handler(b_skip, EventKind::Press, H_ELO_SKIP)
            .create_node(b_restart, NodeKind::Button, arow, 1).patch_props(b_restart, PropList::new().label("Restart").variant("secondary")).bind_handler(b_restart, EventKind::Press, H_ELO_START);
        c.send();
    }

    fn render_hof_tab(&mut self) {
        let mut c = self.next_commit();
        if self.dyn_panel_built { c.destroy_subtree(NODE_DYNAMIC_PANEL); }
        self.dyn_panel_built = true;
        self.patch_nav_bar(&mut c);
        c.create_node(NODE_DYNAMIC_PANEL, NodeKind::Column, NODE_ROOT_COL, 2)
            .patch_props(NODE_DYNAMIC_PANEL, PropList::new().gap(TokenId::SpaceXs).width_fill());

        let srow = self.alloc_dyn();
        c.create_node(srow, NodeKind::Row, NODE_DYNAMIC_PANEL, 0).patch_props(srow, PropList::new().gap(TokenId::SpaceXs));
        for (i, (lbl, sv, hid)) in [
            ("PvP Ranking", HofSubView::Pvp, H_HOF_PVP),
            ("Test ELO", HofSubView::TestElo, H_HOF_TEST),
            ("Recent", HofSubView::Recent, H_HOF_RECENT),
            ("Badges", HofSubView::Badges, H_HOF_BADGES),
        ].into_iter().enumerate() {
            let b = self.alloc_dyn();
            c.create_node(b, NodeKind::Button, srow, i as u32)
                .patch_props(b, PropList::new().label(lbl).variant(if self.hof_sub == sv { "primary" } else { "secondary" }))
                .bind_handler(b, EventKind::Press, hid);
        }

        let mut slot = 1u32;
        match self.hof_sub {
            HofSubView::Pvp => {
                if self.lb_pvp.is_empty() {
                    let (re, rt) = kid_rank(self.my_elo, self.lang);
                    let t = self.alloc_dyn();
                    c.create_node(t, NodeKind::Text, NODE_DYNAMIC_PANEL, slot)
                        .set_text(t, &format!("#1 {re} {} \u{2014} {} ELO ({rt})", self.display_name, self.my_elo), 0);
                } else {
                    let snap: Vec<LeaderboardRow> = self.lb_pvp.iter().take(10).cloned().collect();
                    for row in &snap {
                        let t = self.alloc_dyn();
                        c.create_node(t, NodeKind::Text, NODE_DYNAMIC_PANEL, slot)
                            .set_text(t, &format!("#{} {} \u{2014} {} ELO ({})", row.rank, row.display_name, row.elo, row.record), 0);
                        slot += 1;
                    }
                }
            }
            HofSubView::TestElo => {
                if self.lb_test.is_empty() {
                    let t = self.alloc_dyn();
                    let s = match self.best_test_elo {
                        Some(v) => format!("Your Best Test ELO: {v}"),
                        None => "Take the ELO Test to appear on the leaderboard!".to_owned(),
                    };
                    c.create_node(t, NodeKind::Text, NODE_DYNAMIC_PANEL, slot).set_text(t, &s, 0);
                } else {
                    let snap: Vec<LeaderboardRow> = self.lb_test.iter().take(10).cloned().collect();
                    for row in &snap {
                        let t = self.alloc_dyn();
                        c.create_node(t, NodeKind::Text, NODE_DYNAMIC_PANEL, slot)
                            .set_text(t, &format!("#{} {} \u{2014} {} Test ELO", row.rank, row.display_name, row.elo), 0);
                        slot += 1;
                    }
                }
            }
            HofSubView::Recent => {
                if self.recent_matches.is_empty() {
                    let t = self.alloc_dyn();
                    c.create_node(t, NodeKind::Text, NODE_DYNAMIC_PANEL, slot).set_text(t, "No completed Clan matches yet.", 0);
                } else {
                    let snap: Vec<RecentMatchRow> = self.recent_matches.iter().take(10).cloned().collect();
                    for rm in &snap {
                        let t = self.alloc_dyn();
                        c.create_node(t, NodeKind::Text, NODE_DYNAMIC_PANEL, slot)
                            .set_text(t, &format!("{} vs {} \u{00B7} {} ({})", rm.white, rm.black, rm.outcome, rm.tc), 0);
                        slot += 1;
                    }
                }
            }
            HofSubView::Badges => {
                let badges = compute_badges(
                    self.my_games, self.my_wins, self.my_streak, self.my_elo,
                    self.solved_puzzles.len(), self.test_elo_attempts, self.lang,
                );
                for b in badges {
                    let t = self.alloc_dyn();
                    let mark = if b.unlocked { "\u{2705}" } else { "\u{1F512}" };
                    c.create_node(t, NodeKind::Text, NODE_DYNAMIC_PANEL, slot)
                        .set_text(t, &format!("{mark} {} {} ({})", b.emoji, b.title, b.progress), 0);
                    slot += 1;
                }
            }
        }
        c.send();
    }

    // --- Network helpers ---
    fn auth_headers(&self) -> [(&'static str, String); 2] {
        [
            ("Authorization", format!("Bearer {}", self.access_token)),
            ("content-type", "application/json".to_owned()),
        ]
    }

    fn dispatch_action(&mut self, action: PendingAction, reset_refresh_guard: bool) {
        if self.offline_mode || self.mode != GameMode::Online {
            return;
        }
        if self.access_token.is_empty() {
            self.pending_action = Some(action);
            if !self.refreshing_auth {
                self.refreshing_auth = true;
                self.host_session_req_id = self.caps.auth_get_host_session(false);
            }
            return;
        }
        if reset_refresh_guard {
            self.refreshed_for_pending = false;
        }
        self.pending_action = Some(action.clone());
        let auth_val = format!("Bearer {}", self.access_token);
        let req_id = match action {
            PendingAction::GetState => {
                let url = self.game_api_url("");
                self.caps.net_fetch(&url, "GET", &[("Authorization", &auth_val)], None)
            }
            PendingAction::Move { from, to, promo, expected_seq } => {
                let url = self.game_api_url("/move");
                let body = match promo {
                    Some(pr) => format!(
                        r#"{{"from":{},"to":{},"expectedSeq":{},"promotion":{}}}"#,
                        json_escape(&from), json_escape(&to), expected_seq, json_escape(&(pr as char).to_string())
                    ),
                    None => format!(
                        r#"{{"from":{},"to":{},"expectedSeq":{}}}"#,
                        json_escape(&from), json_escape(&to), expected_seq
                    ),
                };
                self.caps.net_fetch(&url, "POST", &[("Authorization", &auth_val), ("content-type", "application/json")], Some(&body))
            }
            PendingAction::Resign => {
                let url = self.game_api_url("/resign");
                self.caps.net_fetch(&url, "POST", &[("Authorization", &auth_val), ("content-type", "application/json")], Some("{}"))
            }
            PendingAction::Rematch => {
                let url = self.game_api_url("/rematch");
                self.caps.net_fetch(&url, "POST", &[("Authorization", &auth_val), ("content-type", "application/json")], Some("{}"))
            }
            PendingAction::DrawOfferOrAccept => {
                let url = self.game_api_url("/draw");
                let act = match &self.draw_offer_by {
                    Some(p) if p != &self.your_color => "accept",
                    _ => "offer",
                };
                let body = format!(r#"{{"action":{}}}"#, json_escape(act));
                self.caps.net_fetch(&url, "POST", &[("Authorization", &auth_val), ("content-type", "application/json")], Some(&body))
            }
            PendingAction::Reaction(txt) => {
                let url = self.game_api_url("/reaction");
                let body = format!(r#"{{"content":{},"kind":"emoji"}}"#, json_escape(&txt));
                self.caps.net_fetch(&url, "POST", &[("Authorization", &auth_val), ("content-type", "application/json")], Some(&body))
            }
        };
        self.game_req_id = req_id;
        self.game_req_in_flight = true;
    }

    fn fetch_clan_lobby(&mut self) {
        if self.access_token.is_empty() || self.offline_mode { return; }
        let hdrs = self.auth_headers();
        let url = format!("{CHESS_API_ORIGIN}/v1/clan/lobby?q={}", url_encode_segment(&self.lobby_search));
        self.side_req_id = self.caps.net_fetch(&url, "GET", &[("Authorization", &hdrs[0].1)], None);
        self.side_req_kind = 1;
    }

    fn fetch_hof_data(&mut self) {
        if self.access_token.is_empty() || self.offline_mode { return; }
        let hdrs = self.auth_headers();
        match self.hof_sub {
            HofSubView::Pvp => {
                let url = format!("{CHESS_API_ORIGIN}/v1/clan/leaderboard?type=pvp&page=1&limit=10");
                self.side_req_id = self.caps.net_fetch(&url, "GET", &[("Authorization", &hdrs[0].1)], None);
                self.side_req_kind = 5;
            }
            HofSubView::TestElo => {
                let url = format!("{CHESS_API_ORIGIN}/v1/clan/leaderboard?type=elo-test&page=1&limit=10");
                self.side_req_id = self.caps.net_fetch(&url, "GET", &[("Authorization", &hdrs[0].1)], None);
                self.side_req_kind = 6;
            }
            HofSubView::Recent => {
                let url = format!("{CHESS_API_ORIGIN}/v1/clan/matches?page=1&limit=10");
                self.side_req_id = self.caps.net_fetch(&url, "GET", &[("Authorization", &hdrs[0].1)], None);
                self.side_req_kind = 7;
            }
            HofSubView::Badges => {}
        }
    }

    fn apply_game_state_json(&mut self, body_json: &str) {
        let Some(data) = parse_json(body_json) else { return; };
        let prev_seq = self.seq;
        if let Some(s) = data.get("seq").and_then(|v| v.as_i64()) { self.seq = s as u32; }
        let white_turn = data.get("turn").and_then(|v| v.as_str()).unwrap_or("white") != "black";
        if let Some(c) = data.get("yourColor").and_then(|v| v.as_str()) { self.your_color = c.to_owned(); }
        self.last_move = data.get("lastMove").and_then(|v| v.as_str()).map(str::to_owned);
        self.last_move_san = data.get("lastMoveSan").and_then(|v| v.as_str()).map(str::to_owned);
        self.server_status = data.get("status").and_then(|v| v.as_str()).unwrap_or("").to_owned();
        if let Some(o) = data.get("outcome").and_then(|v| v.as_str()) { self.outcome = o.to_owned(); }
        self.winner = data.get("winner").and_then(|v| v.as_str()).map(str::to_owned);
        self.in_check = data.get("inCheck").and_then(|v| v.as_str()).map(str::to_owned);

        let mut board_codes = Vec::with_capacity(64);
        if let Some(arr) = data.get("board").and_then(|v| v.as_array()) {
            for cell in arr {
                board_codes.push(cell.as_str().unwrap_or("").to_owned());
            }
        }
        let mut castling = CastlingRights::initial();
        if let Some(cv) = data.get("castling") {
            castling.w_k = cv.get("wK").and_then(|v| v.as_bool()).unwrap_or(true);
            castling.w_q = cv.get("wQ").and_then(|v| v.as_bool()).unwrap_or(true);
            castling.b_k = cv.get("bK").and_then(|v| v.as_bool()).unwrap_or(true);
            castling.b_q = cv.get("bQ").and_then(|v| v.as_bool()).unwrap_or(true);
        }
        let ep = data.get("enPassant").and_then(|v| v.as_str()).and_then(sq_index).map(|i| i as u8);
        let half = data.get("halfMoveClock").and_then(|v| v.as_i64()).unwrap_or(0) as u16;
        let full = data.get("fullMoveNumber").and_then(|v| v.as_i64()).unwrap_or(1) as u16;
        if board_codes.len() == 64 {
            self.pos = Position::from_string_board(&board_codes, white_turn, castling, ep, half, full);
        }
        if let Some(rk) = data.get("voiceRoomKey").and_then(|v| v.as_str()) {
            if !rk.is_empty() { self.voice_room_key = rk.to_owned(); }
        }
        if let Some(pl) = data.get("players") {
            if let Some(wn) = pl.get("white").and_then(|w| w.get("displayName")).and_then(|v| v.as_str()) { self.white_name = wn.to_owned(); }
            if let Some(bn) = pl.get("black").and_then(|b| b.get("displayName")).and_then(|v| v.as_str()) { self.black_name = bn.to_owned(); }
        }
        if let Some(harr) = data.get("history").and_then(|v| v.as_array()) {
            self.moves_san.clear();
            self.moves_uci.clear();
            for h in harr {
                if let Some(s) = h.get("san").and_then(|v| v.as_str()) { self.moves_san.push(s.to_owned()); }
                if let (Some(f), Some(t)) = (h.get("from").and_then(|v| v.as_str()).and_then(sq_index), h.get("to").and_then(|v| v.as_str()).and_then(sq_index)) {
                    let pr = h.get("promotion").and_then(|v| v.as_str()).and_then(|s| s.bytes().next()).unwrap_or(0);
                    self.moves_uci.push((f, t, pr));
                }
            }
        }
        if let Some(cc) = data.get("clanChess") {
            if let Some(k) = cc.get("timeControlKey").and_then(|v| v.as_str()) { self.time_control_key = k.to_owned(); }
            if let Some(v) = cc.get("initialTimeMs").and_then(|x| x.as_i64()) { self.initial_time_ms = v; }
            if let Some(v) = cc.get("incrementMs").and_then(|x| x.as_i64()) { self.increment_ms = v; }
            if let Some(v) = cc.get("whiteRemainingMs").and_then(|x| x.as_i64()) { self.white_rem_ms = v; }
            if let Some(v) = cc.get("blackRemainingMs").and_then(|x| x.as_i64()) { self.black_rem_ms = v; }
            if let Some(v) = cc.get("whiteElo").and_then(|x| x.as_i64()) { self.white_elo = v as i32; }
            if let Some(v) = cc.get("blackElo").and_then(|x| x.as_i64()) { self.black_elo = v as i32; }
            if let Some(v) = cc.get("evalWhiteCp").and_then(|x| x.as_i64()) { self.eval_white_cp = v as i32; }
            self.draw_offer_by = cc.get("drawOfferBy").and_then(|v| v.as_str()).map(str::to_owned);
            if let Some(rxs) = cc.get("reactions").and_then(|v| v.as_array()) {
                self.reactions_feed.clear();
                for rx in rxs {
                    if let (Some(n), Some(ct)) = (rx.get("senderName").and_then(|v| v.as_str()), rx.get("content").and_then(|v| v.as_str())) {
                        self.reactions_feed.push(format!("{n}: {ct}"));
                    }
                }
            }
            if let Some(cs) = cc.get("clanSummary") {
                if let Some(e) = cs.get("myElo").and_then(|v| v.as_i64()) { self.my_elo = e as i32; }
            }
        } else {
            self.eval_white_cp = evaluate_white_cp(&self.pos, 0);
        }

        if self.seq != prev_seq {
            self.selected_sq = None;
            self.hint_move = None;
            self.status_override = None;
        }
        self.last_clock_tick_ms = now_ms();

        // Execute queued premove if it's now our turn!
        if self.outcome == "playing" && self.current_turn_str() == self.your_color {
            if let Some((pf, pt)) = self.premove_queue.take() {
                let legals = legal_moves_from(&self.pos, pf);
                let target = resolve_king_rook_castle(&self.pos, pf, pt);
                if legals.iter().any(|m| m.to_idx == target) {
                    self.dispatch_action(
                        PendingAction::Move { from: sq_name(pf), to: sq_name(target), promo: None, expected_seq: self.seq },
                        true,
                    );
                }
            }
        }
        self.push_game_ui();
    }

    fn start_offline_game(&mut self, ai_diff: Option<AiDifficulty>) {
        self.mode = if ai_diff.is_some() { GameMode::OfflineAi } else { GameMode::Offline2P };
        if let Some(d) = ai_diff { self.offline_ai_diff = d; }
        self.pos = Position::initial();
        self.seq = 1;
        self.your_color = "white".to_owned();
        self.last_move = None;
        self.last_move_san = None;
        self.moves_san.clear();
        self.moves_uci.clear();
        self.outcome = "playing".to_owned();
        self.winner = None;
        self.in_check = None;
        self.draw_offer_by = None;
        self.selected_sq = None;
        self.hint_move = None;
        self.staged_move = None;
        self.premove_queue = None;
        self.pending_promo = None;
        self.analysis_summary.clear();
        self.eval_white_cp = 0;
        self.initial_time_ms = 0;
        self.white_name = self.display_name.clone();
        self.white_elo = self.my_elo;
        if let Some(d) = ai_diff {
            self.black_name = if self.lang == Lang::Vi { d.label_vi().to_owned() } else { d.label_en().to_owned() };
            self.black_elo = d.elo();
            self.server_status = format!("Offline vs {} \u{00B7} Your turn", self.black_name);
        } else {
            self.black_name = "Player 2".to_owned();
            self.black_elo = 800;
            self.server_status = "Local 2P \u{00B7} White to move".to_owned();
        }
        self.status_override = None;
        self.active_tab = Tab::Arena;
        if !self.arena_built {
            let mut c = self.next_commit();
            if self.dyn_panel_built {
                c.destroy_subtree(NODE_DYNAMIC_PANEL);
                self.dyn_panel_built = false;
            }
            self.build_arena_subtree(&mut c);
            c.send();
        }
        self.push_game_ui();
        self.push_voice_ui();
    }

    fn execute_local_move(&mut self, from_idx: usize, to_idx: usize, promo: Option<u8>) {
        let legals = legal_moves_from(&self.pos, from_idx);
        let all = crate::rules::all_legal_moves(&self.pos);
        let Some(mv) = legals.iter().find(|m| m.to_idx == to_idx && promo.map_or(m.promotion == 0 || m.promotion == b'Q', |p| m.promotion == p)).cloned() else {
            self.status_override = Some(format!("Illegal move: {}->{}", sq_name(from_idx), sq_name(to_idx)));
            self.selected_sq = None;
            self.push_game_ui();
            return;
        };
        let (next_pos, san, outcome) = apply_move_with_san(&self.pos, &mv, &all);
        self.pos = next_pos;
        self.seq += 1;
        self.last_move = Some(format!("{}->{}", sq_name(from_idx), sq_name(to_idx)));
        self.last_move_san = Some(san.clone());
        self.moves_san.push(san);
        self.moves_uci.push((from_idx, to_idx, mv.promotion));
        self.outcome = outcome.as_str().to_owned();
        self.winner = outcome.winner().map(str::to_owned);
        self.selected_sq = None;
        self.hint_move = None;
        self.status_override = None;
        self.eval_white_cp = evaluate_white_cp(&self.pos, 0);

        if outcome != Outcome::Playing {
            self.my_games += 1;
            match outcome.winner() {
                Some("white") => { self.my_wins += 1; self.my_streak += 1; }
                Some("black") => { self.my_losses += 1; self.my_streak = 0; }
                _ => { self.my_draws += 1; self.my_streak = 0; }
            }
            self.save_local_profile();
            self.push_game_ui();
            return;
        }

        if self.mode == GameMode::OfflineAi && !self.pos.white_turn {
            self.server_status = format!("{} thinking...", self.black_name);
            self.push_game_ui();
            let _ = schedule_timer(AI_TIMER_ID, AI_DELAY_MS, false);
        } else {
            self.server_status = format!("{} to move", cap_color(self.current_turn_str()));
            self.push_game_ui();
        }
    }

    fn execute_offline_ai_reply(&mut self) {
        if self.mode != GameMode::OfflineAi || self.outcome != "playing" || self.pos.white_turn {
            return;
        }
        let Some(mv) = choose_ai_move(&self.pos, self.offline_ai_diff, 12) else { return; };
        let all = crate::rules::all_legal_moves(&self.pos);
        let (next_pos, san, outcome) = apply_move_with_san(&self.pos, &mv, &all);
        self.pos = next_pos;
        self.seq += 1;
        self.last_move = Some(format!("{}->{}", sq_name(mv.from_idx), sq_name(mv.to_idx)));
        self.last_move_san = Some(san.clone());
        self.moves_san.push(san);
        self.moves_uci.push((mv.from_idx, mv.to_idx, mv.promotion));
        self.outcome = outcome.as_str().to_owned();
        self.winner = outcome.winner().map(str::to_owned);
        self.eval_white_cp = evaluate_white_cp(&self.pos, 0);
        if outcome != Outcome::Playing {
            self.my_games += 1;
            if outcome.winner() == Some("black") { self.my_losses += 1; self.my_streak = 0; }
            else { self.my_draws += 1; }
            self.save_local_profile();
        } else {
            self.server_status = "Your turn".to_owned();
        }
        self.push_game_ui();
    }

    fn submit_move_intent(&mut self, from_idx: usize, to_idx: usize, promo: Option<u8>) {
        if self.mode != GameMode::Online {
            self.execute_local_move(from_idx, to_idx, promo);
            return;
        }
        self.dispatch_action(
            PendingAction::Move {
                from: sq_name(from_idx),
                to: sq_name(to_idx),
                promo,
                expected_seq: self.seq,
            },
            true,
        );
    }

    fn handle_square_press(&mut self, slot: usize) {
        let alg_idx = if self.board_flipped { 63 - slot } else { slot };
        if self.mode == GameMode::Online && self.your_color == "spectator" {
            self.status_override = Some("Spectating live match \u{2014} moves are disabled".to_owned());
            self.push_game_ui();
            return;
        }
        if self.outcome != "playing" {
            self.status_override = Some("Game over \u{2014} click Rematch to play again".to_owned());
            self.push_game_ui();
            return;
        }
        let my_white = if self.mode == GameMode::Offline2P {
            self.pos.white_turn
        } else {
            self.your_color == "white"
        };
        let is_my_turn = self.mode == GameMode::Offline2P || self.current_turn_str() == self.your_color;

        if !is_my_turn {
            if self.premove_enabled {
                if let Some(sel) = self.selected_sq {
                    if crate::rules::is_valid_premove_geometry(&self.pos, sel, alg_idx, my_white) {
                        self.premove_queue = Some((sel, alg_idx));
                        self.status_override = Some(format!("Premove queued: {}->{}", sq_name(sel), sq_name(alg_idx)));
                    }
                    self.selected_sq = None;
                } else if piece_is_color(self.pos.board[alg_idx], my_white) {
                    self.selected_sq = Some(alg_idx);
                    self.status_override = Some(format!("Selected {} for premove", sq_name(alg_idx)));
                }
                self.push_game_ui();
                return;
            }
            self.status_override = Some(format!("Waiting for {}", cap_color(self.current_turn_str())));
            self.push_game_ui();
            return;
        }

        if let Some(sel) = self.selected_sq {
            if sel == alg_idx {
                self.selected_sq = None;
                self.status_override = None;
                self.push_game_ui();
                return;
            }
            let castle_norm = resolve_king_rook_castle(&self.pos, sel, alg_idx);
            // Switching selection to another own piece (unless clicking own rook to castle!)
            if castle_norm == alg_idx && piece_is_color(self.pos.board[alg_idx], self.pos.white_turn) {
                let legals = legal_moves_from(&self.pos, alg_idx);
                if legals.is_empty() {
                    self.selected_sq = None;
                    self.status_override = Some(format!("No legal moves from {}", sq_name(alg_idx)));
                } else {
                    self.selected_sq = Some(alg_idx);
                    self.status_override = Some(format!("Selected {} ({} moves)", sq_name(alg_idx), legals.len()));
                }
                self.push_game_ui();
                return;
            }
            let legals = legal_moves_from(&self.pos, sel);
            let matched: Vec<_> = legals.iter().filter(|m| m.to_idx == castle_norm).collect();
            if matched.is_empty() {
                self.selected_sq = None;
                self.status_override = Some(format!("Illegal move: {}->{}", sq_name(sel), sq_name(alg_idx)));
                self.push_game_ui();
                return;
            }
            if matched.iter().any(|m| m.promotion != 0) {
                self.pending_promo = Some((sel, castle_norm));
                self.selected_sq = None;
                self.push_game_ui();
                return;
            }
            if self.confirm_move {
                self.staged_move = Some((sel, castle_norm, None));
                self.selected_sq = None;
                self.push_game_ui();
                return;
            }
            self.selected_sq = None;
            self.status_override = None;
            self.submit_move_intent(sel, castle_norm, None);
            return;
        }

        if self.pos.board[alg_idx] == EMPTY {
            self.status_override = Some(format!("No piece on {}", sq_name(alg_idx)));
            self.push_game_ui();
            return;
        }
        if !piece_is_color(self.pos.board[alg_idx], self.pos.white_turn) {
            self.status_override = Some(format!("Select a {} piece", self.current_turn_str()));
            self.push_game_ui();
            return;
        }
        let legals = legal_moves_from(&self.pos, alg_idx);
        if legals.is_empty() {
            self.status_override = Some(format!("No legal moves from {}", sq_name(alg_idx)));
        } else {
            self.selected_sq = Some(alg_idx);
            self.status_override = Some(format!("Selected {} ({} moves)", sq_name(alg_idx), legals.len()));
        }
        self.push_game_ui();
    }

    fn handle_puzzle_square(&mut self, idx: usize) {
        if self.puz_solved_current { return; }
        let p = &KID_PUZZLES[self.puz_index % KID_PUZZLES.len()];
        if let Some(sel) = self.puz_selected {
            if sel == idx {
                self.puz_selected = None;
                self.render_puzzles_tab();
                return;
            }
            let target = resolve_king_rook_castle(&self.puz_pos, sel, idx);
            let legals = legal_moves_from(&self.puz_pos, sel);
            let expected_uci = p.solution.get(self.puz_step).copied().unwrap_or("");
            let Some((ef, et, ep)) = parse_uci(expected_uci) else { return; };
            if sel == ef && target == et {
                let Some(mv) = legals.iter().find(|m| m.to_idx == target && (ep == 0 || m.promotion == ep)).cloned() else { return; };
                let all = crate::rules::all_legal_moves(&self.puz_pos);
                let (next_pos, _, _) = apply_move_with_san(&self.puz_pos, &mv, &all);
                self.puz_pos = next_pos;
                self.puz_selected = None;
                self.puz_hint = None;
                let next_step = self.puz_step + 1;
                if next_step < p.solution.len() {
                    if let Some((rf, rt, rp)) = parse_uci(p.solution[next_step]) {
                        let r_legals = legal_moves_from(&self.puz_pos, rf);
                        if let Some(rmv) = r_legals.iter().find(|m| m.to_idx == rt && (rp == 0 || m.promotion == rp)).cloned() {
                            let r_all = crate::rules::all_legal_moves(&self.puz_pos);
                            let (after_r, _, _) = apply_move_with_san(&self.puz_pos, &rmv, &r_all);
                            self.puz_pos = after_r;
                        }
                    }
                    self.puz_step = next_step + 1;
                    self.puz_status = "Great! Keep going...".to_owned();
                } else {
                    self.puz_solved_current = true;
                    self.puz_status = format!("\u{2705} Solved! +{} Stars \u{00B7} {}", p.stars, p.lesson_vi);
                    if !self.solved_puzzles.iter().any(|x| x == p.id) {
                        self.solved_puzzles.push(p.id.to_owned());
                        self.total_stars += p.stars;
                        self.save_local_profile();
                        if !self.access_token.is_empty() && !self.offline_mode {
                            let hdrs = self.auth_headers();
                            let url = format!("{CHESS_API_ORIGIN}/v1/puzzles/{}/solve", url_encode_segment(p.id));
                            self.side_req_id = self.caps.net_fetch(&url, "POST", &[("Authorization", &hdrs[0].1)], Some("{}"));
                            self.side_req_kind = 9;
                        }
                    }
                }
            } else {
                self.puz_selected = None;
                self.puz_status = "Not the best move — try again or click Hint!".to_owned();
            }
            self.render_puzzles_tab();
            return;
        }
        if piece_is_color(self.puz_pos.board[idx], self.puz_pos.white_turn) {
            self.puz_selected = Some(idx);
            self.render_puzzles_tab();
        }
    }

    fn advance_elo_question(&mut self) {
        self.elo_q_idx += 1;
        if self.elo_q_idx >= ELO_TEST_TOTAL_QUESTIONS {
            self.elo_active = false;
            self.elo_finished = true;
            let final_elo = puzzle_to_real_elo(self.elo_puzzle_r);
            self.test_elo_attempts += 1;
            if self.best_test_elo.map_or(true, |b| final_elo > b) {
                self.best_test_elo = Some(final_elo);
            }
            self.save_local_profile();
            self.render_elo_test_tab();
            return;
        }
        let next = pick_adaptive_index(self.elo_puzzle_r, &self.elo_used, self.elo_last_score, self.elo_streak, self.elo_q_idx);
        self.elo_used.push(next);
        self.elo_bank_idx = next;
        self.elo_step = 0;
        self.elo_pos = Position::from_fen(ELO_TEST_BANK[next].fen).unwrap_or_default();
        self.elo_selected = None;
        self.render_elo_test_tab();
    }

    fn handle_elo_square(&mut self, idx: usize) {
        if !self.elo_active || self.elo_finished { return; }
        let item = &ELO_TEST_BANK[self.elo_bank_idx % ELO_TEST_BANK.len()];
        if let Some(sel) = self.elo_selected {
            if sel == idx {
                self.elo_selected = None;
                self.render_elo_test_tab();
                return;
            }
            let target = resolve_king_rook_castle(&self.elo_pos, sel, idx);
            let legals = legal_moves_from(&self.elo_pos, sel);
            let Some(mv) = legals.iter().find(|m| m.to_idx == target).cloned() else {
                self.elo_selected = None;
                self.render_elo_test_tab();
                return;
            };
            let exp_uci = item.solution.get(self.elo_step).copied().unwrap_or("");
            let Some((ef, et, ep)) = parse_uci(exp_uci) else { self.advance_elo_question(); return; };
            if sel == ef && target == et {
                let all = crate::rules::all_legal_moves(&self.elo_pos);
                let (next_pos, _, _) = apply_move_with_san(&self.elo_pos, &mv, &all);
                self.elo_pos = next_pos;
                self.elo_selected = None;
                let ns = self.elo_step + 1;
                if ns < item.solution.len() {
                    if let Some((rf, rt, rp)) = parse_uci(item.solution[ns]) {
                        if let Some(rmv) = legal_moves_from(&self.elo_pos, rf).into_iter().find(|m| m.to_idx == rt && (rp == 0 || m.promotion == rp)) {
                            let r_all = crate::rules::all_legal_moves(&self.elo_pos);
                            let (after_r, _, _) = apply_move_with_san(&self.elo_pos, &rmv, &r_all);
                            self.elo_pos = after_r;
                        }
                    }
                    self.elo_step = ns + 1;
                    self.elo_status = "Good move! Complete the sequence.".to_owned();
                    self.render_elo_test_tab();
                    return;
                }
                let (nr, nrd, _, _) = update_glicko2(self.elo_puzzle_r, self.elo_puzzle_rd, item.rating as f64, item.rd as f64, 1.0);
                self.elo_puzzle_r = nr;
                self.elo_puzzle_rd = nrd;
                self.elo_correct += 1;
                self.elo_streak += 1;
                self.elo_last_score = Some(1.0);
                self.elo_status = format!("BEST! Motif: {}", item.motif);
                self.advance_elo_question();
                return;
            }
            // Wrong move — grade continuously for decision positions
            let (score, grade) = if item.is_decision {
                let exp_legals = legal_moves_from(&self.elo_pos, ef);
                if let Some(emv) = exp_legals.into_iter().find(|m| m.to_idx == et && (ep == 0 || m.promotion == ep)) {
                    let sign = if self.elo_pos.white_turn { 1 } else { -1 };
                    let best_cp = sign * evaluate_white_cp(&crate::rules::apply_move_fast(&self.elo_pos, &emv), 1);
                    let sub_cp = sign * evaluate_white_cp(&crate::rules::apply_move_fast(&self.elo_pos, &mv), 1);
                    grade_decision_cp_loss((best_cp - sub_cp).max(0))
                } else {
                    (0.0, "BLUNDER")
                }
            } else {
                (0.0, "BLUNDER")
            };
            let (nr, nrd, _, _) = update_glicko2(self.elo_puzzle_r, self.elo_puzzle_rd, item.rating as f64, item.rd as f64, score);
            self.elo_puzzle_r = nr;
            self.elo_puzzle_rd = nrd;
            self.elo_last_score = Some(score);
            if score >= 0.6 { self.elo_correct += 1; self.elo_streak += 1; } else { self.elo_streak = 0; }
            self.elo_status = format!("{grade} \u{00B7} Motif: {}", item.motif);
            self.advance_elo_question();
            return;
        }
        if piece_is_color(self.elo_pos.board[idx], self.elo_pos.white_turn) {
            self.elo_selected = Some(idx);
            self.render_elo_test_tab();
        }
    }

    fn apply_remote_video_json(&mut self, json_str: &str) {
        let Some(val) = parse_json(json_str) else { return; };
        self.remote_tracks.clear();
        if let Some(arr) = val.get("tracks").and_then(|v| v.as_array()) {
            for t in arr {
                let enabled = t.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
                if !enabled { continue; }
                let Some(tid) = t.get("trackId").and_then(|v| v.as_str()) else { continue; };
                let src = t.get("source").and_then(|v| v.as_str()).unwrap_or("camera");
                self.remote_tracks.push(RemoteTrack { track_id: tid.to_owned(), is_screen: src == "screen" });
            }
        }
        self.push_voice_ui();
    }

    fn apply_voice_snapshot_json(&mut self, json_str: &str) {
        let Some(val) = parse_json(json_str) else { return; };
        let state = val.get("state").and_then(|v| v.as_str()).unwrap_or("disconnected");
        self.voice_connected = state == "connected";
        self.voice_mic_on = val.get("localMicEnabled").and_then(|v| v.as_bool()).unwrap_or(false);
        self.voice_cam_on = val.get("localCameraEnabled").and_then(|v| v.as_bool()).unwrap_or(false);
        self.voice_screen_on = val.get("localScreenEnabled").and_then(|v| v.as_bool()).unwrap_or(false);
        self.voice_participants = val.get("participants").and_then(|v| v.as_array()).map_or(0, |a| a.len());
        self.push_voice_ui();
    }

    fn parse_side_response(&mut self, kind: u8, body: &str) {
        let Some(val) = parse_json(body) else { return; };
        match kind {
            1 => {
                // Lobby
                self.lobby_members.clear();
                if let Some(arr) = val.get("onlineMembers").and_then(|v| v.as_array()) {
                    for m in arr {
                        let uid = m.get("userId").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let dn = m.get("displayName").and_then(|v| v.as_str()).unwrap_or(&uid).to_owned();
                        let elo = m.get("elo").and_then(|v| v.as_i64()).unwrap_or(800) as i32;
                        let vl = m.get("voiceChannelLabel").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        self.lobby_members.push(LobbyMember { user_id: uid, display_name: dn, elo, same_voice: !vl.is_empty(), voice_label: vl });
                    }
                }
                if let Some(peers) = val.get("sameVoicePeers").and_then(|v| v.as_array()) {
                    for p in peers {
                        if let Some(uid) = p.get("userId").and_then(|v| v.as_str()) {
                            if let Some(mm) = self.lobby_members.iter_mut().find(|x| x.user_id == uid) {
                                mm.same_voice = true;
                            }
                        }
                    }
                }
                self.lobby_challenges.clear();
                if let Some(arr) = val.get("pendingChallenges").and_then(|v| v.as_array()) {
                    for ch in arr {
                        let id = ch.get("id").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let cid = ch.get("challenger").and_then(|x| x.get("userId")).and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let cn = ch.get("challenger").and_then(|x| x.get("displayName")).and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let oid = ch.get("opponent").and_then(|x| x.get("userId")).and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let tc = ch.get("timeControlKey").and_then(|v| v.as_str()).unwrap_or("10+0").to_owned();
                        let is_open = ch.get("isOpenChallenge").and_then(|v| v.as_bool()).unwrap_or(false);
                        self.lobby_challenges.push(LobbyChallenge { id, challenger_id: cid, challenger_name: cn, opponent_id: oid, time_control: tc, is_open });
                    }
                }
                self.lobby_matches.clear();
                if let Some(arr) = val.get("activeMatches").and_then(|v| v.as_array()) {
                    for m in arr {
                        let id = m.get("id").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let wn = m.get("white").and_then(|x| x.get("displayName")).and_then(|v| v.as_str()).unwrap_or("White").to_owned();
                        let bn = m.get("black").and_then(|x| x.get("displayName")).and_then(|v| v.as_str()).unwrap_or("Black").to_owned();
                        let tc = m.get("timeControlKey").and_then(|v| v.as_str()).unwrap_or("unlimited").to_owned();
                        let mc = m.get("movesCount").and_then(|v| v.as_i64()).unwrap_or(0) as u32;
                        let sp = m.get("spectatorCount").and_then(|v| v.as_i64()).unwrap_or(0) as u32;
                        self.lobby_matches.push(LobbyMatch { id, white_name: wn, black_name: bn, tc, moves_count: mc, spectators: sp });
                    }
                }
                if let Some(mp) = val.get("myProfile") {
                    if let Some(e) = mp.get("elo").and_then(|v| v.as_i64()) { self.my_elo = e as i32; }
                    if let Some(g) = mp.get("gamesPlayed").and_then(|v| v.as_i64()) { self.my_games = g as u32; }
                    if let Some(w) = mp.get("wins").and_then(|v| v.as_i64()) { self.my_wins = w as u32; }
                    if let Some(l) = mp.get("losses").and_then(|v| v.as_i64()) { self.my_losses = l as u32; }
                    if let Some(d) = mp.get("draws").and_then(|v| v.as_i64()) { self.my_draws = d as u32; }
                }
                if self.active_tab == Tab::Lobby { self.render_lobby_tab(); }
            }
            2 => {
                self.lobby_msg = "Challenge sent!".to_owned();
                self.fetch_clan_lobby();
            }
            3 | 4 => {
                if let Some(mid) = val.get("matchId").and_then(|v| v.as_str()) {
                    self.active_game_id = mid.to_owned();
                    self.mode = GameMode::Online;
                    self.switch_tab(Tab::Arena);
                    if let Some(JsonVal::Obj(_)) = val.get("game") {
                        // Re-fetch game cleanly to share the single JSON parser path
                        self.dispatch_action(PendingAction::GetState, true);
                    } else {
                        self.dispatch_action(PendingAction::GetState, true);
                    }
                } else {
                    self.fetch_clan_lobby();
                }
            }
            5 => {
                self.lb_pvp.clear();
                if let Some(arr) = val.get("entries").and_then(|v| v.as_array()) {
                    for e in arr {
                        let rank = e.get("rank").and_then(|v| v.as_i64()).unwrap_or(0) as u32;
                        let dn = e.get("displayName").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let elo = e.get("elo").and_then(|v| v.as_i64()).unwrap_or(800) as i32;
                        let w = e.get("wins").and_then(|v| v.as_i64()).unwrap_or(0);
                        let l = e.get("losses").and_then(|v| v.as_i64()).unwrap_or(0);
                        let d = e.get("draws").and_then(|v| v.as_i64()).unwrap_or(0);
                        self.lb_pvp.push(LeaderboardRow { rank, display_name: dn, elo, record: format!("{w}W/{l}L/{d}D") });
                    }
                }
                if self.active_tab == Tab::Hof { self.render_hof_tab(); }
            }
            6 => {
                self.lb_test.clear();
                if let Some(arr) = val.get("entries").and_then(|v| v.as_array()) {
                    for e in arr {
                        let rank = e.get("rank").and_then(|v| v.as_i64()).unwrap_or(0) as u32;
                        let dn = e.get("displayName").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let elo = e.get("bestTestElo").and_then(|v| v.as_i64()).unwrap_or(500) as i32;
                        self.lb_test.push(LeaderboardRow { rank, display_name: dn, elo, record: String::new() });
                    }
                }
                if self.active_tab == Tab::Hof { self.render_hof_tab(); }
            }
            7 => {
                self.recent_matches.clear();
                if let Some(arr) = val.get("matches").and_then(|v| v.as_array()) {
                    for m in arr {
                        let wn = m.get("white").and_then(|x| x.get("displayName")).and_then(|v| v.as_str()).unwrap_or("W").to_owned();
                        let bn = m.get("black").and_then(|x| x.get("displayName")).and_then(|v| v.as_str()).unwrap_or("B").to_owned();
                        let oc = m.get("outcome").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let tc = m.get("timeControlKey").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        self.recent_matches.push(RecentMatchRow { white: wn, black: bn, outcome: oc, tc });
                    }
                }
                if self.active_tab == Tab::Hof { self.render_hof_tab(); }
            }
            8 => {
                self.elo_opponents.clear();
                if let Some(arr) = val.get("opponents").and_then(|v| v.as_array()) {
                    for o in arr {
                        let dn = o.get("displayName").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let elo = o.get("bestTestElo").and_then(|v| v.as_i64()).unwrap_or(0);
                        let q = o.get("matchQuality").and_then(|v| v.as_str()).unwrap_or("close");
                        self.elo_opponents.push(format!("{dn} \u{2014} {elo} ELO ({q})"));
                    }
                }
                if self.elo_opponents.is_empty() {
                    self.elo_opponents.push("No other tested Clan players yet.".to_owned());
                }
                if self.active_tab == Tab::EloTest { self.render_elo_test_tab(); }
            }
            _ => {}
        }
    }
}

impl Capp for ChessMatchApp {
    fn mount(&mut self, cfg: &MountConfig) {
        self.user_id = cfg.user_id.clone();
        self.display_name = if cfg.display_name.is_empty() { "Player".to_owned() } else { cfg.display_name.clone() };
        self.channel_id = cfg.channel_id.clone();
        self.active_game_id = cfg.channel_id.clone();
        self.can_post_card = cfg.supports("chat_card_post");
        self.has_surface2d = cfg.supports("surface2d");
        self.has_remote_video = cfg.supports("sfu_remote_video");
        self.has_voice_room = cfg.supports("sfu_voice_room");

        let mut c = self.next_commit();
        c.create_node(NODE_ROOT_COL, NodeKind::Column, 0, 0)
            .patch_props(NODE_ROOT_COL, PropList::new().gap(TokenId::SpaceXs).padding(TokenId::SpaceSm).surface(TokenId::SurfaceCanvas).width_fill())
            .create_node(NODE_AUTH_TEXT, NodeKind::Text, NODE_ROOT_COL, 0)
            .patch_props(NODE_AUTH_TEXT, PropList::new().token(PropId::Variant, TokenId::TypeCaption).tone(TokenId::TextMuted))
            .set_text(NODE_AUTH_TEXT, &self.auth_line(), 0);
        self.build_nav_bar(&mut c);
        self.build_arena_subtree(&mut c);

        // 4-piece Pawn Promotion Modal
        c.create_node(NODE_PROMO_MODAL, NodeKind::Modal, NODE_ROOT_COL, 3)
            .patch_props(NODE_PROMO_MODAL, PropList::new().open(false).padding(TokenId::SpaceMd).surface(TokenId::SurfaceElevated).radius(TokenId::RadiusLg))
            .create_node(NODE_PROMO_TITLE, NodeKind::Text, NODE_PROMO_MODAL, 0)
            .set_text(NODE_PROMO_TITLE, "Choose promotion piece", 0)
            .create_node(NODE_PROMO_ROW, NodeKind::Row, NODE_PROMO_MODAL, 1)
            .patch_props(NODE_PROMO_ROW, PropList::new().gap(TokenId::SpaceXs))
            .create_node(NODE_PROMO_Q, NodeKind::Button, NODE_PROMO_ROW, 0)
            .patch_props(NODE_PROMO_Q, PropList::new().label("\u{2655} Q").str(PropId::AccessibilityLabel, "Promote Q").variant("primary"))
            .bind_handler(NODE_PROMO_Q, EventKind::Press, H_PROMO_Q)
            .create_node(NODE_PROMO_R, NodeKind::Button, NODE_PROMO_ROW, 1)
            .patch_props(NODE_PROMO_R, PropList::new().label("\u{2656} R").str(PropId::AccessibilityLabel, "Promote R").variant("secondary"))
            .bind_handler(NODE_PROMO_R, EventKind::Press, H_PROMO_R)
            .create_node(NODE_PROMO_B, NodeKind::Button, NODE_PROMO_ROW, 2)
            .patch_props(NODE_PROMO_B, PropList::new().label("\u{2657} B").str(PropId::AccessibilityLabel, "Promote B").variant("secondary"))
            .bind_handler(NODE_PROMO_B, EventKind::Press, H_PROMO_B)
            .create_node(NODE_PROMO_N, NodeKind::Button, NODE_PROMO_ROW, 3)
            .patch_props(NODE_PROMO_N, PropList::new().label("\u{2658} N").str(PropId::AccessibilityLabel, "Promote N").variant("secondary"))
            .bind_handler(NODE_PROMO_N, EventKind::Press, H_PROMO_N)
            .create_node(NODE_PROMO_CANCEL, NodeKind::Button, NODE_PROMO_MODAL, 2)
            .patch_props(NODE_PROMO_CANCEL, PropList::new().label("Cancel").variant("secondary"))
            .bind_handler(NODE_PROMO_CANCEL, EventKind::Press, H_PROMO_CANCEL);

        // Quick Support / Coach Help Modal
        c.create_node(NODE_HELP_MODAL, NodeKind::Modal, NODE_ROOT_COL, 4)
            .patch_props(NODE_HELP_MODAL, PropList::new().open(false).padding(TokenId::SpaceMd).surface(TokenId::SurfaceElevated).radius(TokenId::RadiusLg))
            .create_node(NODE_HELP_TITLE, NodeKind::Text, NODE_HELP_MODAL, 0)
            .patch_props(NODE_HELP_TITLE, PropList::new().token(PropId::Variant, TokenId::TypeSubtitle))
            .set_text(NODE_HELP_TITLE, "Help", 0)
            .create_node(NODE_HELP_TOPICS_ROW, NodeKind::Row, NODE_HELP_MODAL, 1)
            .patch_props(NODE_HELP_TOPICS_ROW, PropList::new().gap(TokenId::SpaceXs));
        for (i, lbl) in ["Status", "Rules", "AI", "Voice"].into_iter().enumerate() {
            let tid = 430 + i as u32;
            c.create_node(tid, NodeKind::Button, NODE_HELP_TOPICS_ROW, i as u32)
                .patch_props(tid, PropList::new().label(lbl).variant("secondary"))
                .bind_handler(tid, EventKind::Press, H_HELP_TOPIC_BASE + i as u32);
        }
        c.create_node(NODE_HELP_BODY, NodeKind::Text, NODE_HELP_MODAL, 2)
            .set_text(NODE_HELP_BODY, "", 0)
            .create_node(NODE_HELP_CLOSE, NodeKind::Button, NODE_HELP_MODAL, 3)
            .patch_props(NODE_HELP_CLOSE, PropList::new().label("Close").variant("primary"))
            .bind_handler(NODE_HELP_CLOSE, EventKind::Press, H_HELP_CLOSE);
        c.send();

        self.push_voice_ui();
        let _ = schedule_timer(POLL_TIMER_ID, POLL_INTERVAL_MS, true);

        if self.has_remote_video {
            self.remote_video_sub_id = self.caps.media_subscribe_remote_video();
        }
        if self.has_voice_room {
            self.voice_sub_id = self.caps.media_subscribe_voice_session();
        }
        self.kv_get_req_id = self.caps.kv_get(KV_PROFILE_KEY);

        // Initiate host-session auth -> single GET /v1/games/{channel_id} on success!
        self.pending_action = Some(PendingAction::GetState);
        self.refreshing_auth = true;
        self.host_session_req_id = self.caps.auth_get_host_session(false);
    }

    fn on_timer(&mut self, timer_id: u32) {
        if timer_id == POLL_TIMER_ID {
            if self.mode == GameMode::Online && self.active_tab == Tab::Arena && !self.access_token.is_empty() && !self.game_req_in_flight && !self.refreshing_auth {
                self.dispatch_action(PendingAction::GetState, true);
            }
        } else if timer_id == CLOCK_TIMER_ID {
            if self.initial_time_ms > 0 && !self.moves_san.is_empty() && self.outcome == "playing" {
                let now = now_ms();
                let dt = (now - self.last_clock_tick_ms).max(0);
                self.last_clock_tick_ms = now;
                if self.pos.white_turn {
                    self.white_rem_ms = (self.white_rem_ms - dt).max(0);
                } else {
                    self.black_rem_ms = (self.black_rem_ms - dt).max(0);
                }
                if self.active_tab == Tab::Arena && self.arena_built {
                    let mut c = self.next_commit();
                    let mat = material_diff(&self.pos.board);
                    let mat_txt = if mat > 0 { format!("W+{mat}") } else if mat < 0 { format!("B+{}", -mat) } else { "=".to_owned() };
                    c.set_text(
                        NODE_CLOCK_TEXT,
                        &format!("{} {} ({}) vs {} {} ({}) \u{00B7} {} \u{00B7} Mat {mat_txt}", self.white_name, format_clock_ms(self.white_rem_ms), self.white_elo, self.black_name, format_clock_ms(self.black_rem_ms), self.black_elo, self.time_control_key),
                        0,
                    );
                    c.send();
                }
            }
        } else if timer_id == ANALYZE_TIMER_ID {
            if let Some(ref mut an) = self.analyzer {
                an.step(10);
                if an.is_done() {
                    cancel_timer(ANALYZE_TIMER_ID);
                    let wa = PostGameAnalyzer::accuracy_pct(&an.white_cpls);
                    let ba = PostGameAnalyzer::accuracy_pct(&an.black_cpls);
                    let w_best = an.count_grade(true, MoveGrade::Best) + an.count_grade(true, MoveGrade::Book);
                    let w_bl = an.count_grade(true, MoveGrade::Blunder);
                    let b_best = an.count_grade(false, MoveGrade::Best) + an.count_grade(false, MoveGrade::Book);
                    let b_bl = an.count_grade(false, MoveGrade::Blunder);
                    self.analysis_summary = format!(
                        "Review: W {wa:.1}% (BEST:{w_best}, BL:{w_bl}) \u{00B7} B {ba:.1}% (BEST:{b_best}, BL:{b_bl})"
                    );
                    self.analyzer = None;
                    self.push_game_ui();
                } else {
                    self.analysis_summary = format!("Analyzing {}/{} plies...", an.next_idx, an.moves.len());
                    if self.active_tab == Tab::Arena && self.arena_built {
                        let mut c = self.next_commit();
                        c.set_text(NODE_ANALYSIS_TEXT, &self.analysis_summary, 0);
                        c.send();
                    }
                }
            } else {
                cancel_timer(ANALYZE_TIMER_ID);
            }
        } else if timer_id == AI_TIMER_ID {
            self.execute_offline_ai_reply();
        }
    }

    fn unmount(&mut self) {
        cancel_timer(POLL_TIMER_ID);
        cancel_timer(CLOCK_TIMER_ID);
        cancel_timer(ANALYZE_TIMER_ID);
        cancel_timer(AI_TIMER_ID);
    }

    fn on_message(&mut self, msg: HostMessage) {
        match msg {
            HostMessage::UiEvent(ev) => {
                self.ack_event_seq = ev.event_seq;
                let h = ev.handler_id;
                if (H_SQUARE_BASE..H_SQUARE_BASE + 64).contains(&h) {
                    self.handle_square_press((h - H_SQUARE_BASE) as usize);
                } else if (H_PUZ_SQ_BASE..H_PUZ_SQ_BASE + 64).contains(&h) {
                    self.handle_puzzle_square((h - H_PUZ_SQ_BASE) as usize);
                } else if (H_ELO_SQ_BASE..H_ELO_SQ_BASE + 64).contains(&h) {
                    self.handle_elo_square((h - H_ELO_SQ_BASE) as usize);
                } else if h == H_TAB_ARENA {
                    self.switch_tab(Tab::Arena);
                } else if h == H_TAB_LOBBY {
                    self.switch_tab(Tab::Lobby);
                } else if h == H_TAB_PUZZLES {
                    self.switch_tab(Tab::Puzzles);
                } else if h == H_TAB_ELO {
                    self.switch_tab(Tab::EloTest);
                } else if h == H_TAB_HOF {
                    self.switch_tab(Tab::Hof);
                } else if h == H_LANG_TOGGLE {
                    self.lang = self.lang.toggle();
                    match self.active_tab {
                        Tab::Arena => self.push_game_ui(),
                        Tab::Lobby => self.render_lobby_tab(),
                        Tab::Puzzles => self.render_puzzles_tab(),
                        Tab::EloTest => self.render_elo_test_tab(),
                        Tab::Hof => self.render_hof_tab(),
                    }
                } else if h == H_HELP_OPEN {
                    self.help_modal_open = true;
                    let mut c = self.next_commit();
                    self.sync_help_modal(&mut c);
                    c.send();
                } else if h == H_HELP_CLOSE {
                    self.help_modal_open = false;
                    let mut c = self.next_commit();
                    self.sync_help_modal(&mut c);
                    c.send();
                } else if (H_HELP_TOPIC_BASE..H_HELP_TOPIC_BASE + 4).contains(&h) {
                    self.help_topic_idx = (h - H_HELP_TOPIC_BASE) as usize;
                    let mut c = self.next_commit();
                    self.sync_help_modal(&mut c);
                    c.send();
                } else if h == H_SYNC {
                    self.dispatch_action(PendingAction::GetState, true);
                } else if h == H_SHARE {
                    if self.can_post_card {
                        let title = format!("Chess Match (#{})", self.seq);
                        let subtitle = format!("Turn: {} \u{00B7} {} ({})", self.current_turn_str(), self.display_name, self.your_color);
                        let body = match (&self.outcome, &self.last_move) {
                            (o, Some(lm)) if o == "checkmate" => {
                                let w = self.winner.as_deref().unwrap_or("white");
                                format!("CHECKMATE \u{2014} {} wins! \u{00B7} Last move: {lm}", cap_color(w))
                            }
                            (_, Some(lm)) => format!("Last move: {lm}"),
                            _ => "Opening position".to_owned(),
                        };
                        let _ = self.caps.chat_post_card(&title, &subtitle, Some(&body), ev.gesture_token);
                    }
                } else if h == H_RESIGN {
                    if self.mode == GameMode::Online {
                        self.dispatch_action(PendingAction::Resign, true);
                    } else if self.outcome == "playing" {
                        self.outcome = "resigned".to_owned();
                        self.winner = Some("black".to_owned());
                        self.my_games += 1;
                        self.my_losses += 1;
                        self.my_streak = 0;
                        self.save_local_profile();
                        self.push_game_ui();
                    }
                } else if h == H_REMATCH {
                    if self.mode == GameMode::Online {
                        self.dispatch_action(PendingAction::Rematch, true);
                    } else {
                        let ai = if self.mode == GameMode::OfflineAi { Some(self.offline_ai_diff) } else { None };
                        self.start_offline_game(ai);
                    }
                } else if h == H_FLIP {
                    self.board_flipped = !self.board_flipped;
                    self.push_game_ui();
                } else if h == H_DRAW {
                    if self.mode == GameMode::Online {
                        self.dispatch_action(PendingAction::DrawOfferOrAccept, true);
                    } else {
                        self.outcome = "stalemate".to_owned();
                        self.winner = None;
                        self.push_game_ui();
                    }
                } else if h == H_HINT {
                    if let Some(mv) = choose_ai_move(&self.pos, AiDifficulty::Hard, 12) {
                        self.hint_move = Some((mv.from_idx, mv.to_idx));
                        self.status_override = Some(format!("Hint: {}->{}", sq_name(mv.from_idx), sq_name(mv.to_idx)));
                        self.push_game_ui();
                    }
                } else if h == H_UNDO {
                    if self.mode != GameMode::Online && !self.moves_uci.is_empty() {
                        let drop_n = if self.mode == GameMode::OfflineAi && self.moves_uci.len() >= 2 && self.pos.white_turn { 2 } else { 1 };
                        let keep = self.moves_uci.len().saturating_sub(drop_n);
                        self.moves_uci.truncate(keep);
                        self.moves_san.clear();
                        let mut p = Position::initial();
                        for (fi, ti, pr) in self.moves_uci.clone() {
                            let all = crate::rules::all_legal_moves(&p);
                            if let Some(mv) = all.iter().find(|m| m.from_idx == fi && m.to_idx == ti && (pr == 0 || m.promotion == pr)).cloned() {
                                let (np, san, _) = apply_move_with_san(&p, &mv, &all);
                                p = np;
                                self.moves_san.push(san);
                            }
                        }
                        self.pos = p;
                        self.outcome = "playing".to_owned();
                        self.winner = None;
                        self.status_override = Some("Move undone".to_owned());
                        self.eval_white_cp = evaluate_white_cp(&self.pos, 0);
                        self.push_game_ui();
                    }
                } else if h == H_ANALYZE {
                    if !self.moves_uci.is_empty() {
                        let mut an = PostGameAnalyzer::new(self.moves_uci.clone());
                        an.step(10);
                        if an.is_done() {
                            let wa = PostGameAnalyzer::accuracy_pct(&an.white_cpls);
                            let ba = PostGameAnalyzer::accuracy_pct(&an.black_cpls);
                            let w_best = an.count_grade(true, MoveGrade::Best) + an.count_grade(true, MoveGrade::Book);
                            let w_bl = an.count_grade(true, MoveGrade::Blunder);
                            let b_best = an.count_grade(false, MoveGrade::Best) + an.count_grade(false, MoveGrade::Book);
                            let b_bl = an.count_grade(false, MoveGrade::Blunder);
                            self.analysis_summary = format!("Review: W {wa:.1}% (BEST:{w_best}, BL:{w_bl}) \u{00B7} B {ba:.1}% (BEST:{b_best}, BL:{b_bl})");
                        } else {
                            self.analysis_summary = format!("Analyzing {}/{} plies...", an.next_idx, an.moves.len());
                            self.analyzer = Some(an);
                            let _ = schedule_timer(ANALYZE_TIMER_ID, ANALYZE_INTERVAL_MS, true);
                        }
                        self.push_game_ui();
                    } else {
                        self.analysis_summary = "Play moves first to run analysis.".to_owned();
                        self.push_game_ui();
                    }
                } else if h == H_OFFLINE_AI {
                    self.start_offline_game(Some(self.offline_ai_diff));
                } else if h == H_CONFIRM_TOGGLE {
                    self.confirm_move = ev.checked.unwrap_or(!self.confirm_move);
                    self.push_game_ui();
                } else if h == H_PREMOVE_TOGGLE {
                    self.premove_enabled = ev.checked.unwrap_or(!self.premove_enabled);
                    if !self.premove_enabled { self.premove_queue = None; }
                    self.push_game_ui();
                } else if h == H_CONFIRM_OK {
                    if let Some((f, t, pr)) = self.staged_move.take() {
                        self.submit_move_intent(f, t, pr);
                    }
                } else if h == H_CONFIRM_CANCEL {
                    self.staged_move = None;
                    self.push_game_ui();
                } else if (H_PROMO_Q..=H_PROMO_N).contains(&h) {
                    let promo = match h { H_PROMO_R => b'R', H_PROMO_B => b'B', H_PROMO_N => b'N', _ => b'Q' };
                    if let Some((f, t)) = self.pending_promo.take() {
                        if self.confirm_move {
                            self.staged_move = Some((f, t, Some(promo)));
                            self.push_game_ui();
                        } else {
                            self.submit_move_intent(f, t, Some(promo));
                        }
                    }
                } else if h == H_PROMO_CANCEL {
                    self.pending_promo = None;
                    self.push_game_ui();
                } else if (H_REACT_BASE..=H_REACT_BASE + KID_EMOJIS.len() as u32).contains(&h) {
                    let idx = (h - H_REACT_BASE) as usize;
                    let txt = if idx < KID_EMOJIS.len() {
                        KID_EMOJIS[idx].to_owned()
                    } else {
                        cheer_text(self.seq as usize, self.lang).to_owned()
                    };
                    self.reactions_feed.push(format!("{}: {txt}", self.display_name));
                    if self.mode == GameMode::Online && !self.offline_mode && !self.access_token.is_empty() {
                        self.dispatch_action(PendingAction::Reaction(txt), true);
                    } else {
                        self.push_game_ui();
                    }
                } else if h == H_VOICE_JOIN {
                    let rk = if self.voice_room_key.is_empty() { self.channel_id.clone() } else { self.voice_room_key.clone() };
                    self.voice_action_req_id = self.caps.media_join_voice_room(&rk, true, false, ev.gesture_token);
                } else if h == H_VOICE_LEAVE {
                    self.voice_action_req_id = self.caps.media_leave_voice_room();
                } else if h == H_VOICE_MIC {
                    self.voice_action_req_id = self.caps.media_set_mic(!self.voice_mic_on, ev.gesture_token);
                } else if h == H_VOICE_CAM {
                    self.voice_action_req_id = self.caps.media_set_camera(!self.voice_cam_on, ev.gesture_token);
                } else if h == H_VOICE_SCREEN {
                    self.voice_action_req_id = self.caps.media_set_screen(!self.voice_screen_on, ev.gesture_token);
                }
                // Lobby handlers
                else if h == H_LOBBY_REFRESH {
                    self.fetch_clan_lobby();
                } else if h == H_LOBBY_SEARCH_INPUT {
                    if let Some(v) = ev.value { self.lobby_search = v; }
                    if let Some(rev) = ev.revision { self.lobby_search_rev = rev; }
                    if !self.offline_mode { self.fetch_clan_lobby(); }
                } else if h == H_LOBBY_TC_CYCLE {
                    self.lobby_tc_idx = (self.lobby_tc_idx + 1) % TIME_CONTROLS.len();
                    self.render_lobby_tab();
                } else if h == H_LOBBY_COLOR_CYCLE {
                    self.lobby_color_idx = (self.lobby_color_idx + 1) % 3;
                    self.render_lobby_tab();
                } else if h == H_LOBBY_AI_DIFF_CYCLE {
                    self.lobby_ai_diff = self.lobby_ai_diff.next();
                    self.render_lobby_tab();
                } else if h == H_LOBBY_START_AI_OFFLINE {
                    self.start_offline_game(Some(self.lobby_ai_diff));
                } else if h == H_LOBBY_LOCAL_2P {
                    self.start_offline_game(None);
                } else if h == H_LOBBY_START_AI_ONLINE {
                    if !self.offline_mode && !self.access_token.is_empty() {
                        let hdrs = self.auth_headers();
                        let tc = TIME_CONTROLS[self.lobby_tc_idx % TIME_CONTROLS.len()].0;
                        let body = format!(
                            r#"{{"difficulty":{},"timeControlKey":{},"colorPref":{}}}"#,
                            json_escape(self.lobby_ai_diff.as_str()), json_escape(tc), json_escape(color_pref_label(self.lobby_color_idx))
                        );
                        self.side_req_id = self.caps.net_fetch(&format!("{CHESS_API_ORIGIN}/v1/ai-matches"), "POST", &[("Authorization", &hdrs[0].1), ("content-type", "application/json")], Some(&body));
                        self.side_req_kind = 4;
                    }
                } else if h == H_LOBBY_OPEN_CHALLENGE {
                    if !self.offline_mode && !self.access_token.is_empty() {
                        let hdrs = self.auth_headers();
                        let tc = TIME_CONTROLS[self.lobby_tc_idx % TIME_CONTROLS.len()].0;
                        let body = format!(
                            r#"{{"timeControlKey":{},"colorPref":{}}}"#,
                            json_escape(tc), json_escape(color_pref_label(self.lobby_color_idx))
                        );
                        self.side_req_id = self.caps.net_fetch(&format!("{CHESS_API_ORIGIN}/v1/challenges"), "POST", &[("Authorization", &hdrs[0].1), ("content-type", "application/json")], Some(&body));
                        self.side_req_kind = 2;
                    }
                } else if h == H_LOBBY_POST_CHALLENGE_CARD && self.can_post_card {
                    let tc = TIME_CONTROLS[self.lobby_tc_idx % TIME_CONTROLS.len()].0;
                    let _ = self.caps.chat_post_card(
                        "Clan Chess Challenge!",
                        &format!("{} ({}) wants to play {tc}", self.display_name, self.my_elo),
                        Some("Tap Arena or Lobby to accept."),
                        ev.gesture_token,
                    );
                } else if (H_CHALLENGE_MEMBER_BASE..H_CHALLENGE_MEMBER_BASE + 50).contains(&h) {
                    let idx = (h - H_CHALLENGE_MEMBER_BASE) as usize;
                    if let Some(m) = self.lobby_members.get(idx).cloned() {
                        let hdrs = self.auth_headers();
                        let tc = TIME_CONTROLS[self.lobby_tc_idx % TIME_CONTROLS.len()].0;
                        let body = format!(
                            r#"{{"opponentUserId":{},"timeControlKey":{},"colorPref":{}}}"#,
                            json_escape(&m.user_id), json_escape(tc), json_escape(color_pref_label(self.lobby_color_idx))
                        );
                        self.side_req_id = self.caps.net_fetch(&format!("{CHESS_API_ORIGIN}/v1/challenges"), "POST", &[("Authorization", &hdrs[0].1), ("content-type", "application/json")], Some(&body));
                        self.side_req_kind = 2;
                    }
                } else if (H_ACCEPT_CH_BASE..H_ACCEPT_CH_BASE + 50).contains(&h) {
                    let idx = (h - H_ACCEPT_CH_BASE) as usize;
                    if let Some(ch) = self.lobby_challenges.get(idx).cloned() {
                        let hdrs = self.auth_headers();
                        let url = format!("{CHESS_API_ORIGIN}/v1/challenges/{}/respond", url_encode_segment(&ch.id));
                        self.side_req_id = self.caps.net_fetch(&url, "POST", &[("Authorization", &hdrs[0].1), ("content-type", "application/json")], Some(r#"{"action":"accept"}"#));
                        self.side_req_kind = 3;
                    }
                } else if (H_DECLINE_CH_BASE..H_DECLINE_CH_BASE + 50).contains(&h) {
                    let idx = (h - H_DECLINE_CH_BASE) as usize;
                    if let Some(ch) = self.lobby_challenges.get(idx).cloned() {
                        let hdrs = self.auth_headers();
                        let url = format!("{CHESS_API_ORIGIN}/v1/challenges/{}/respond", url_encode_segment(&ch.id));
                        self.side_req_id = self.caps.net_fetch(&url, "POST", &[("Authorization", &hdrs[0].1), ("content-type", "application/json")], Some(r#"{"action":"decline"}"#));
                        self.side_req_kind = 3;
                    }
                } else if (H_CANCEL_CH_BASE..H_CANCEL_CH_BASE + 50).contains(&h) {
                    let idx = (h - H_CANCEL_CH_BASE) as usize;
                    if let Some(ch) = self.lobby_challenges.get(idx).cloned() {
                        let hdrs = self.auth_headers();
                        let url = format!("{CHESS_API_ORIGIN}/v1/challenges/{}/respond", url_encode_segment(&ch.id));
                        self.side_req_id = self.caps.net_fetch(&url, "POST", &[("Authorization", &hdrs[0].1), ("content-type", "application/json")], Some(r#"{"action":"cancel"}"#));
                        self.side_req_kind = 3;
                    }
                } else if (H_SPECTATE_MATCH_BASE..H_SPECTATE_MATCH_BASE + 50).contains(&h) {
                    let idx = (h - H_SPECTATE_MATCH_BASE) as usize;
                    if let Some(m) = self.lobby_matches.get(idx).cloned() {
                        self.active_game_id = m.id;
                        self.mode = GameMode::Online;
                        self.switch_tab(Tab::Arena);
                        self.dispatch_action(PendingAction::GetState, true);
                    }
                }
                // Puzzles handlers
                else if matches!(h, H_PUZ_FILTER_ALL | H_PUZ_FILTER_STARTER | H_PUZ_FILTER_TACTICS | H_PUZ_FILTER_MASTER) {
                    self.puz_filter = match h { H_PUZ_FILTER_STARTER => 1, H_PUZ_FILTER_TACTICS => 2, H_PUZ_FILTER_MASTER => 3, _ => 0 };
                    let list = self.filtered_puzzle_indices();
                    if let Some(&first) = list.first() { self.load_puzzle_at(first); }
                    self.render_puzzles_tab();
                } else if h == H_PUZ_DAILY {
                    self.load_puzzle_at(daily_puzzle_index(now_ms()));
                    self.render_puzzles_tab();
                } else if h == H_PUZ_NEXT {
                    let list = self.filtered_puzzle_indices();
                    if let Some(pos) = list.iter().position(|&x| x == self.puz_index) {
                        self.load_puzzle_at(list[(pos + 1) % list.len()]);
                    } else if let Some(&f) = list.first() { self.load_puzzle_at(f); }
                    self.render_puzzles_tab();
                } else if h == H_PUZ_PREV {
                    let list = self.filtered_puzzle_indices();
                    if let Some(pos) = list.iter().position(|&x| x == self.puz_index) {
                        self.load_puzzle_at(list[(pos + list.len() - 1) % list.len()]);
                    } else if let Some(&f) = list.first() { self.load_puzzle_at(f); }
                    self.render_puzzles_tab();
                } else if h == H_PUZ_RETRY {
                    self.load_puzzle_at(self.puz_index);
                    self.render_puzzles_tab();
                } else if h == H_PUZ_HINT {
                    let p = &KID_PUZZLES[self.puz_index % KID_PUZZLES.len()];
                    if let Some((f, t, _)) = p.solution.get(self.puz_step).and_then(|u| parse_uci(u)) {
                        self.puz_hint = Some((f, t));
                        self.puz_status = format!("Hint: move from {} to {}", sq_name(f), sq_name(t));
                        self.render_puzzles_tab();
                    }
                } else if h == H_PUZ_SHARE && self.can_post_card {
                    let _ = self.caps.chat_post_card(
                        "Clan Chess Puzzle Progress",
                        &format!("{} solved {}/{} puzzles!", self.display_name, self.solved_puzzles.len(), KID_PUZZLES.len()),
                        Some(&format!("Total Stars: \u{2B50} {}", self.total_stars)),
                        ev.gesture_token,
                    );
                }
                // ELO Test handlers
                else if h == H_ELO_START {
                    self.start_elo_test_local();
                } else if h == H_ELO_SKIP {
                    let item = &ELO_TEST_BANK[self.elo_bank_idx % ELO_TEST_BANK.len()];
                    let (nr, nrd, _, _) = update_glicko2(self.elo_puzzle_r, self.elo_puzzle_rd, item.rating as f64, item.rd as f64, 0.0);
                    self.elo_puzzle_r = nr;
                    self.elo_puzzle_rd = nrd;
                    self.elo_last_score = Some(0.0);
                    self.elo_streak = 0;
                    self.elo_status = format!("Skipped \u{00B7} Motif: {}", item.motif);
                    self.advance_elo_question();
                } else if h == H_ELO_PLAY_REC_AI {
                    let elo = puzzle_to_real_elo(self.elo_puzzle_r);
                    let (_, _, rec_ai) = elo_test_badge(elo);
                    self.start_offline_game(Some(rec_ai));
                } else if h == H_ELO_FIND_OPP && !self.offline_mode && !self.access_token.is_empty() {
                    let hdrs = self.auth_headers();
                    self.side_req_id = self.caps.net_fetch(&format!("{CHESS_API_ORIGIN}/v1/elo-test/opponents"), "GET", &[("Authorization", &hdrs[0].1)], None);
                    self.side_req_kind = 8;
                } else if h == H_ELO_SHARE && self.can_post_card {
                    let elo = puzzle_to_real_elo(self.elo_puzzle_r);
                    let (be, bt, _) = elo_test_badge(elo);
                    let _ = self.caps.chat_post_card(
                        "Clan Chess ELO Result",
                        &format!("{be} {} \u{2014} {elo} ELO ({bt})", self.display_name),
                        Some(&format!("Score: {}/{}", self.elo_correct, ELO_TEST_TOTAL_QUESTIONS)),
                        ev.gesture_token,
                    );
                }
                // HoF handlers
                else if matches!(h, H_HOF_PVP | H_HOF_TEST | H_HOF_RECENT | H_HOF_BADGES) {
                    self.hof_sub = match h { H_HOF_TEST => HofSubView::TestElo, H_HOF_RECENT => HofSubView::Recent, H_HOF_BADGES => HofSubView::Badges, _ => HofSubView::Pvp };
                    self.render_hof_tab();
                    if !self.offline_mode && !self.access_token.is_empty() { self.fetch_hof_data(); }
                }
            }
            HostMessage::CapStreamChunk { req_id, payload, .. } => {
                if req_id == self.remote_video_sub_id {
                    self.apply_remote_video_json(&payload);
                } else if req_id == self.voice_sub_id {
                    self.apply_voice_snapshot_json(&payload);
                }
            }
            HostMessage::CapResult { req_id, status, payload } => {
                if req_id == self.kv_get_req_id {
                    if status == CapStatus::Ok as u16 {
                        self.load_local_profile(&payload);
                        match self.active_tab {
                            Tab::Puzzles => self.render_puzzles_tab(),
                            Tab::Lobby => self.render_lobby_tab(),
                            Tab::Hof => self.render_hof_tab(),
                            _ => {}
                        }
                    }
                    return;
                }
                if status != CapStatus::Ok as u16 {
                    if req_id == self.game_req_id {
                        self.game_req_in_flight = false;
                    }
                    if req_id == self.host_session_req_id || req_id == self.login_req_id {
                        self.refreshing_auth = false;
                        self.offline_mode = true;
                        self.push_game_ui();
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
                            if !dn.is_empty() { self.display_name = dn.to_owned(); }
                        }
                        if let Some(un) = u.get("username").and_then(|v| v.as_str()) {
                            if !un.is_empty() { self.username = un.to_owned(); }
                        }
                    }
                    let url = format!("{CHESS_API_ORIGIN}/v1/auth/mezon");
                    let body = format!(r#"{{"webAppData":{}}}"#, json_escape(&wad));
                    self.login_req_id = self.caps.net_fetch(&url, "POST", &[("content-type", "application/json")], Some(&body));
                } else if req_id == self.login_req_id {
                    self.refreshing_auth = false;
                    let Some(net_resp) = parse_json(&payload) else { return; };
                    let http_status = net_resp.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                    let resp_body = net_resp.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                    if (200..300).contains(&http_status) {
                        if let Some(tok) = parse_json(resp_body).and_then(|v| v.get("accessToken").and_then(|t| t.as_str()).map(str::to_owned)) {
                            self.access_token = tok;
                            self.online_ready = true;
                            self.offline_mode = false;
                            self.push_game_ui();
                            if let Some(action) = self.pending_action.clone() {
                                self.dispatch_action(action, false);
                            }
                        }
                    } else {
                        self.offline_mode = true;
                        self.server_status = format!("Offline ({http_status}) \u{00B7} Local AI & Puzzles ready");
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
                } else if req_id == self.side_req_id && self.side_req_kind != 0 {
                    let k = self.side_req_kind;
                    self.side_req_kind = 0;
                    if let Some(net_resp) = parse_json(&payload) {
                        let http_status = net_resp.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                        let resp_body = net_resp.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                        if (200..300).contains(&http_status) {
                            self.parse_side_response(k, resp_body);
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

export_capp!(ChessMatchApp);
