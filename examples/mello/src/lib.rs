use mezon_capp_sdk::{
    export_capp, json_escape, log_info, log_warn, parse_json, CapClient, CapId, CapStatus, Capp,
    CommitBuilder, EventKind, HostMessage, JsonVal, MountConfig, NodeKind, PropId, PropList,
    PropVal, TokenId,
};

const MELLO_ORIGIN: &str = "https://mello.mezon.vn";
const MELLO_API_BASE: &str = "https://mello.mezon.vn/api";

const KV_ACCESS_TOKEN: &str = "mello_access_token";
const KV_USER_BADGE: &str = "mello_user_badge";
const KV_WORKSPACE_ID: &str = "mello_workspace_id";
const KV_BOARD_ID: &str = "mello_board_id";

const MAX_CARDS_MULTI_COL: usize = 25;
const MAX_CARDS_SINGLE_COL: usize = 60;
const MAX_LABEL_CHIPS: usize = 10;

// Persistent Shell Node IDs
const NODE_ROOT_COL: u32 = 1;
const NODE_HEADER_ROW: u32 = 2;
const NODE_TITLE_GROUP: u32 = 3;
const NODE_LOGO_IMG: u32 = 4;
const NODE_TITLE_COL: u32 = 5;
const NODE_BOARD_TITLE: u32 = 6;
const NODE_BOARD_META: u32 = 7;
const NODE_ACTIONS_GROUP: u32 = 8;
const NODE_BTN_BOARDS: u32 = 9;
const NODE_BTN_FILTER: u32 = 10;
const NODE_BTN_REFRESH: u32 = 11;
const NODE_BTN_REAUTH: u32 = 12;
const NODE_BTN_OPEN_WEB: u32 = 13;
const NODE_BTN_SHARE: u32 = 14;
const NODE_BOARDS_POPOVER: u32 = 15;
const NODE_BOARDS_INNER: u32 = 16;
const NODE_FILTER_POPOVER: u32 = 17;
const NODE_FILTER_INNER: u32 = 18;
const NODE_FILTER_ROW: u32 = 19;
const NODE_SEARCH_INPUT: u32 = 20;
const NODE_BTN_CLEAR_FILTER: u32 = 21;
const NODE_CHIPS_SLOT: u32 = 22;
const NODE_BOARD_SLOT: u32 = 23;

// Static Handler IDs
const H_TOGGLE_BOARDS: u32 = 1;
const H_TOGGLE_FILTERS: u32 = 2;
const H_REFRESH: u32 = 3;
const H_REAUTH: u32 = 4;
const H_OPEN_WEB: u32 = 5;
const H_SHARE: u32 = 6;
const H_SEARCH_CHANGE: u32 = 7;
const H_CLEAR_FILTERS: u32 = 8;
const H_LOAD_DEMO: u32 = 9;

const DYN_ID_START: u32 = 1_000;
const DYN_ID_WRAP: u32 = 2_000_000_000;
const DYN_HANDLER_START: u32 = 1_000;

#[derive(Clone)]
struct WorkspaceInfo {
    id: String,
    name: String,
}

#[derive(Clone)]
struct BoardSummary {
    id: String,
    name: String,
    code: String,
}

#[derive(Clone)]
struct LabelData {
    name: String,
    color: String,
}

#[derive(Clone)]
struct CustomFieldDisplay {
    display_text: String,
    position: f64,
}

#[derive(Clone)]
struct TicketData {
    id: String,
    ticket_number: i64,
    ticket_code: String,
    title: String,
    description: String,
    position: f64,
    end_date: String,
    pic_name: String,
    labels: Vec<LabelData>,
    members: Vec<String>,
    comment_count: i64,
    attachment_count: i64,
    github_link_count: i64,
    github_link_kinds: Vec<String>,
    checklist_item_count: i64,
    checklist_checked_count: i64,
    visible_custom_fields: Vec<CustomFieldDisplay>,
}

impl TicketData {
    fn display_ref(&self, board_code: &str) -> String {
        let code = self.ticket_code.trim();
        if !code.is_empty() {
            return code.to_owned();
        }
        let bcode = board_code.trim();
        if !bcode.is_empty() && self.ticket_number > 0 {
            return format!("{}-{}", bcode.to_ascii_uppercase(), self.ticket_number);
        }
        self.id.chars().take(8).collect::<String>()
    }
}

#[derive(Clone)]
struct ColumnData {
    id: String,
    name: String,
    position: f64,
    color: String,
    tickets: Vec<TicketData>,
}

#[derive(Clone)]
struct BoardDetail {
    id: String,
    workspace_id: String,
    name: String,
    code: String,
    columns: Vec<ColumnData>,
}

impl BoardDetail {
    fn total_tickets(&self) -> usize {
        self.columns.iter().map(|c| c.tickets.len()).sum()
    }
}

#[derive(Clone)]
enum PendingAction {
    LoadWorkspaces,
    LoadBoards { workspace_id: String },
    LoadBoard { board_id: String },
}

#[derive(Clone)]
enum DynAction {
    SelectWorkspace(String),
    SelectBoard(String),
    SelectColumn(Option<String>),
    ToggleLabel(String),
    ClearLabel,
}

#[derive(Default)]
struct MelloBoardApp {
    commit_seq: u32,
    ack_event_seq: u32,
    caps: CapClient,
    can_post_card: bool,
    display_name: String,
    is_compact: bool,
    wall_clock_unix_sec: i64,

    // Auth & persistence state
    access_token: String,
    user_badge: String,
    saved_workspace_id: String,
    saved_board_id: String,
    kv_access_req: u32,
    kv_badge_req: u32,
    kv_ws_req: u32,
    kv_board_req: u32,
    kv_access_loaded: bool,
    kv_badge_loaded: bool,
    kv_ws_loaded: bool,
    kv_board_loaded: bool,
    bootstrap_started: bool,

    // Request correlation
    host_session_req: u32,
    login_req: u32,
    workspaces_req: u32,
    boards_req: u32,
    board_req: u32,
    auth_in_flight: bool,
    loading: bool,
    reauthed_for_pending: bool,
    pending_action: Option<PendingAction>,

    // Data state
    is_demo: bool,
    workspaces: Vec<WorkspaceInfo>,
    boards: Vec<BoardSummary>,
    active_workspace_id: String,
    active_board_id: String,
    current_board: Option<BoardDetail>,

    // Collapsible drawers & filters
    boards_open: bool,
    filters_open: bool,
    search_query: String,
    search_revision: u32,
    selected_label: Option<String>,
    selected_column_id: Option<String>,

    // Dynamic UI bookkeeping
    next_dyn_id: u32,
    switcher_child_id: Option<u32>,
    chips_child_id: Option<u32>,
    board_child_id: Option<u32>,
    dyn_handlers: Vec<(u32, DynAction)>,
    next_dyn_handler: u32,

    // Compact status & optional non-demo error banner
    auth_summary: String,
    error_banner: String,
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn non_empty_str<'a>(val: &'a JsonVal, key: &str) -> Option<&'a str> {
    val.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn extract_error_message(body: &str, http_status: i64) -> String {
    if let Some(val) = parse_json(body) {
        if let Some(msg) = val.get("error").and_then(|v| v.as_str()) {
            if !msg.is_empty() {
                return msg.to_owned();
            }
        }
        if let Some(msg_val) = val.get("message") {
            if let Some(msg) = msg_val.as_str() {
                if !msg.is_empty() {
                    return msg.to_owned();
                }
            }
            if let Some(arr) = msg_val.as_array() {
                let parts: Vec<&str> = arr
                    .iter()
                    .filter_map(|item| item.as_str())
                    .filter(|s| !s.is_empty())
                    .collect();
                if !parts.is_empty() {
                    return parts.join("; ");
                }
            }
        }
        if let Some(msg) = val
            .get("detail")
            .and_then(|d| d.get("message"))
            .and_then(|v| v.as_str())
        {
            if !msg.is_empty() {
                return msg.to_owned();
            }
        }
    }
    if http_status > 0 {
        format!("HTTP {http_status}")
    } else {
        "network error".to_owned()
    }
}

fn format_user_badge(name: &str, email: &str) -> String {
    let n = name.trim();
    let e = email.trim();
    if !n.is_empty() && !e.is_empty() {
        format!("{n} ({e})")
    } else if !n.is_empty() {
        n.to_owned()
    } else if !e.is_empty() {
        e.to_owned()
    } else {
        "Mello User".to_owned()
    }
}

fn short_member_name(name: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    trimmed.split_whitespace().next().unwrap_or(trimmed).to_owned()
}

fn github_kind_label(kind: &str) -> &'static str {
    match kind {
        "pull_request" => "PR",
        "issue" => "issue",
        "branch" => "branch",
        "commit" => "commit",
        _ => "",
    }
}

// Howard Hinnant's days_from_civil (returns days since 1970-01-01).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn parse_iso_date(iso: &str) -> Option<(i64, i64, i64, i64)> {
    let b = iso.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let y = iso.get(0..4)?.parse::<i64>().ok()?;
    let m = iso.get(5..7)?.parse::<i64>().ok()?;
    let d = iso.get(8..10)?.parse::<i64>().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let mut secs_of_day = 0i64;
    if b.len() >= 19 && (b[10] == b'T' || b[10] == b' ') && b[13] == b':' && b[16] == b':' {
        let hh = iso.get(11..13)?.parse::<i64>().ok()?;
        let mm = iso.get(14..16)?.parse::<i64>().ok()?;
        let ss = iso.get(17..19)?.parse::<i64>().ok()?;
        if (0..=23).contains(&hh) && (0..=59).contains(&mm) && (0..=59).contains(&ss) {
            secs_of_day = hh * 3600 + mm * 60 + ss;
        }
    }
    let unix_sec = days_from_civil(y, m, d) * 86_400 + secs_of_day;
    Some((y, m, d, unix_sec))
}

fn format_due_date(iso: &str, now_unix_sec: i64, is_done_col: bool) -> Option<(String, bool)> {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let (_y, m, d, due_unix) = parse_iso_date(iso.trim())?;
    let mon = MONTHS[(m - 1) as usize];
    let overdue = !is_done_col && now_unix_sec > 0 && due_unix < now_unix_sec;
    let label = if overdue {
        format!("Overdue {mon} {d}")
    } else {
        format!("{mon} {d}")
    };
    Some((label, overdue))
}

fn hex_to_tone(hex: &str) -> Option<TokenId> {
    let h = hex.trim().to_ascii_lowercase();
    match h.as_str() {
        "#4bce97" | "#10b981" | "#94c748" => Some(TokenId::StatusSuccess),
        "#e2b203" | "#faa53d" | "#f59e0b" | "#f97316" => Some(TokenId::StatusWarning),
        "#f87462" | "#ef4444" | "#e774bb" => Some(TokenId::StatusDanger),
        "#579dff" | "#60c6d2" | "#3b82f6" | "#9f8fef" | "#8b5cf6" => Some(TokenId::StatusInfo),
        "#8590a2" | "#6b7280" => Some(TokenId::TextSecondary),
        _ => None,
    }
}

fn column_tone(col: &ColumnData) -> TokenId {
    if !col.color.is_empty() {
        if let Some(t) = hex_to_tone(&col.color) {
            return t;
        }
    }
    let lower = col.name.to_ascii_lowercase();
    if lower.contains("done") || lower.contains("complete") {
        TokenId::StatusSuccess
    } else if lower.contains("progress") || lower.contains("doing") {
        TokenId::StatusWarning
    } else if lower.contains("review") || lower.contains("qa") {
        TokenId::StatusInfo
    } else if lower.contains("block") {
        TokenId::StatusDanger
    } else {
        TokenId::TextSecondary
    }
}

fn format_json_scalar(val: &JsonVal) -> Option<String> {
    match val {
        JsonVal::Str(s) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                Some(t.to_owned())
            }
        }
        JsonVal::Num(n) => {
            if n.fract() == 0.0 {
                Some(format!("{}", *n as i64))
            } else {
                Some(format!("{n}"))
            }
        }
        JsonVal::Bool(b) => Some(if *b { "true" } else { "false" }.to_owned()),
        _ => None,
    }
}

fn parse_workspaces(body: &str) -> Option<Vec<WorkspaceInfo>> {
    let val = parse_json(body)?;
    if val.is_null() {
        return Some(Vec::new());
    }
    let arr = val.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let Some(id) = non_empty_str(item, "id") else {
            continue;
        };
        let name = non_empty_str(item, "name").unwrap_or("Workspace");
        out.push(WorkspaceInfo {
            id: id.to_owned(),
            name: name.to_owned(),
        });
    }
    Some(out)
}

fn parse_boards(body: &str) -> Option<Vec<BoardSummary>> {
    let val = parse_json(body)?;
    if val.is_null() {
        return Some(Vec::new());
    }
    let arr = val.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        if non_empty_str(item, "closed_at").is_some() {
            continue;
        }
        let Some(id) = non_empty_str(item, "id") else {
            continue;
        };
        let name = non_empty_str(item, "name").unwrap_or("Board").to_owned();
        let code = non_empty_str(item, "code").unwrap_or("").to_owned();
        out.push(BoardSummary {
            id: id.to_owned(),
            name,
            code,
        });
    }
    Some(out)
}

fn parse_ticket(item: &JsonVal) -> Option<TicketData> {
    if non_empty_str(item, "archived_at").is_some() {
        return None;
    }
    let id = non_empty_str(item, "id")?.to_owned();
    let ticket_number = item.get("ticket_number").and_then(|v| v.as_i64()).unwrap_or(0);
    let ticket_code = non_empty_str(item, "ticket_code").unwrap_or("").to_owned();
    let title = non_empty_str(item, "title").unwrap_or("Untitled").to_owned();
    let description = item
        .get("description")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    // Mello stores sparse ticket positions as BIGINT multiples of 1 << 32, so keep full f64 range.
    let position = item.get("position").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let end_date = non_empty_str(item, "end_date").unwrap_or("").to_owned();
    let pic_name = item
        .get("pic_user")
        .and_then(|u| non_empty_str(u, "name"))
        .unwrap_or("")
        .to_owned();

    let mut labels = Vec::new();
    if let Some(arr) = item.get("labels").and_then(|v| v.as_array()) {
        for l in arr {
            let name = non_empty_str(l, "name").unwrap_or("");
            if name.is_empty() {
                continue;
            }
            let color = non_empty_str(l, "color").unwrap_or("").to_owned();
            labels.push(LabelData {
                name: name.to_owned(),
                color,
            });
        }
    }

    let mut members = Vec::new();
    if let Some(arr) = item.get("members").and_then(|v| v.as_array()) {
        for m in arr {
            if let Some(name) = non_empty_str(m, "name") {
                members.push(name.to_owned());
            }
        }
    }

    let comment_count = item.get("comment_count").and_then(|v| v.as_i64()).unwrap_or(0);
    let attachment_count = item
        .get("attachment_count")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let github_link_count = item
        .get("github_link_count")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let mut github_link_kinds = Vec::new();
    if let Some(arr) = item.get("github_link_kinds").and_then(|v| v.as_array()) {
        for k in arr {
            if let Some(ks) = k.as_str() {
                let lbl = github_kind_label(ks);
                if !lbl.is_empty() && !github_link_kinds.iter().any(|x| x == lbl) {
                    github_link_kinds.push(lbl.to_owned());
                }
            }
        }
    }
    let checklist_item_count = item
        .get("checklist_item_count")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let checklist_checked_count = item
        .get("checklist_checked_count")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);

    let mut visible_custom_fields = Vec::new();
    if let Some(arr) = item.get("custom_fields").and_then(|v| v.as_array()) {
        for f in arr {
            let visible = f
                .get("is_visible_on_card")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !visible {
                continue;
            }
            let Some(name) = non_empty_str(f, "name") else {
                continue;
            };
            let field_type = non_empty_str(f, "type").unwrap_or("text");
            let pos = f.get("position").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let display_text = if field_type == "checkbox" {
                match f.get("value").and_then(|v| v.as_bool()) {
                    Some(true) => format!("✓ {name}"),
                    Some(false) => format!("[ ] {name}"),
                    None => continue,
                }
            } else {
                let val_str = non_empty_str(f, "display_value")
                    .map(str::to_owned)
                    .or_else(|| {
                        let raw = f.get("value").and_then(format_json_scalar)?;
                        if field_type == "dropdown" {
                            if let Some(opts) = f.get("options").and_then(|v| v.as_array()) {
                                if let Some(lbl) = opts
                                    .iter()
                                    .find(|opt| non_empty_str(opt, "id") == Some(raw.as_str()))
                                    .and_then(|opt| non_empty_str(opt, "label"))
                                {
                                    return Some(lbl.to_owned());
                                }
                            }
                        }
                        Some(raw)
                    });
                let Some(vs) = val_str else {
                    continue;
                };
                format!("{name}: {vs}")
            };
            visible_custom_fields.push(CustomFieldDisplay {
                display_text,
                position: pos,
            });
        }
        visible_custom_fields.sort_by(|a, b| a.position.total_cmp(&b.position));
    }

    Some(TicketData {
        id,
        ticket_number,
        ticket_code,
        title,
        description,
        position,
        end_date,
        pic_name,
        labels,
        members,
        comment_count,
        attachment_count,
        github_link_count,
        github_link_kinds,
        checklist_item_count,
        checklist_checked_count,
        visible_custom_fields,
    })
}

fn parse_board_detail(body: &str) -> Option<BoardDetail> {
    let val = parse_json(body)?;
    let id = non_empty_str(&val, "id")?.to_owned();
    let workspace_id = non_empty_str(&val, "workspace_id").unwrap_or("").to_owned();
    let name = non_empty_str(&val, "name").unwrap_or("Board").to_owned();
    let code = non_empty_str(&val, "code").unwrap_or("").to_owned();

    let mut columns = Vec::new();
    if let Some(col_arr) = val.get("columns").and_then(|v| v.as_array()) {
        for c in col_arr {
            if non_empty_str(c, "archived_at").is_some() {
                continue;
            }
            let Some(cid) = non_empty_str(c, "id") else {
                continue;
            };
            let cname = non_empty_str(c, "name").unwrap_or("Column").to_owned();
            let pos = c.get("position").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let color = non_empty_str(c, "color").unwrap_or("").to_owned();

            let mut tickets = Vec::new();
            if let Some(t_arr) = c.get("tickets").and_then(|v| v.as_array()) {
                for t in t_arr {
                    if let Some(parsed) = parse_ticket(t) {
                        tickets.push(parsed);
                    }
                }
            }
            tickets.sort_by(|a, b| a.position.total_cmp(&b.position));
            columns.push(ColumnData {
                id: cid.to_owned(),
                name: cname,
                position: pos,
                color,
                tickets,
            });
        }
    }
    columns.sort_by(|a, b| a.position.total_cmp(&b.position));

    Some(BoardDetail {
        id,
        workspace_id,
        name,
        code,
        columns,
    })
}

fn demo_label(name: &str, color: &str) -> LabelData {
    LabelData {
        name: name.to_owned(),
        color: color.to_owned(),
    }
}

fn demo_ticket(
    id: &str,
    num: i64,
    code: &str,
    title: &str,
    pos: f64,
    end_date: &str,
    pic: &str,
    labels: Vec<LabelData>,
    members: Vec<&str>,
    comments: i64,
    attachments: i64,
    gh_count: i64,
    gh_kinds: Vec<&str>,
    check_done: i64,
    check_total: i64,
    custom_fields: Vec<&str>,
) -> TicketData {
    TicketData {
        id: id.to_owned(),
        ticket_number: num,
        ticket_code: code.to_owned(),
        title: title.to_owned(),
        description: String::new(),
        position: pos,
        end_date: end_date.to_owned(),
        pic_name: pic.to_owned(),
        labels,
        members: members.into_iter().map(str::to_owned).collect(),
        comment_count: comments,
        attachment_count: attachments,
        github_link_count: gh_count,
        github_link_kinds: gh_kinds.into_iter().map(str::to_owned).collect(),
        checklist_item_count: check_total,
        checklist_checked_count: check_done,
        visible_custom_fields: custom_fields
            .into_iter()
            .enumerate()
            .map(|(i, text)| CustomFieldDisplay {
                display_text: text.to_owned(),
                position: i as f64,
            })
            .collect(),
    }
}

fn build_demo_workspaces() -> Vec<WorkspaceInfo> {
    vec![
        WorkspaceInfo {
            id: "demo-ws-eng".to_owned(),
            name: "Engineering".to_owned(),
        },
        WorkspaceInfo {
            id: "demo-ws-design".to_owned(),
            name: "Product Design".to_owned(),
        },
    ]
}

fn build_demo_boards(ws_id: &str) -> Vec<BoardSummary> {
    if ws_id == "demo-ws-design" {
        vec![BoardSummary {
            id: "demo-board-dsn".to_owned(),
            name: "Q1 Design System".to_owned(),
            code: "DSN".to_owned(),
        }]
    } else {
        vec![
            BoardSummary {
                id: "demo-board-mel".to_owned(),
                name: "Mello Platform Sprint".to_owned(),
                code: "MEL".to_owned(),
            },
            BoardSummary {
                id: "demo-board-mob".to_owned(),
                name: "Mobile Release".to_owned(),
                code: "MOB".to_owned(),
            },
        ]
    }
}

fn build_demo_board_detail(board_id: &str) -> BoardDetail {
    if board_id == "demo-board-mob" {
        return BoardDetail {
            id: "demo-board-mob".to_owned(),
            workspace_id: "demo-ws-eng".to_owned(),
            name: "Mobile Release".to_owned(),
            code: "MOB".to_owned(),
            columns: vec![
                ColumnData {
                    id: "mob-todo".to_owned(),
                    name: "To Do".to_owned(),
                    position: 0.0,
                    color: "#579dff".to_owned(),
                    tickets: vec![
                        demo_ticket(
                            "m-1",
                            41,
                            "MOB-41",
                            "Verify WAMR Fast-Interp bundle limits on iOS",
                            4_294_967_296.0,
                            "2027-01-12T00:00:00Z",
                            "Bob Tran",
                            vec![demo_label("Chore", "#8590a2")],
                            vec!["Bob Tran"],
                            1,
                            0,
                            1,
                            vec!["PR"],
                            2,
                            4,
                            vec!["Priority: Medium"],
                        ),
                        demo_ticket(
                            "m-2",
                            42,
                            "MOB-42",
                            "Test RTL padding mirroring on compact screens",
                            8_589_934_592.0,
                            "",
                            "Carol Le",
                            vec![demo_label("Feature", "#579dff")],
                            vec!["Carol Le"],
                            0,
                            1,
                            0,
                            vec![],
                            0,
                            0,
                            vec![],
                        ),
                    ],
                },
                ColumnData {
                    id: "mob-prog".to_owned(),
                    name: "In Progress".to_owned(),
                    position: 1.0,
                    color: "#faa53d".to_owned(),
                    tickets: vec![demo_ticket(
                        "m-3",
                        43,
                        "MOB-43",
                        "Publish Android release candidate APK",
                        4_294_967_296.0,
                        "2027-01-08T00:00:00Z",
                        "Alice Nguyen",
                        vec![demo_label("Urgent", "#f87462")],
                        vec!["Alice Nguyen", "Bob Tran"],
                        3,
                        1,
                        1,
                        vec!["PR"],
                        4,
                        5,
                        vec!["✓ QA Ready"],
                    )],
                },
                ColumnData {
                    id: "mob-done".to_owned(),
                    name: "Done".to_owned(),
                    position: 2.0,
                    color: "#4bce97".to_owned(),
                    tickets: vec![demo_ticket(
                        "m-4",
                        40,
                        "MOB-40",
                        "Ship offline emulator host controls",
                        4_294_967_296.0,
                        "",
                        "Alice Nguyen",
                        vec![demo_label("Feature", "#579dff")],
                        vec!["Alice Nguyen"],
                        2,
                        0,
                        2,
                        vec!["PR", "issue"],
                        3,
                        3,
                        vec![],
                    )],
                },
            ],
        };
    }

    if board_id == "demo-board-dsn" {
        return BoardDetail {
            id: "demo-board-dsn".to_owned(),
            workspace_id: "demo-ws-design".to_owned(),
            name: "Q1 Design System".to_owned(),
            code: "DSN".to_owned(),
            columns: vec![
                ColumnData {
                    id: "dsn-todo".to_owned(),
                    name: "To Do".to_owned(),
                    position: 0.0,
                    color: "#579dff".to_owned(),
                    tickets: vec![demo_ticket(
                        "d-1",
                        11,
                        "DSN-11",
                        "Audit dark & high-contrast token contrast ratios",
                        4_294_967_296.0,
                        "2027-01-15T00:00:00Z",
                        "Carol Le",
                        vec![demo_label("Feature", "#579dff")],
                        vec!["Carol Le"],
                        2,
                        2,
                        0,
                        vec![],
                        1,
                        3,
                        vec!["Priority: High"],
                    )],
                },
                ColumnData {
                    id: "dsn-rev".to_owned(),
                    name: "In Review".to_owned(),
                    position: 1.0,
                    color: "#9f8fef".to_owned(),
                    tickets: vec![demo_ticket(
                        "d-2",
                        12,
                        "DSN-12",
                        "Finalize Kanban column spacing tokens",
                        4_294_967_296.0,
                        "2027-01-06T00:00:00Z",
                        "Alice Nguyen",
                        vec![demo_label("Chore", "#8590a2")],
                        vec!["Alice Nguyen", "Carol Le"],
                        4,
                        1,
                        1,
                        vec!["PR"],
                        2,
                        2,
                        vec!["✓ QA Ready"],
                    )],
                },
            ],
        };
    }

    // Default: Mello Platform Sprint [MEL]
    BoardDetail {
        id: "demo-board-mel".to_owned(),
        workspace_id: "demo-ws-eng".to_owned(),
        name: "Mello Platform Sprint".to_owned(),
        code: "MEL".to_owned(),
        columns: vec![
            ColumnData {
                id: "col-backlog".to_owned(),
                name: "Backlog".to_owned(),
                position: 0.0,
                color: "#8590a2".to_owned(),
                tickets: vec![
                    demo_ticket(
                        "t-101",
                        101,
                        "MEL-101",
                        "Support saved filter presets on board view",
                        4_294_967_296.0,
                        "2027-01-20T00:00:00Z",
                        "Carol Le",
                        vec![demo_label("Feature", "#579dff")],
                        vec!["Carol Le"],
                        2,
                        0,
                        1,
                        vec!["issue"],
                        1,
                        4,
                        vec!["Priority: Medium"],
                    ),
                    demo_ticket(
                        "t-102",
                        102,
                        "MEL-102",
                        "Archive stale webhook delivery records",
                        8_589_934_592.0,
                        "",
                        "Bob Tran",
                        vec![demo_label("Chore", "#8590a2")],
                        vec!["Bob Tran"],
                        0,
                        0,
                        0,
                        vec![],
                        0,
                        0,
                        vec![],
                    ),
                ],
            },
            ColumnData {
                id: "col-todo".to_owned(),
                name: "To Do".to_owned(),
                position: 1.0,
                color: "#579dff".to_owned(),
                tickets: vec![
                    demo_ticket(
                        "t-103",
                        103,
                        "MEL-103",
                        "Fix board filter reset when switching workspaces",
                        4_294_967_296.0,
                        "2027-01-01T00:00:00Z",
                        "Alice Nguyen",
                        vec![demo_label("Bug", "#f87462"), demo_label("Urgent", "#faa53d")],
                        vec!["Alice Nguyen", "Bob Tran"],
                        3,
                        1,
                        1,
                        vec!["PR"],
                        1,
                        3,
                        vec!["Priority: High", "[ ] QA Ready"],
                    ),
                    demo_ticket(
                        "t-104",
                        104,
                        "MEL-104",
                        "Add keyboard shortcut guide popover",
                        8_589_934_592.0,
                        "2027-01-14T00:00:00Z",
                        "Carol Le",
                        vec![demo_label("Feature", "#579dff")],
                        vec!["Carol Le"],
                        1,
                        0,
                        0,
                        vec![],
                        0,
                        2,
                        vec![],
                    ),
                ],
            },
            ColumnData {
                id: "col-progress".to_owned(),
                name: "In Progress".to_owned(),
                position: 2.0,
                color: "#faa53d".to_owned(),
                tickets: vec![
                    demo_ticket(
                        "t-105",
                        105,
                        "MEL-105",
                        "Port Mello Kanban board to Mezon Capp Wasm",
                        4_294_967_296.0,
                        "2027-01-05T00:00:00Z",
                        "Alice Nguyen",
                        vec![demo_label("Feature", "#579dff"), demo_label("Urgent", "#faa53d")],
                        vec!["Alice Nguyen", "Bob Tran", "Carol Le"],
                        5,
                        2,
                        2,
                        vec!["PR", "branch"],
                        3,
                        5,
                        vec!["Priority: High", "✓ QA Ready"],
                    ),
                    demo_ticket(
                        "t-106",
                        106,
                        "MEL-106",
                        "Harden SSRF validation on attachment import",
                        8_589_934_592.0,
                        "2027-01-09T00:00:00Z",
                        "Bob Tran",
                        vec![demo_label("Bug", "#f87462")],
                        vec!["Bob Tran"],
                        2,
                        0,
                        1,
                        vec!["PR"],
                        2,
                        4,
                        vec!["Priority: High"],
                    ),
                ],
            },
            ColumnData {
                id: "col-review".to_owned(),
                name: "In Review".to_owned(),
                position: 3.0,
                color: "#9f8fef".to_owned(),
                tickets: vec![demo_ticket(
                    "t-107",
                    107,
                    "MEL-107",
                    "Optimize ticket label hydration SQL query",
                    4_294_967_296.0,
                    "2027-01-04T00:00:00Z",
                    "Bob Tran",
                    vec![demo_label("Chore", "#8590a2")],
                    vec!["Bob Tran", "Alice Nguyen"],
                    4,
                    0,
                    1,
                    vec!["PR"],
                    3,
                    3,
                    vec!["✓ QA Ready"],
                )],
            },
            ColumnData {
                id: "col-done".to_owned(),
                name: "Done".to_owned(),
                position: 4.0,
                color: "#4bce97".to_owned(),
                tickets: vec![
                    demo_ticket(
                        "t-108",
                        108,
                        "MEL-108",
                        "Backfill board_members for legacy workspaces",
                        4_294_967_296.0,
                        "",
                        "Alice Nguyen",
                        vec![demo_label("Chore", "#8590a2")],
                        vec!["Alice Nguyen"],
                        1,
                        0,
                        1,
                        vec!["commit"],
                        2,
                        2,
                        vec![],
                    ),
                    demo_ticket(
                        "t-109",
                        109,
                        "MEL-109",
                        "Ship WebP attachment thumbnail pipeline",
                        8_589_934_592.0,
                        "2027-01-01T00:00:00Z",
                        "Carol Le",
                        vec![demo_label("Feature", "#579dff")],
                        vec!["Carol Le", "Bob Tran"],
                        6,
                        3,
                        2,
                        vec!["PR", "issue"],
                        5,
                        5,
                        vec!["✓ QA Ready"],
                    ),
                ],
            },
        ],
    }
}

impl MelloBoardApp {
    fn next_commit(&mut self) -> CommitBuilder {
        self.commit_seq += 1;
        CommitBuilder::new(self.commit_seq, self.ack_event_seq)
    }

    fn alloc_dyn_id(&mut self) -> u32 {
        let id = self.next_dyn_id;
        self.next_dyn_id += 1;
        if self.next_dyn_id >= DYN_ID_WRAP {
            self.next_dyn_id = DYN_ID_START;
        }
        id
    }

    fn bind_dyn_action(&mut self, action: DynAction) -> u32 {
        let hid = self.next_dyn_handler;
        self.next_dyn_handler += 1;
        self.dyn_handlers.push((hid, action));
        hid
    }

    fn cancel_data_requests(&mut self) {
        for req in [
            &mut self.workspaces_req,
            &mut self.boards_req,
            &mut self.board_req,
        ] {
            if *req != 0 {
                self.caps.cancel(*req);
                *req = 0;
            }
        }
    }

    fn cancel_auth_requests(&mut self) {
        for req in [&mut self.host_session_req, &mut self.login_req] {
            if *req != 0 {
                self.caps.cancel(*req);
                *req = 0;
            }
        }
        self.auth_in_flight = false;
    }

    fn save_access_token(&mut self, token: &str) {
        self.access_token = token.to_owned();
        let _ = self.caps.kv_set(KV_ACCESS_TOKEN, token);
    }

    fn clear_access_token(&mut self) {
        self.access_token.clear();
        let _ = self.caps.kv_delete(KV_ACCESS_TOKEN);
    }

    fn save_user_badge(&mut self, badge: &str) {
        self.user_badge = badge.to_owned();
        let _ = self.caps.kv_set(KV_USER_BADGE, badge);
    }

    fn save_workspace_id(&mut self, ws_id: &str) {
        self.saved_workspace_id = ws_id.to_owned();
        let _ = self.caps.kv_set(KV_WORKSPACE_ID, ws_id);
    }

    fn save_board_id(&mut self, board_id: &str) {
        self.saved_board_id = board_id.to_owned();
        let _ = self.caps.kv_set(KV_BOARD_ID, board_id);
    }

    fn ticket_matches(&self, ticket: &TicketData, board_code: &str) -> bool {
        if let Some(ref lbl_filter) = self.selected_label {
            if !ticket.labels.iter().any(|l| l.name == *lbl_filter) {
                return false;
            }
        }
        let q = self.search_query.trim().to_ascii_lowercase();
        if q.is_empty() {
            return true;
        }
        if ticket.title.to_ascii_lowercase().contains(&q) {
            return true;
        }
        if ticket.display_ref(board_code).to_ascii_lowercase().contains(&q) {
            return true;
        }
        if ticket.description.to_ascii_lowercase().contains(&q) {
            return true;
        }
        if ticket.pic_name.to_ascii_lowercase().contains(&q) {
            return true;
        }
        if ticket
            .labels
            .iter()
            .any(|l| l.name.to_ascii_lowercase().contains(&q))
        {
            return true;
        }
        if ticket
            .members
            .iter()
            .any(|m| m.to_ascii_lowercase().contains(&q))
        {
            return true;
        }
        false
    }

    fn has_active_filters(&self) -> bool {
        !self.search_query.trim().is_empty()
            || self.selected_label.is_some()
            || self.selected_column_id.is_some()
    }

    fn collect_board_labels(board: &BoardDetail) -> Vec<LabelData> {
        let mut out: Vec<LabelData> = Vec::new();
        for col in &board.columns {
            for t in &col.tickets {
                for l in &t.labels {
                    if !out.iter().any(|existing| existing.name == l.name) {
                        out.push(l.clone());
                        if out.len() >= MAX_LABEL_CHIPS {
                            return out;
                        }
                    }
                }
            }
        }
        out
    }

    fn active_workspace_name(&self) -> &str {
        self.workspaces
            .iter()
            .find(|w| w.id == self.active_workspace_id)
            .map(|w| w.name.as_str())
            .unwrap_or("Workspace")
    }

    fn load_demo_data(&mut self, reason: &str) {
        self.cancel_auth_requests();
        self.cancel_data_requests();
        self.loading = false;
        self.is_demo = true;
        self.error_banner.clear();
        self.boards_open = false;
        self.filters_open = false;
        self.workspaces = build_demo_workspaces();
        let ws_id = self.workspaces[0].id.clone();
        self.active_workspace_id = ws_id.clone();
        self.boards = build_demo_boards(&ws_id);
        let b_id = self.boards[0].id.clone();
        self.active_board_id = b_id.clone();
        self.current_board = Some(build_demo_board_detail(&b_id));
        self.selected_label = None;
        self.selected_column_id = None;
        self.auth_summary = format!("Demo Mode — Live sign-in unavailable ({reason})");
        self.render_board_view(false);
    }

    fn maybe_bootstrap_auth(&mut self) {
        if self.bootstrap_started
            || !self.kv_access_loaded
            || !self.kv_badge_loaded
            || !self.kv_ws_loaded
            || !self.kv_board_loaded
        {
            return;
        }
        self.bootstrap_started = true;
        if !self.access_token.is_empty() {
            self.auth_summary = if self.user_badge.is_empty() {
                "Restoring Mello session…".to_owned()
            } else {
                format!("Signed in: {}", self.user_badge)
            };
            self.loading = true;
            self.fetch_workspaces();
        } else {
            self.pending_action = Some(PendingAction::LoadWorkspaces);
            self.start_host_login(true);
        }
    }

    fn start_host_login(&mut self, force_refresh: bool) {
        self.cancel_auth_requests();
        self.cancel_data_requests();
        self.auth_in_flight = true;
        self.loading = true;
        self.error_banner.clear();
        self.auth_summary = "Signing in via Mezon…".to_owned();
        self.render_board_view(false);
        self.host_session_req = self.caps.auth_get_host_session(force_refresh);
    }

    fn fetch_workspaces(&mut self) {
        self.cancel_data_requests();
        if self.access_token.is_empty() {
            self.pending_action = Some(PendingAction::LoadWorkspaces);
            if !self.auth_in_flight {
                self.start_host_login(true);
            }
            return;
        }
        self.loading = true;
        self.error_banner.clear();
        self.pending_action = Some(PendingAction::LoadWorkspaces);
        let url = format!("{MELLO_API_BASE}/workspaces");
        let bearer = format!("Bearer {}", self.access_token);
        self.workspaces_req = self.caps.net_fetch(
            &url,
            "GET",
            &[("Authorization", &bearer), ("Accept", "application/json")],
            None,
        );
    }

    fn fetch_boards(&mut self, workspace_id: &str) {
        self.cancel_data_requests();
        if self.access_token.is_empty() {
            self.pending_action = Some(PendingAction::LoadBoards {
                workspace_id: workspace_id.to_owned(),
            });
            if !self.auth_in_flight {
                self.start_host_login(true);
            }
            return;
        }
        self.loading = true;
        self.error_banner.clear();
        self.pending_action = Some(PendingAction::LoadBoards {
            workspace_id: workspace_id.to_owned(),
        });
        let url = format!("{MELLO_API_BASE}/workspaces/{workspace_id}/boards");
        let bearer = format!("Bearer {}", self.access_token);
        self.boards_req = self.caps.net_fetch(
            &url,
            "GET",
            &[("Authorization", &bearer), ("Accept", "application/json")],
            None,
        );
    }

    fn fetch_board(&mut self, board_id: &str) {
        self.cancel_data_requests();
        if self.access_token.is_empty() {
            self.pending_action = Some(PendingAction::LoadBoard {
                board_id: board_id.to_owned(),
            });
            if !self.auth_in_flight {
                self.start_host_login(true);
            }
            return;
        }
        self.loading = true;
        self.error_banner.clear();
        self.pending_action = Some(PendingAction::LoadBoard {
            board_id: board_id.to_owned(),
        });
        let url = format!("{MELLO_API_BASE}/boards/{board_id}");
        let bearer = format!("Bearer {}", self.access_token);
        self.board_req = self.caps.net_fetch(
            &url,
            "GET",
            &[("Authorization", &bearer), ("Accept", "application/json")],
            None,
        );
    }

    fn replay_pending_action(&mut self) {
        match self.pending_action.clone() {
            Some(PendingAction::LoadWorkspaces) | None => self.fetch_workspaces(),
            Some(PendingAction::LoadBoards { workspace_id }) => self.fetch_boards(&workspace_id),
            Some(PendingAction::LoadBoard { board_id }) => self.fetch_board(&board_id),
        }
    }

    fn handle_unauthorized(&mut self, retry_action: PendingAction) -> bool {
        if !self.reauthed_for_pending {
            self.reauthed_for_pending = true;
            self.clear_access_token();
            self.pending_action = Some(retry_action);
            self.start_host_login(true);
            return true;
        }
        self.reauthed_for_pending = false;
        self.pending_action = None;
        self.loading = false;
        self.auth_summary = "Unauthorized — Mezon session rejected".to_owned();
        self.error_banner =
            "Session expired or unauthorized (HTTP 401). Click Re-auth to retry.".to_owned();
        self.render_board_view(false);
        false
    }

    fn handle_login_response(&mut self, http_status: i64, resp_body: &str) {
        self.auth_in_flight = false;
        if !(200..300).contains(&http_status) {
            let msg = extract_error_message(resp_body, http_status);
            if self.current_board.is_none() {
                self.load_demo_data(&msg);
            } else {
                self.loading = false;
                self.auth_summary = format!("Sign-in failed ({msg})");
                self.error_banner = format!("Mello sign-in failed: {msg}");
                self.pending_action = None;
                self.render_board_view(false);
            }
            return;
        }
        let Some(val) = parse_json(resp_body) else {
            if self.current_board.is_none() {
                self.load_demo_data("invalid JSON");
            } else {
                self.loading = false;
                self.auth_summary = "Sign-in failed (invalid JSON)".to_owned();
                self.render_board_view(false);
            }
            return;
        };
        let Some(access) = val.get("access_token").and_then(|v| v.as_str()) else {
            if self.current_board.is_none() {
                self.load_demo_data("missing access_token");
            } else {
                self.loading = false;
                self.auth_summary = "Sign-in failed (missing access_token)".to_owned();
                self.render_board_view(false);
            }
            return;
        };
        if access.is_empty() {
            if self.current_board.is_none() {
                self.load_demo_data("empty access_token");
            }
            return;
        }

        let name = val
            .get("user")
            .and_then(|u| non_empty_str(u, "name"))
            .unwrap_or("");
        let email = val
            .get("user")
            .and_then(|u| non_empty_str(u, "email"))
            .unwrap_or("");
        let badge = format_user_badge(name, email);

        let was_demo = self.is_demo;
        self.is_demo = false;
        self.error_banner.clear();
        if was_demo {
            self.workspaces.clear();
            self.boards.clear();
            self.active_workspace_id.clear();
            self.active_board_id.clear();
            self.current_board = None;
            self.selected_label = None;
            self.selected_column_id = None;
        }
        self.save_access_token(access);
        self.save_user_badge(&badge);
        self.auth_summary = format!("Signed in: {badge}");
        log_info("mello board signed in via /api/auth/mezon-login");
        self.replay_pending_action();
    }

    fn handle_workspaces_response(&mut self, http_status: i64, resp_body: &str) {
        if http_status == 401 {
            self.handle_unauthorized(PendingAction::LoadWorkspaces);
            return;
        }
        self.reauthed_for_pending = false;
        if !(200..300).contains(&http_status) {
            self.loading = false;
            self.pending_action = None;
            let msg = extract_error_message(resp_body, http_status);
            self.error_banner = format!("Failed to load workspaces: {msg}");
            self.render_board_view(false);
            return;
        }
        let Some(workspaces) = parse_workspaces(resp_body) else {
            self.loading = false;
            self.pending_action = None;
            self.error_banner = "Invalid workspaces response".to_owned();
            self.render_board_view(false);
            return;
        };
        self.workspaces = workspaces;
        if self.workspaces.is_empty() {
            self.loading = false;
            self.pending_action = None;
            self.active_workspace_id.clear();
            self.boards.clear();
            self.active_board_id.clear();
            self.current_board = None;
            self.error_banner.clear();
            self.render_board_view(false);
            return;
        }
        let chosen_ws = self
            .workspaces
            .iter()
            .find(|w| w.id == self.saved_workspace_id)
            .unwrap_or(&self.workspaces[0])
            .id
            .clone();
        self.active_workspace_id = chosen_ws.clone();
        self.save_workspace_id(&chosen_ws);
        self.fetch_boards(&chosen_ws);
    }

    fn handle_boards_response(&mut self, http_status: i64, resp_body: &str) {
        let ws_id = self.active_workspace_id.clone();
        if http_status == 401 {
            self.handle_unauthorized(PendingAction::LoadBoards {
                workspace_id: ws_id,
            });
            return;
        }
        self.reauthed_for_pending = false;
        if !(200..300).contains(&http_status) {
            self.loading = false;
            self.pending_action = None;
            let msg = extract_error_message(resp_body, http_status);
            self.error_banner = format!("Failed to load boards: {msg}");
            self.render_board_view(false);
            return;
        }
        let Some(boards) = parse_boards(resp_body) else {
            self.loading = false;
            self.pending_action = None;
            self.error_banner = "Invalid boards response".to_owned();
            self.render_board_view(false);
            return;
        };
        self.boards = boards;
        if self.boards.is_empty() {
            self.loading = false;
            self.pending_action = None;
            self.active_board_id.clear();
            self.current_board = None;
            self.error_banner.clear();
            self.render_board_view(false);
            return;
        }
        let chosen_board = self
            .boards
            .iter()
            .find(|b| b.id == self.saved_board_id)
            .unwrap_or(&self.boards[0])
            .id
            .clone();
        self.active_board_id = chosen_board.clone();
        self.save_board_id(&chosen_board);
        self.fetch_board(&chosen_board);
    }

    fn handle_board_response(&mut self, http_status: i64, resp_body: &str) {
        let b_id = self.active_board_id.clone();
        if http_status == 401 {
            self.handle_unauthorized(PendingAction::LoadBoard { board_id: b_id });
            return;
        }
        self.reauthed_for_pending = false;
        self.loading = false;
        self.pending_action = None;
        if !(200..300).contains(&http_status) {
            let msg = extract_error_message(resp_body, http_status);
            self.error_banner = format!("Failed to load board: {msg}");
            self.render_board_view(false);
            return;
        }
        let Some(board) = parse_board_detail(resp_body) else {
            self.error_banner = "Invalid board response".to_owned();
            self.render_board_view(false);
            return;
        };
        self.error_banner.clear();
        self.selected_label = None;
        self.selected_column_id = None;
        self.active_board_id = board.id.clone();
        self.current_board = Some(board);
        self.render_board_view(false);
    }

    fn render_board_view(&mut self, reset_search_input: bool) {
        let old_switcher = self.switcher_child_id.take();
        let old_chips = self.chips_child_id.take();
        let old_board = self.board_child_id.take();
        self.dyn_handlers.clear();
        self.next_dyn_handler = DYN_HANDLER_START;

        let filter_active = self.has_active_filters();
        let ws_name = self.active_workspace_name().to_owned();
        let is_compact = self.is_compact;
        let is_demo = self.is_demo;
        let loading = self.loading;
        let now_unix = self.wall_clock_unix_sec;
        let selected_label = self.selected_label.clone();
        let selected_col_id = self.selected_column_id.clone();
        let workspaces = self.workspaces.clone();
        let boards = self.boards.clone();
        let active_ws_id = self.active_workspace_id.clone();
        let active_board_id = self.active_board_id.clone();
        let board_opt = self.current_board.clone();
        let auth_summary = self.auth_summary.clone();
        let error_banner = self.error_banner.clone();

        let show_boards_popover =
            !workspaces.is_empty() && (self.boards_open || board_opt.is_none());
        let show_filter_popover = self.filters_open;

        // Compact 1-line title + 1-line subtitle (counts + auth/demo state)
        let (title_text, meta_text) = match &board_opt {
            Some(board) => {
                let bname = if board.code.is_empty() {
                    board.name.clone()
                } else {
                    format!("{} [{}]", board.name, board.code)
                };
                let t = if ws_name.is_empty() {
                    bname
                } else {
                    format!("{ws_name} / {bname}")
                };
                let total = board.total_tickets();
                let mut shown = 0usize;
                for col in &board.columns {
                    if let Some(ref cid) = selected_col_id {
                        if col.id != *cid {
                            continue;
                        }
                    }
                    shown += col
                        .tickets
                        .iter()
                        .filter(|tk| self.ticket_matches(tk, &board.code))
                        .count();
                }
                let counts = if filter_active {
                    format!(
                        "{} columns · showing {shown}/{total} tickets",
                        board.columns.len()
                    )
                } else {
                    format!("{} columns · {total} tickets", board.columns.len())
                };
                let meta = if auth_summary.is_empty() {
                    counts
                } else {
                    format!("{counts} · {auth_summary}")
                };
                (t, meta)
            }
            None => (
                "Mello Board".to_owned(),
                if !auth_summary.is_empty() {
                    auth_summary
                } else if loading {
                    "Connecting to Mello…".to_owned()
                } else {
                    "No board loaded".to_owned()
                },
            ),
        };

        let switcher_root_id = if show_boards_popover {
            Some(self.alloc_dyn_id())
        } else {
            None
        };
        let chips_root_id = if board_opt.is_some() {
            Some(self.alloc_dyn_id())
        } else {
            None
        };
        let board_root_id = self.alloc_dyn_id();

        let mut c = self.next_commit();
        if let Some(id) = old_switcher {
            c.destroy_subtree(id);
        }
        if let Some(id) = old_chips {
            c.destroy_subtree(id);
        }
        if let Some(id) = old_board {
            c.destroy_subtree(id);
        }

        c.set_text(NODE_BOARD_TITLE, &title_text, 0)
            .set_text(NODE_BOARD_META, &meta_text, 0)
            .patch_props(
                NODE_BTN_BOARDS,
                PropList::new()
                    .variant(if show_boards_popover {
                        "primary"
                    } else {
                        "secondary"
                    })
                    .disabled(workspaces.is_empty()),
            )
            .patch_props(
                NODE_BTN_FILTER,
                PropList::new()
                    .label(if filter_active {
                        "Filter •"
                    } else {
                        "Filter"
                    })
                    .variant(if show_filter_popover || filter_active {
                        "primary"
                    } else {
                        "secondary"
                    }),
            )
            .patch_props(
                NODE_BTN_SHARE,
                PropList::new().disabled(!self.can_post_card || board_opt.is_none()),
            )
            .patch_props(
                NODE_BTN_CLEAR_FILTER,
                PropList::new().disabled(!filter_active),
            )
            .patch_props(
                NODE_BOARDS_POPOVER,
                PropList::new().open(show_boards_popover),
            )
            .patch_props(
                NODE_FILTER_POPOVER,
                PropList::new().open(show_filter_popover),
            );
        if reset_search_input {
            c.set_text(NODE_SEARCH_INPUT, "", self.search_revision);
        }

        // 1. Switcher drawer contents (Workspaces & Boards)
        if let Some(sw_id) = switcher_root_id {
            c.create_node(sw_id, NodeKind::Column, NODE_BOARDS_INNER, 0)
                .patch_props(sw_id, PropList::new().gap(TokenId::SpaceXs).width_fill());

            let ws_row = self.alloc_dyn_id();
            c.create_node(ws_row, NodeKind::Row, sw_id, 0).patch_props(
                ws_row,
                PropList::new()
                    .gap(TokenId::SpaceXs)
                    .i32(PropId::Align, 1)
                    .width_fill(),
            );
            let ws_lbl = self.alloc_dyn_id();
            c.create_node(ws_lbl, NodeKind::Text, ws_row, 0)
                .patch_props(
                    ws_lbl,
                    PropList::new()
                        .token(PropId::Variant, TokenId::TypeCaption)
                        .tone(TokenId::TextMuted),
                )
                .set_text(ws_lbl, "Workspace:", 0);
            for (i, ws) in workspaces.iter().enumerate() {
                let btn_id = self.alloc_dyn_id();
                let hid = self.bind_dyn_action(DynAction::SelectWorkspace(ws.id.clone()));
                let active = ws.id == active_ws_id;
                c.create_node(btn_id, NodeKind::Button, ws_row, (i + 1) as u32)
                    .patch_props(
                        btn_id,
                        PropList::new()
                            .label(ws.name.clone())
                            .variant(if active { "primary" } else { "secondary" }),
                    )
                    .bind_handler(btn_id, EventKind::Press, hid);
            }

            if !boards.is_empty() {
                let b_row = self.alloc_dyn_id();
                c.create_node(b_row, NodeKind::Row, sw_id, 1).patch_props(
                    b_row,
                    PropList::new()
                        .gap(TokenId::SpaceXs)
                        .i32(PropId::Align, 1)
                        .width_fill(),
                );
                let b_lbl = self.alloc_dyn_id();
                c.create_node(b_lbl, NodeKind::Text, b_row, 0)
                    .patch_props(
                        b_lbl,
                        PropList::new()
                            .token(PropId::Variant, TokenId::TypeCaption)
                            .tone(TokenId::TextMuted),
                    )
                    .set_text(b_lbl, "Board:", 0);
                for (i, b) in boards.iter().enumerate() {
                    let btn_id = self.alloc_dyn_id();
                    let hid = self.bind_dyn_action(DynAction::SelectBoard(b.id.clone()));
                    let active = b.id == active_board_id;
                    let label = if b.code.is_empty() {
                        b.name.clone()
                    } else {
                        format!("{} ({})", b.name, b.code)
                    };
                    c.create_node(btn_id, NodeKind::Button, b_row, (i + 1) as u32)
                        .patch_props(
                            btn_id,
                            PropList::new()
                                .label(label)
                                .variant(if active { "primary" } else { "secondary" }),
                        )
                        .bind_handler(btn_id, EventKind::Press, hid);
                }
            }
            self.switcher_child_id = Some(sw_id);
        }

        // 2. Column & Label filter chips inside Filter popover
        if let (Some(ch_id), Some(board)) = (chips_root_id, &board_opt) {
            c.create_node(ch_id, NodeKind::Column, NODE_CHIPS_SLOT, 0)
                .patch_props(ch_id, PropList::new().gap(TokenId::SpaceXs).width_fill());

            let col_row = self.alloc_dyn_id();
            c.create_node(col_row, NodeKind::Row, ch_id, 0).patch_props(
                col_row,
                PropList::new()
                    .gap(TokenId::SpaceXs)
                    .i32(PropId::Align, 1)
                    .width_fill(),
            );
            let col_lbl = self.alloc_dyn_id();
            c.create_node(col_lbl, NodeKind::Text, col_row, 0)
                .patch_props(
                    col_lbl,
                    PropList::new()
                        .token(PropId::Variant, TokenId::TypeCaption)
                        .tone(TokenId::TextMuted),
                )
                .set_text(col_lbl, "Columns:", 0);
            let all_cols_btn = self.alloc_dyn_id();
            let all_cols_hid = self.bind_dyn_action(DynAction::SelectColumn(None));
            c.create_node(all_cols_btn, NodeKind::Button, col_row, 1)
                .patch_props(
                    all_cols_btn,
                    PropList::new()
                        .label(format!("All ({})", board.columns.len()))
                        .variant(if selected_col_id.is_none() {
                            "primary"
                        } else {
                            "secondary"
                        }),
                )
                .bind_handler(all_cols_btn, EventKind::Press, all_cols_hid);
            for (i, col) in board.columns.iter().enumerate() {
                let matching = col
                    .tickets
                    .iter()
                    .filter(|t| self.ticket_matches(t, &board.code))
                    .count();
                let count_str = if filter_active {
                    format!("{matching}/{}", col.tickets.len())
                } else {
                    format!("{}", col.tickets.len())
                };
                let btn_id = self.alloc_dyn_id();
                let hid = self.bind_dyn_action(DynAction::SelectColumn(Some(col.id.clone())));
                let active = selected_col_id.as_deref() == Some(col.id.as_str());
                c.create_node(btn_id, NodeKind::Button, col_row, (i + 2) as u32)
                    .patch_props(
                        btn_id,
                        PropList::new()
                            .label(format!("{} ({count_str})", col.name))
                            .variant(if active { "primary" } else { "secondary" }),
                    )
                    .bind_handler(btn_id, EventKind::Press, hid);
            }

            let unique_labels = Self::collect_board_labels(board);
            if !unique_labels.is_empty() {
                let lbl_row = self.alloc_dyn_id();
                c.create_node(lbl_row, NodeKind::Row, ch_id, 1).patch_props(
                    lbl_row,
                    PropList::new()
                        .gap(TokenId::SpaceXs)
                        .i32(PropId::Align, 1)
                        .width_fill(),
                );
                let lbl_cap = self.alloc_dyn_id();
                c.create_node(lbl_cap, NodeKind::Text, lbl_row, 0)
                    .patch_props(
                        lbl_cap,
                        PropList::new()
                            .token(PropId::Variant, TokenId::TypeCaption)
                            .tone(TokenId::TextMuted),
                    )
                    .set_text(lbl_cap, "Labels:", 0);
                let all_lbl_btn = self.alloc_dyn_id();
                let all_lbl_hid = self.bind_dyn_action(DynAction::ClearLabel);
                c.create_node(all_lbl_btn, NodeKind::Button, lbl_row, 1)
                    .patch_props(
                        all_lbl_btn,
                        PropList::new()
                            .label("All Labels")
                            .variant(if selected_label.is_none() {
                                "primary"
                            } else {
                                "secondary"
                            }),
                    )
                    .bind_handler(all_lbl_btn, EventKind::Press, all_lbl_hid);
                for (i, l) in unique_labels.iter().enumerate() {
                    let btn_id = self.alloc_dyn_id();
                    let hid = self.bind_dyn_action(DynAction::ToggleLabel(l.name.clone()));
                    let active = selected_label.as_deref() == Some(l.name.as_str());
                    c.create_node(btn_id, NodeKind::Button, lbl_row, (i + 2) as u32)
                        .patch_props(
                            btn_id,
                            PropList::new()
                                .label(l.name.clone())
                                .variant(if active { "primary" } else { "secondary" }),
                        )
                        .bind_handler(btn_id, EventKind::Press, hid);
                }
            }
            self.chips_child_id = Some(ch_id);
        }

        // 3. Board columns & cards (optional error alert only when non-demo error occurred)
        let columns_parent_id = if !error_banner.is_empty() && board_opt.is_some() {
            c.create_node(board_root_id, NodeKind::Column, NODE_BOARD_SLOT, 0)
                .patch_props(
                    board_root_id,
                    PropList::new().gap(TokenId::SpaceSm).width_fill(),
                );
            let alert_id = self.alloc_dyn_id();
            c.create_node(alert_id, NodeKind::Text, board_root_id, 0)
                .patch_props(
                    alert_id,
                    PropList::new()
                        .token(PropId::Variant, TokenId::TypeCaption)
                        .tone(TokenId::StatusDanger),
                )
                .set_text(alert_id, &error_banner, 0);
            let inner_id = self.alloc_dyn_id();
            (inner_id, board_root_id, 1u32)
        } else {
            (board_root_id, NODE_BOARD_SLOT, 0u32)
        };

        if let Some(board) = &board_opt {
            let (cols_node_id, cols_parent, cols_idx) = columns_parent_id;
            let visible_cols: Vec<&ColumnData> = board
                .columns
                .iter()
                .filter(|col| {
                    selected_col_id
                        .as_deref()
                        .map_or(true, |cid| col.id == cid)
                })
                .collect();

            if visible_cols.is_empty() {
                let empty_msg = self.alloc_dyn_id();
                c.create_node(cols_node_id, NodeKind::Column, cols_parent, cols_idx)
                    .patch_props(
                        cols_node_id,
                        PropList::new()
                            .gap(TokenId::SpaceSm)
                            .padding(TokenId::SpaceMd)
                            .surface(TokenId::SurfaceSubtle)
                            .radius(TokenId::RadiusMd)
                            .width_fill(),
                    )
                    .create_node(empty_msg, NodeKind::Text, cols_node_id, 0)
                    .patch_props(
                        empty_msg,
                        PropList::new()
                            .token(PropId::Variant, TokenId::TypeBody)
                            .tone(TokenId::TextMuted),
                    )
                    .set_text(empty_msg, "This board has no open columns.", 0);
            } else {
                let stacked = is_compact || selected_col_id.is_some() || visible_cols.len() <= 1;
                if stacked {
                    c.create_node(cols_node_id, NodeKind::Column, cols_parent, cols_idx)
                        .patch_props(
                            cols_node_id,
                            PropList::new().gap(TokenId::SpaceSm).width_fill(),
                        );
                } else {
                    c.create_node(cols_node_id, NodeKind::Row, cols_parent, cols_idx)
                        .patch_props(
                            cols_node_id,
                            PropList::new()
                                .gap(TokenId::SpaceSm)
                                .i32(PropId::Align, 0)
                                .width_fill(),
                        );
                }

                let max_cards = if selected_col_id.is_some() {
                    MAX_CARDS_SINGLE_COL
                } else {
                    MAX_CARDS_MULTI_COL
                };

                for (ci, col) in visible_cols.iter().enumerate() {
                    let col_node = self.alloc_dyn_id();
                    let col_props = if stacked {
                        PropList::new()
                            .surface(TokenId::SurfaceSubtle)
                            .token(PropId::Border, TokenId::BorderSubtle)
                            .radius(TokenId::RadiusMd)
                            .padding(TokenId::SpaceSm)
                            .gap(TokenId::SpaceSm)
                            .width_fill()
                    } else {
                        PropList::new()
                            .surface(TokenId::SurfaceSubtle)
                            .token(PropId::Border, TokenId::BorderSubtle)
                            .radius(TokenId::RadiusMd)
                            .padding(TokenId::SpaceSm)
                            .gap(TokenId::SpaceSm)
                            .push(PropId::MinWidth, PropVal::SizeDp(180.0))
                            .f32(PropId::Weight, 1.0)
                    };
                    c.create_node(col_node, NodeKind::Column, cols_node_id, ci as u32)
                        .patch_props(col_node, col_props);

                    let col_hdr = self.alloc_dyn_id();
                    let col_title = self.alloc_dyn_id();
                    let col_count = self.alloc_dyn_id();
                    let matching_tickets: Vec<&TicketData> = col
                        .tickets
                        .iter()
                        .filter(|tk| self.ticket_matches(tk, &board.code))
                        .collect();
                    let count_str = if filter_active {
                        format!("{}/{}", matching_tickets.len(), col.tickets.len())
                    } else {
                        format!("{}", col.tickets.len())
                    };
                    c.create_node(col_hdr, NodeKind::Row, col_node, 0)
                        .patch_props(
                            col_hdr,
                            PropList::new()
                                .i32(PropId::Align, 1)
                                .i32(PropId::Justify, 3)
                                .width_fill(),
                        )
                        .create_node(col_title, NodeKind::Text, col_hdr, 0)
                        .patch_props(
                            col_title,
                            PropList::new()
                                .token(PropId::Variant, TokenId::TypeSubtitle)
                                .tone(column_tone(col))
                                .f32(PropId::Weight, 1.0),
                        )
                        .set_text(col_title, &format!("● {}", col.name), 0)
                        .create_node(col_count, NodeKind::Text, col_hdr, 1)
                        .patch_props(
                            col_count,
                            PropList::new()
                                .token(PropId::Variant, TokenId::TypeMono)
                                .tone(TokenId::TextMuted),
                        )
                        .set_text(col_count, &count_str, 0);

                    let div_id = self.alloc_dyn_id();
                    c.create_node(div_id, NodeKind::Divider, col_node, 1);

                    let is_done_col = col.name.to_ascii_lowercase().contains("done");
                    if matching_tickets.is_empty() {
                        let empty_tk = self.alloc_dyn_id();
                        c.create_node(empty_tk, NodeKind::Text, col_node, 2)
                            .patch_props(
                                empty_tk,
                                PropList::new()
                                    .token(PropId::Variant, TokenId::TypeCaption)
                                    .tone(TokenId::TextMuted),
                            )
                            .set_text(
                                empty_tk,
                                if filter_active {
                                    "No matching tickets"
                                } else {
                                    "No tickets"
                                },
                                0,
                            );
                    } else {
                        let render_count = matching_tickets.len().min(max_cards);
                        for (ti, ticket) in matching_tickets[..render_count].iter().enumerate() {
                            let card_id = self.alloc_dyn_id();
                            let mut card_child_idx = 0u32;
                            c.create_node(card_id, NodeKind::Column, col_node, (ti + 2) as u32)
                                .patch_props(
                                    card_id,
                                    PropList::new()
                                        .surface(TokenId::SurfaceElevated)
                                        .token(PropId::Border, TokenId::BorderSubtle)
                                        .radius(TokenId::RadiusSm)
                                        .padding(TokenId::SpaceSm)
                                        .gap(TokenId::SpaceXs)
                                        .width_fill(),
                                );

                            // 1. Top row: Labels (or "Task") + ticket code
                            let top_row = self.alloc_dyn_id();
                            let lbl_node = self.alloc_dyn_id();
                            let code_node = self.alloc_dyn_id();
                            let (lbl_text, lbl_tone) = if ticket.labels.is_empty() {
                                ("Task".to_owned(), TokenId::TextMuted)
                            } else {
                                let mut parts: Vec<String> = ticket
                                    .labels
                                    .iter()
                                    .take(3)
                                    .map(|l| format!("[{}]", l.name))
                                    .collect();
                                if ticket.labels.len() > 3 {
                                    parts.push(format!("+{}", ticket.labels.len() - 3));
                                }
                                let tone = hex_to_tone(&ticket.labels[0].color)
                                    .unwrap_or(TokenId::TextSecondary);
                                (parts.join(" "), tone)
                            };
                            c.create_node(top_row, NodeKind::Row, card_id, card_child_idx)
                                .patch_props(
                                    top_row,
                                    PropList::new()
                                        .i32(PropId::Align, 1)
                                        .i32(PropId::Justify, 3)
                                        .width_fill(),
                                )
                                .create_node(lbl_node, NodeKind::Text, top_row, 0)
                                .patch_props(
                                    lbl_node,
                                    PropList::new()
                                        .token(PropId::Variant, TokenId::TypeCaption)
                                        .tone(lbl_tone)
                                        .f32(PropId::Weight, 1.0),
                                )
                                .set_text(lbl_node, &lbl_text, 0)
                                .create_node(code_node, NodeKind::Text, top_row, 1)
                                .patch_props(
                                    code_node,
                                    PropList::new()
                                        .token(PropId::Variant, TokenId::TypeMono)
                                        .tone(TokenId::TextMuted),
                                )
                                .set_text(code_node, &ticket.display_ref(&board.code), 0);
                            card_child_idx += 1;

                            // 2. Title
                            let title_node = self.alloc_dyn_id();
                            let card_title = if is_done_col {
                                format!("✓ {}", ticket.title)
                            } else {
                                ticket.title.clone()
                            };
                            c.create_node(title_node, NodeKind::Text, card_id, card_child_idx)
                                .patch_props(
                                    title_node,
                                    PropList::new()
                                        .token(PropId::Variant, TokenId::TypeBody)
                                        .tone(if is_done_col {
                                            TokenId::TextMuted
                                        } else {
                                            TokenId::TextPrimary
                                        }),
                                )
                                .set_text(title_node, &card_title, 0);
                            card_child_idx += 1;

                            // 3. Visible custom fields
                            if !ticket.visible_custom_fields.is_empty() {
                                let cf_node = self.alloc_dyn_id();
                                let cf_text = ticket
                                    .visible_custom_fields
                                    .iter()
                                    .map(|f| f.display_text.as_str())
                                    .collect::<Vec<_>>()
                                    .join(" · ");
                                c.create_node(cf_node, NodeKind::Text, card_id, card_child_idx)
                                    .patch_props(
                                        cf_node,
                                        PropList::new()
                                            .token(PropId::Variant, TokenId::TypeCaption)
                                            .tone(TokenId::TextSecondary),
                                    )
                                    .set_text(cf_node, &cf_text, 0);
                                card_child_idx += 1;
                            }

                            // 4. Meta footer row (separate due-date node so only overdue date turns red)
                            let due_info = if !ticket.end_date.is_empty() {
                                format_due_date(&ticket.end_date, now_unix, is_done_col)
                            } else {
                                None
                            };
                            let mut meta_parts: Vec<String> = Vec::new();
                            if ticket.checklist_item_count > 0 {
                                meta_parts.push(format!(
                                    "✓ {}/{}",
                                    ticket.checklist_checked_count, ticket.checklist_item_count
                                ));
                            }
                            if ticket.comment_count > 0 {
                                meta_parts.push(format!("💬 {}", ticket.comment_count));
                            }
                            if ticket.attachment_count > 0 {
                                meta_parts.push(format!("📎 {}", ticket.attachment_count));
                            }
                            if ticket.github_link_count > 0 {
                                if ticket.github_link_kinds.is_empty() {
                                    meta_parts.push(format!("GH {}", ticket.github_link_count));
                                } else {
                                    meta_parts.push(format!(
                                        "GH {} ({})",
                                        ticket.github_link_count,
                                        ticket.github_link_kinds.join(", ")
                                    ));
                                }
                            }

                            let assignee_str = if !ticket.pic_name.is_empty() {
                                let extra = ticket
                                    .members
                                    .iter()
                                    .filter(|m| m.as_str() != ticket.pic_name.as_str())
                                    .count();
                                let short = short_member_name(&ticket.pic_name);
                                if extra > 0 {
                                    format!("@{short} +{extra}")
                                } else {
                                    format!("@{short}")
                                }
                            } else if !ticket.members.is_empty() {
                                let short = short_member_name(&ticket.members[0]);
                                if ticket.members.len() > 1 {
                                    format!("@{short} +{}", ticket.members.len() - 1)
                                } else {
                                    format!("@{short}")
                                }
                            } else {
                                String::new()
                            };

                            if due_info.is_some()
                                || !meta_parts.is_empty()
                                || !assignee_str.is_empty()
                            {
                                let foot_row = self.alloc_dyn_id();
                                c.create_node(foot_row, NodeKind::Row, card_id, card_child_idx)
                                    .patch_props(
                                        foot_row,
                                        PropList::new()
                                            .gap(TokenId::SpaceXs)
                                            .i32(PropId::Align, 1)
                                            .i32(PropId::Justify, 3)
                                            .width_fill(),
                                    );
                                let mut fidx = 0u32;
                                if due_info.is_some() || !meta_parts.is_empty() {
                                    let left_meta = self.alloc_dyn_id();
                                    c.create_node(left_meta, NodeKind::Row, foot_row, fidx)
                                        .patch_props(
                                            left_meta,
                                            PropList::new()
                                                .gap(TokenId::SpaceXs)
                                                .i32(PropId::Align, 1)
                                                .f32(PropId::Weight, 1.0),
                                        );
                                    let mut lidx = 0u32;
                                    if let Some((date_str, is_overdue)) = due_info {
                                        let due_node = self.alloc_dyn_id();
                                        let due_txt = if meta_parts.is_empty() {
                                            date_str
                                        } else {
                                            format!("{date_str} ·")
                                        };
                                        c.create_node(due_node, NodeKind::Text, left_meta, lidx)
                                            .patch_props(
                                                due_node,
                                                PropList::new()
                                                    .token(PropId::Variant, TokenId::TypeCaption)
                                                    .tone(if is_overdue {
                                                        TokenId::StatusDanger
                                                    } else {
                                                        TokenId::TextMuted
                                                    }),
                                            )
                                            .set_text(due_node, &due_txt, 0);
                                        lidx += 1;
                                    }
                                    if !meta_parts.is_empty() {
                                        let meta_node = self.alloc_dyn_id();
                                        let meta_txt = meta_parts.join(" · ");
                                        c.create_node(meta_node, NodeKind::Text, left_meta, lidx)
                                            .patch_props(
                                                meta_node,
                                                PropList::new()
                                                    .token(PropId::Variant, TokenId::TypeCaption)
                                                    .tone(TokenId::TextMuted),
                                            )
                                            .set_text(meta_node, &meta_txt, 0);
                                    }
                                    fidx += 1;
                                }
                                if !assignee_str.is_empty() {
                                    let as_node = self.alloc_dyn_id();
                                    c.create_node(as_node, NodeKind::Text, foot_row, fidx)
                                        .patch_props(
                                            as_node,
                                            PropList::new()
                                                .token(PropId::Variant, TokenId::TypeCaption)
                                                .tone(TokenId::TextSecondary),
                                        )
                                        .set_text(as_node, &assignee_str, 0);
                                }
                            }
                        }

                        if matching_tickets.len() > max_cards {
                            let more_id = self.alloc_dyn_id();
                            let remaining = matching_tickets.len() - max_cards;
                            c.create_node(
                                more_id,
                                NodeKind::Text,
                                col_node,
                                (render_count + 2) as u32,
                            )
                            .patch_props(
                                more_id,
                                PropList::new()
                                    .token(PropId::Variant, TokenId::TypeCaption)
                                    .tone(TokenId::TextMuted),
                            )
                            .set_text(
                                more_id,
                                &format!("… +{remaining} more tickets (use Filter or focus column)"),
                                0,
                            );
                        }
                    }
                }
            }
        } else {
            let msg_id = self.alloc_dyn_id();
            let (empty_msg, msg_tone) = if !error_banner.is_empty() {
                (error_banner, TokenId::StatusDanger)
            } else if loading {
                ("Loading Mello board…".to_owned(), TokenId::TextSecondary)
            } else if workspaces.is_empty() {
                (
                    "No workspaces found in your Mello account.".to_owned(),
                    TokenId::TextSecondary,
                )
            } else if boards.is_empty() {
                (
                    "No open boards in this workspace.".to_owned(),
                    TokenId::TextSecondary,
                )
            } else {
                (
                    "Select a board to view its columns and tickets.".to_owned(),
                    TokenId::TextSecondary,
                )
            };
            c.create_node(board_root_id, NodeKind::Column, NODE_BOARD_SLOT, 0)
                .patch_props(
                    board_root_id,
                    PropList::new()
                        .gap(TokenId::SpaceSm)
                        .padding(TokenId::SpaceMd)
                        .surface(TokenId::SurfaceSubtle)
                        .radius(TokenId::RadiusMd)
                        .width_fill(),
                )
                .create_node(msg_id, NodeKind::Text, board_root_id, 0)
                .patch_props(
                    msg_id,
                    PropList::new()
                        .token(PropId::Variant, TokenId::TypeBody)
                        .tone(msg_tone),
                )
                .set_text(msg_id, &empty_msg, 0);
            if !is_demo && !loading {
                let demo_btn = self.alloc_dyn_id();
                c.create_node(demo_btn, NodeKind::Button, board_root_id, 1)
                    .patch_props(
                        demo_btn,
                        PropList::new()
                            .label("Load Demo Board")
                            .variant("secondary"),
                    )
                    .bind_handler(demo_btn, EventKind::Press, H_LOAD_DEMO);
            }
        }

        self.board_child_id = Some(board_root_id);
        c.send();
    }

    fn handle_dyn_action(&mut self, action: DynAction) {
        match action {
            DynAction::SelectWorkspace(ws_id) => {
                if ws_id == self.active_workspace_id {
                    return;
                }
                self.active_workspace_id = ws_id.clone();
                self.selected_label = None;
                self.selected_column_id = None;
                self.error_banner.clear();
                if self.is_demo {
                    self.boards = build_demo_boards(&ws_id);
                    if let Some(first) = self.boards.first() {
                        let b_id = first.id.clone();
                        self.active_board_id = b_id.clone();
                        self.current_board = Some(build_demo_board_detail(&b_id));
                    } else {
                        self.active_board_id.clear();
                        self.current_board = None;
                    }
                    self.render_board_view(false);
                } else {
                    self.boards.clear();
                    self.active_board_id.clear();
                    self.current_board = None;
                    self.save_workspace_id(&ws_id);
                    self.fetch_boards(&ws_id);
                    self.render_board_view(false);
                }
            }
            DynAction::SelectBoard(b_id) => {
                if b_id == self.active_board_id {
                    self.boards_open = false;
                    self.render_board_view(false);
                    return;
                }
                self.active_board_id = b_id.clone();
                self.boards_open = false;
                self.selected_label = None;
                self.selected_column_id = None;
                self.error_banner.clear();
                if self.is_demo {
                    self.current_board = Some(build_demo_board_detail(&b_id));
                    self.render_board_view(false);
                } else {
                    self.current_board = None;
                    self.save_board_id(&b_id);
                    self.fetch_board(&b_id);
                    self.render_board_view(false);
                }
            }
            DynAction::SelectColumn(col_opt) => {
                self.selected_column_id = col_opt;
                self.render_board_view(false);
            }
            DynAction::ToggleLabel(lbl) => {
                if self.selected_label.as_deref() == Some(lbl.as_str()) {
                    self.selected_label = None;
                } else {
                    self.selected_label = Some(lbl);
                }
                self.render_board_view(false);
            }
            DynAction::ClearLabel => {
                self.selected_label = None;
                self.render_board_view(false);
            }
        }
    }
}

impl Capp for MelloBoardApp {
    fn mount(&mut self, cfg: &MountConfig) {
        self.display_name = if cfg.display_name.is_empty() {
            "User".to_owned()
        } else {
            cfg.display_name.clone()
        };
        self.can_post_card = cfg.supports("chat_card_post");
        self.next_dyn_id = DYN_ID_START;
        self.next_dyn_handler = DYN_HANDLER_START;
        self.loading = true;
        self.auth_summary = "Initializing Mello session…".to_owned();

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
            // Compact header row
            .create_node(NODE_HEADER_ROW, NodeKind::Row, NODE_ROOT_COL, 0)
            .patch_props(
                NODE_HEADER_ROW,
                PropList::new()
                    .gap(TokenId::SpaceSm)
                    .i32(PropId::Align, 1)
                    .i32(PropId::Justify, 3)
                    .width_fill(),
            )
            .create_node(NODE_TITLE_GROUP, NodeKind::Row, NODE_HEADER_ROW, 0)
            .patch_props(
                NODE_TITLE_GROUP,
                PropList::new()
                    .gap(TokenId::SpaceSm)
                    .i32(PropId::Align, 1)
                    .f32(PropId::Weight, 1.0),
            )
            .create_node(NODE_LOGO_IMG, NodeKind::Image, NODE_TITLE_GROUP, 0)
            .patch_props(
                NODE_LOGO_IMG,
                PropList::new()
                    .str(PropId::Src, "asset://assets/icon.png")
                    .str(PropId::AccessibilityLabel, "Mello logo")
                    .width_dp(28.0)
                    .height_dp(28.0)
                    .radius(TokenId::RadiusSm),
            )
            .create_node(NODE_TITLE_COL, NodeKind::Column, NODE_TITLE_GROUP, 1)
            .patch_props(NODE_TITLE_COL, PropList::new().f32(PropId::Weight, 1.0))
            .create_node(NODE_BOARD_TITLE, NodeKind::Text, NODE_TITLE_COL, 0)
            .patch_props(
                NODE_BOARD_TITLE,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeTitle)
                    .tone(TokenId::TextPrimary),
            )
            .set_text(NODE_BOARD_TITLE, "Mello Board", 0)
            .create_node(NODE_BOARD_META, NodeKind::Text, NODE_TITLE_COL, 1)
            .patch_props(
                NODE_BOARD_META,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextMuted),
            )
            .set_text(NODE_BOARD_META, "Initializing Mello session…", 0)
            .create_node(NODE_ACTIONS_GROUP, NodeKind::Row, NODE_HEADER_ROW, 1)
            .patch_props(
                NODE_ACTIONS_GROUP,
                PropList::new().gap(TokenId::SpaceXs).i32(PropId::Align, 1),
            )
            .create_node(NODE_BTN_BOARDS, NodeKind::Button, NODE_ACTIONS_GROUP, 0)
            .patch_props(
                NODE_BTN_BOARDS,
                PropList::new()
                    .label("Boards")
                    .variant("secondary")
                    .disabled(true),
            )
            .bind_handler(NODE_BTN_BOARDS, EventKind::Press, H_TOGGLE_BOARDS)
            .create_node(NODE_BTN_FILTER, NodeKind::Button, NODE_ACTIONS_GROUP, 1)
            .patch_props(
                NODE_BTN_FILTER,
                PropList::new().label("Filter").variant("secondary"),
            )
            .bind_handler(NODE_BTN_FILTER, EventKind::Press, H_TOGGLE_FILTERS)
            .create_node(NODE_BTN_REFRESH, NodeKind::Button, NODE_ACTIONS_GROUP, 2)
            .patch_props(
                NODE_BTN_REFRESH,
                PropList::new().label("Refresh").variant("secondary"),
            )
            .bind_handler(NODE_BTN_REFRESH, EventKind::Press, H_REFRESH)
            .create_node(NODE_BTN_REAUTH, NodeKind::Button, NODE_ACTIONS_GROUP, 3)
            .patch_props(
                NODE_BTN_REAUTH,
                PropList::new().label("Re-auth").variant("secondary"),
            )
            .bind_handler(NODE_BTN_REAUTH, EventKind::Press, H_REAUTH)
            .create_node(NODE_BTN_OPEN_WEB, NodeKind::Button, NODE_ACTIONS_GROUP, 4)
            .patch_props(
                NODE_BTN_OPEN_WEB,
                PropList::new().label("Open in Mello").variant("secondary"),
            )
            .bind_handler(NODE_BTN_OPEN_WEB, EventKind::Press, H_OPEN_WEB)
            .create_node(NODE_BTN_SHARE, NodeKind::Button, NODE_ACTIONS_GROUP, 5)
            .patch_props(
                NODE_BTN_SHARE,
                PropList::new()
                    .label("Share Board")
                    .variant("primary")
                    .disabled(true),
            )
            .bind_handler(NODE_BTN_SHARE, EventKind::Press, H_SHARE)
            // Collapsible workspace/board switcher popover
            .create_node(NODE_BOARDS_POPOVER, NodeKind::Popover, NODE_ROOT_COL, 1)
            .patch_props(
                NODE_BOARDS_POPOVER,
                PropList::new()
                    .open(false)
                    .str(PropId::Role, "region")
                    .str(PropId::AccessibilityLabel, "Workspaces and boards")
                    .width_fill()
                    .padding(TokenId::SpaceSm)
                    .surface(TokenId::SurfaceSubtle)
                    .token(PropId::Border, TokenId::BorderSubtle)
                    .radius(TokenId::RadiusMd),
            )
            .create_node(NODE_BOARDS_INNER, NodeKind::Column, NODE_BOARDS_POPOVER, 0)
            .patch_props(NODE_BOARDS_INNER, PropList::new().width_fill())
            // Collapsible filter popover (preserves persistent IME-safe Input state)
            .create_node(NODE_FILTER_POPOVER, NodeKind::Popover, NODE_ROOT_COL, 2)
            .patch_props(
                NODE_FILTER_POPOVER,
                PropList::new()
                    .open(false)
                    .str(PropId::Role, "region")
                    .str(PropId::AccessibilityLabel, "Ticket filters")
                    .width_fill()
                    .padding(TokenId::SpaceSm)
                    .surface(TokenId::SurfaceSubtle)
                    .token(PropId::Border, TokenId::BorderSubtle)
                    .radius(TokenId::RadiusMd),
            )
            .create_node(NODE_FILTER_INNER, NodeKind::Column, NODE_FILTER_POPOVER, 0)
            .patch_props(
                NODE_FILTER_INNER,
                PropList::new().gap(TokenId::SpaceXs).width_fill(),
            )
            .create_node(NODE_FILTER_ROW, NodeKind::Row, NODE_FILTER_INNER, 0)
            .patch_props(
                NODE_FILTER_ROW,
                PropList::new()
                    .gap(TokenId::SpaceSm)
                    .i32(PropId::Align, 1)
                    .width_fill(),
            )
            .create_node(NODE_SEARCH_INPUT, NodeKind::Input, NODE_FILTER_ROW, 0)
            .patch_props(
                NODE_SEARCH_INPUT,
                PropList::new()
                    .placeholder("Filter tickets by title, code, label, or assignee…")
                    .i32(PropId::MaxLength, 100)
                    .f32(PropId::Weight, 1.0),
            )
            .bind_handler(NODE_SEARCH_INPUT, EventKind::Change, H_SEARCH_CHANGE)
            .create_node(NODE_BTN_CLEAR_FILTER, NodeKind::Button, NODE_FILTER_ROW, 1)
            .patch_props(
                NODE_BTN_CLEAR_FILTER,
                PropList::new()
                    .label("Clear Filters")
                    .variant("secondary")
                    .disabled(true),
            )
            .bind_handler(NODE_BTN_CLEAR_FILTER, EventKind::Press, H_CLEAR_FILTERS)
            .create_node(NODE_CHIPS_SLOT, NodeKind::Column, NODE_FILTER_INNER, 1)
            .patch_props(NODE_CHIPS_SLOT, PropList::new().width_fill())
            // Kanban board slot
            .create_node(NODE_BOARD_SLOT, NodeKind::Column, NODE_ROOT_COL, 3)
            .patch_props(NODE_BOARD_SLOT, PropList::new().width_fill());
        c.send();

        self.render_board_view(false);

        self.kv_access_req = self.caps.kv_get(KV_ACCESS_TOKEN);
        self.kv_badge_req = self.caps.kv_get(KV_USER_BADGE);
        self.kv_ws_req = self.caps.kv_get(KV_WORKSPACE_ID);
        self.kv_board_req = self.caps.kv_get(KV_BOARD_ID);
    }

    fn on_message(&mut self, msg: HostMessage) {
        match msg {
            HostMessage::HostUpdate(hu) => {
                let compact = hu.is_compact();
                if compact != self.is_compact {
                    self.is_compact = compact;
                    self.render_board_view(false);
                }
            }
            HostMessage::UiEvent(ev) => {
                self.ack_event_seq = ev.event_seq;
                match ev.handler_id {
                    H_TOGGLE_BOARDS => {
                        self.boards_open = !self.boards_open;
                        self.render_board_view(false);
                    }
                    H_TOGGLE_FILTERS => {
                        self.filters_open = !self.filters_open;
                        self.render_board_view(false);
                    }
                    H_REFRESH => {
                        if self.is_demo || self.access_token.is_empty() {
                            self.clear_access_token();
                            self.reauthed_for_pending = false;
                            self.pending_action = Some(PendingAction::LoadWorkspaces);
                            self.start_host_login(true);
                        } else if !self.active_board_id.is_empty() {
                            self.reauthed_for_pending = false;
                            self.fetch_board(&self.active_board_id.clone());
                            self.render_board_view(false);
                        } else {
                            self.reauthed_for_pending = false;
                            self.fetch_workspaces();
                            self.render_board_view(false);
                        }
                    }
                    H_REAUTH => {
                        self.clear_access_token();
                        let _ = self.caps.kv_delete(KV_USER_BADGE);
                        self.reauthed_for_pending = false;
                        self.pending_action = Some(PendingAction::LoadWorkspaces);
                        self.start_host_login(true);
                    }
                    H_OPEN_WEB => {
                        let url = match &self.current_board {
                            Some(b) if !self.is_demo && !b.id.is_empty() => {
                                format!("{MELLO_ORIGIN}/boards/{}", b.id)
                            }
                            _ => MELLO_ORIGIN.to_owned(),
                        };
                        let payload = format!(r#"{{"target":{}}}"#, json_escape(&url));
                        let _ = self.caps.call(CapId::Chat, 4, ev.gesture_token, &payload);
                    }
                    H_SHARE => {
                        if self.can_post_card {
                            if let Some(board) = &self.current_board {
                                let title = if board.code.is_empty() {
                                    board.name.clone()
                                } else {
                                    format!("{} [{}]", board.name, board.code)
                                };
                                let subtitle = format!(
                                    "{} · {} tickets",
                                    self.active_workspace_name(),
                                    board.total_tickets()
                                );
                                let body = board
                                    .columns
                                    .iter()
                                    .map(|col| format!("{}: {}", col.name, col.tickets.len()))
                                    .collect::<Vec<_>>()
                                    .join(" · ");
                                let _ = self.caps.chat_post_card(
                                    &title,
                                    &subtitle,
                                    Some(&body),
                                    ev.gesture_token,
                                );
                            }
                        }
                    }
                    H_SEARCH_CHANGE => {
                        if let Some(v) = ev.value {
                            self.search_query = v;
                        }
                        if let Some(rev) = ev.revision {
                            self.search_revision = rev;
                        }
                        self.render_board_view(false);
                    }
                    H_CLEAR_FILTERS => {
                        self.search_query.clear();
                        self.selected_label = None;
                        self.selected_column_id = None;
                        self.render_board_view(true);
                    }
                    H_LOAD_DEMO => {
                        self.load_demo_data("manual preview");
                    }
                    hid if hid >= DYN_HANDLER_START => {
                        if let Some((_, action)) =
                            self.dyn_handlers.iter().find(|(id, _)| *id == hid).cloned()
                        {
                            self.handle_dyn_action(action);
                        }
                    }
                    _ => {}
                }
            }
            HostMessage::CapResult {
                req_id,
                status,
                payload,
            } => {
                if req_id == 0 {
                    return;
                }
                if req_id == self.kv_access_req {
                    self.kv_access_req = 0;
                    if status == CapStatus::Ok as u16 {
                        if let Some(s) =
                            parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned))
                        {
                            self.access_token = s;
                        }
                    }
                    self.kv_access_loaded = true;
                    self.maybe_bootstrap_auth();
                    return;
                }
                if req_id == self.kv_badge_req {
                    self.kv_badge_req = 0;
                    if status == CapStatus::Ok as u16 {
                        if let Some(s) =
                            parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned))
                        {
                            self.user_badge = s;
                        }
                    }
                    self.kv_badge_loaded = true;
                    self.maybe_bootstrap_auth();
                    return;
                }
                if req_id == self.kv_ws_req {
                    self.kv_ws_req = 0;
                    if status == CapStatus::Ok as u16 {
                        if let Some(s) =
                            parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned))
                        {
                            self.saved_workspace_id = s;
                        }
                    }
                    self.kv_ws_loaded = true;
                    self.maybe_bootstrap_auth();
                    return;
                }
                if req_id == self.kv_board_req {
                    self.kv_board_req = 0;
                    if status == CapStatus::Ok as u16 {
                        if let Some(s) =
                            parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned))
                        {
                            self.saved_board_id = s;
                        }
                    }
                    self.kv_board_loaded = true;
                    self.maybe_bootstrap_auth();
                    return;
                }
                if req_id == self.host_session_req {
                    self.host_session_req = 0;
                    if status != CapStatus::Ok as u16 {
                        self.auth_in_flight = false;
                        if self.current_board.is_none() {
                            self.load_demo_data("host session unavailable");
                        } else {
                            self.loading = false;
                            self.auth_summary = "Host session unavailable".to_owned();
                            self.error_banner = "Could not obtain Mezon host session.".to_owned();
                            self.render_board_view(false);
                        }
                        return;
                    }
                    let Some(val) = parse_json(&payload) else {
                        self.auth_in_flight = false;
                        if self.current_board.is_none() {
                            self.load_demo_data("invalid host session");
                        }
                        return;
                    };
                    if let Some(ad) = val.get("authDate").and_then(|v| v.as_i64()) {
                        if ad > 0 {
                            self.wall_clock_unix_sec = ad;
                        }
                    }
                    let wad = val
                        .get("webAppData")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    if wad.is_empty() {
                        self.auth_in_flight = false;
                        if self.current_board.is_none() {
                            self.load_demo_data("empty webAppData");
                        }
                        return;
                    }
                    let encoded = base64_encode(wad.as_bytes());
                    let url = format!("{MELLO_API_BASE}/auth/mezon-login");
                    let body = format!(r#"{{"hashData":{}}}"#, json_escape(&encoded));
                    self.login_req = self.caps.net_fetch(
                        &url,
                        "POST",
                        &[
                            ("Content-Type", "application/json"),
                            ("Accept", "application/json"),
                        ],
                        Some(&body),
                    );
                    return;
                }
                if req_id == self.login_req {
                    self.login_req = 0;
                    if status != CapStatus::Ok as u16 {
                        self.auth_in_flight = false;
                        let msg = extract_error_message(&payload, status as i64);
                        if self.current_board.is_none() {
                            self.load_demo_data(&msg);
                        } else {
                            self.loading = false;
                            self.auth_summary = "Mello login network error".to_owned();
                            self.error_banner = format!("Mello login failed: {msg}");
                            self.pending_action = None;
                            self.render_board_view(false);
                        }
                        return;
                    }
                    let Some(net) = parse_json(&payload) else {
                        self.auth_in_flight = false;
                        if self.current_board.is_none() {
                            self.load_demo_data("invalid login response");
                        }
                        return;
                    };
                    let http_status = net.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                    let body = net.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                    self.handle_login_response(http_status, body);
                    return;
                }
                if req_id == self.workspaces_req {
                    self.workspaces_req = 0;
                    if status != CapStatus::Ok as u16 {
                        self.loading = false;
                        self.pending_action = None;
                        let msg = extract_error_message(&payload, status as i64);
                        log_warn(&format!("workspaces fetch failed: {msg}"));
                        if self.current_board.is_none() {
                            self.load_demo_data(&msg);
                        } else {
                            self.error_banner = format!("Failed to load workspaces: {msg}");
                            self.render_board_view(false);
                        }
                        return;
                    }
                    if let Some(net) = parse_json(&payload) {
                        let http_status = net.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                        let body = net.get("body").and_then(|v| v.as_str()).unwrap_or("[]");
                        self.handle_workspaces_response(http_status, body);
                    }
                    return;
                }
                if req_id == self.boards_req {
                    self.boards_req = 0;
                    if status != CapStatus::Ok as u16 {
                        self.loading = false;
                        self.pending_action = None;
                        let msg = extract_error_message(&payload, status as i64);
                        log_warn(&format!("boards fetch failed: {msg}"));
                        self.error_banner = format!("Failed to load boards: {msg}");
                        self.render_board_view(false);
                        return;
                    }
                    if let Some(net) = parse_json(&payload) {
                        let http_status = net.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                        let body = net.get("body").and_then(|v| v.as_str()).unwrap_or("[]");
                        self.handle_boards_response(http_status, body);
                    }
                    return;
                }
                if req_id == self.board_req {
                    self.board_req = 0;
                    if status != CapStatus::Ok as u16 {
                        self.loading = false;
                        self.pending_action = None;
                        let msg = extract_error_message(&payload, status as i64);
                        log_warn(&format!("board fetch failed: {msg}"));
                        self.error_banner = format!("Failed to load board: {msg}");
                        self.render_board_view(false);
                        return;
                    }
                    if let Some(net) = parse_json(&payload) {
                        let http_status = net.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                        let body = net.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                        self.handle_board_response(http_status, body);
                    }
                }
            }
            _ => {}
        }
    }
}

export_capp!(MelloBoardApp);
