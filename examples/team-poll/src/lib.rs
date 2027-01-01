use mezon_capp_sdk::{
    export_capp, json_escape, log_warn, parse_json, CapClient, CapStatus, Capp, CommitBuilder,
    EventKind, HostMessage, MountConfig, NodeKind, PropId, PropList, TokenId,
};

const NODE_ROOT_COL: u32 = 1;
const NODE_HEADER_ROW: u32 = 2;
const NODE_LOGO_IMG: u32 = 3;
const NODE_ICON: u32 = 4;
const NODE_TITLE: u32 = 5;
const NODE_TOTAL: u32 = 6;
const NODE_ADD_ROW: u32 = 7;
const NODE_INPUT: u32 = 8;
const NODE_BTN_ADD: u32 = 9;
const NODE_SORT_ROW: u32 = 10;
const NODE_SORT_SWITCH: u32 = 11;
const NODE_SORT_LABEL: u32 = 12;
const NODE_SCROLL_LIST: u32 = 13;
const NODE_ACTIONS_ROW: u32 = 14;
const NODE_BTN_SHARE: u32 = 15;
const NODE_BTN_SYNC: u32 = 16;
const NODE_BTN_RESET: u32 = 17;
const NODE_MODAL: u32 = 18;
const NODE_MODAL_TEXT: u32 = 19;
const NODE_MODAL_BTNS: u32 = 20;
const NODE_BTN_CANCEL_RESET: u32 = 21;
const NODE_BTN_CONFIRM_RESET: u32 = 22;
const NODE_STATUS: u32 = 23;

const H_INPUT_CHANGE: u32 = 1;
const H_ADD: u32 = 2;
const H_SORT_TOGGLE: u32 = 3;
const H_SHARE: u32 = 4;
const H_SYNC: u32 = 5;
const H_RESET_OPEN: u32 = 6;
const H_RESET_CANCEL: u32 = 7;
const H_RESET_CONFIRM: u32 = 8;
const H_VOTE_BASE: u32 = 1000;

const POLL_API_ORIGIN: &str = "https://polls.example.com";

#[derive(Clone)]
struct PollOption {
    id: String,
    label: String,
    votes: i32,
    row_id: u32,
    label_id: u32,
    vote_btn_id: u32,
    handler_id: u32,
}

#[derive(Default)]
struct TeamPollApp {
    commit_seq: u32,
    ack_event_seq: u32,
    caps: CapClient,
    options: Vec<PollOption>,
    next_node_id: u32,
    next_custom_idx: u32,
    input_text: String,
    input_revision: u32,
    sort_by_votes: bool,
    modal_open: bool,
    can_post_card: bool,
    kv_get_req_id: u32,
    auth_req_id: u32,
    sync_net_req_id: u32,
}

impl TeamPollApp {
    fn next_commit(&mut self) -> CommitBuilder {
        self.commit_seq += 1;
        CommitBuilder::new(self.commit_seq, self.ack_event_seq)
    }

    fn alloc_node(&mut self) -> u32 {
        let id = self.next_node_id;
        self.next_node_id += 1;
        id
    }

    fn total_votes(&self) -> i32 {
        self.options.iter().map(|o| o.votes).sum()
    }

    fn format_option_label(opt: &PollOption, total: i32) -> String {
        let pct = if total > 0 {
            ((opt.votes as f64 / total as f64) * 100.0 + 0.5) as i32
        } else {
            0
        };
        format!("{} — {} ({}%)", opt.label, opt.votes, pct)
    }

    fn ordered_row_ids(&self) -> Vec<u32> {
        let mut indices: Vec<usize> = (0..self.options.len()).collect();
        if self.sort_by_votes {
            indices.sort_by(|&a, &b| self.options[b].votes.cmp(&self.options[a].votes).then(a.cmp(&b)));
        }
        indices.into_iter().map(|i| self.options[i].row_id).collect()
    }

    fn serialize_state_json(&self) -> String {
        let mut out = String::from(r#"{"options":["#);
        for (i, o) in self.options.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str(&format!(
                r#"{{"id":{},"label":{},"votes":{}}}"#,
                json_escape(&o.id),
                json_escape(&o.label),
                o.votes
            ));
        }
        out.push_str("]}");
        out
    }

    fn save_state(&mut self) {
        let json = self.serialize_state_json();
        let _ = self.caps.kv_set("poll_state", &json);
    }

    fn add_option_nodes(&self, c: &mut CommitBuilder, opt: &PollOption, index: u32, total: i32) {
        let text = Self::format_option_label(opt, total);
        c.create_node(opt.row_id, NodeKind::Row, NODE_SCROLL_LIST, index)
            .patch_props(
                opt.row_id,
                PropList::new()
                    .gap(TokenId::SpaceSm)
                    .padding(TokenId::SpaceSm)
                    .surface(TokenId::SurfaceSubtle)
                    .radius(TokenId::RadiusMd)
                    .i32(PropId::Justify, 3)
                    .width_fill(),
            )
            .create_node(opt.label_id, NodeKind::Text, opt.row_id, 0)
            .patch_props(
                opt.label_id,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeBody)
                    .tone(TokenId::TextPrimary)
                    .f32(PropId::Weight, 1.0),
            )
            .set_text(opt.label_id, &text, 0)
            .create_node(opt.vote_btn_id, NodeKind::Button, opt.row_id, 1)
            .patch_props(
                opt.vote_btn_id,
                PropList::new()
                    .label("+1 Vote")
                    .str(PropId::AccessibilityLabel, format!("Vote {}", opt.label))
                    .variant("secondary"),
            )
            .bind_handler(opt.vote_btn_id, EventKind::Press, opt.handler_id);
    }

    fn make_option(&mut self, id: String, label: String, votes: i32) -> PollOption {
        let row_id = self.alloc_node();
        let label_id = self.alloc_node();
        let vote_btn_id = self.alloc_node();
        let handler_id = H_VOTE_BASE + self.options.len() as u32;
        PollOption {
            id,
            label,
            votes,
            row_id,
            label_id,
            vote_btn_id,
            handler_id,
        }
    }

    fn refresh_all_labels_and_order(&mut self) {
        let total = self.total_votes();
        let ordered = self.ordered_row_ids();
        let mut c = self.next_commit();
        c.set_text(NODE_TOTAL, &format!("{total} total votes"), 0);
        for opt in &self.options {
            let txt = Self::format_option_label(opt, total);
            c.set_text(opt.label_id, &txt, 0);
        }
        c.patch_props(
            NODE_SCROLL_LIST,
            PropList::new().i32(PropId::ItemCount, self.options.len() as i32),
        );
        c.reorder_children(NODE_SCROLL_LIST, &ordered);
        c.send();
    }

    fn set_modal_open(&mut self, open: bool) {
        self.modal_open = open;
        let mut c = self.next_commit();
        c.patch_props(NODE_MODAL, PropList::new().open(open));
        c.send();
    }

    fn set_status(&mut self, msg: &str) {
        let mut c = self.next_commit();
        c.set_text(NODE_STATUS, msg, 0);
        c.send();
    }
}

impl Capp for TeamPollApp {
    fn mount(&mut self, cfg: &MountConfig) {
        self.can_post_card = cfg.supports("chat_card_post");
        self.next_node_id = 100;
        self.next_custom_idx = 0;

        let opt1 = self.make_option("opt_pho".to_owned(), "Phở bò".to_owned(), 1);
        self.options.push(opt1);
        let opt2 = self.make_option("opt_bun_cha".to_owned(), "Bún chả".to_owned(), 2);
        self.options.push(opt2);

        let total = self.total_votes();
        let mut c = self.next_commit();
        c.create_node(NODE_ROOT_COL, NodeKind::Column, 0, 0)
            .patch_props(
                NODE_ROOT_COL,
                PropList::new()
                    .gap(TokenId::SpaceMd)
                    .padding(TokenId::SpaceMd)
                    .surface(TokenId::SurfaceCard)
                    .radius(TokenId::RadiusLg)
                    .width_fill(),
            )
            .create_node(NODE_HEADER_ROW, NodeKind::Row, NODE_ROOT_COL, 0)
            .patch_props(
                NODE_HEADER_ROW,
                PropList::new().gap(TokenId::SpaceSm).width_fill(),
            )
            .create_node(NODE_LOGO_IMG, NodeKind::Image, NODE_HEADER_ROW, 0)
            .patch_props(
                NODE_LOGO_IMG,
                PropList::new()
                    .str(PropId::Src, "asset://assets/icon.png")
                    .width_dp(32.0)
                    .height_dp(32.0)
                    .radius(TokenId::RadiusSm),
            )
            .create_node(NODE_ICON, NodeKind::Icon, NODE_HEADER_ROW, 1)
            .patch_props(
                NODE_ICON,
                PropList::new()
                    .str(PropId::IconName, "poll")
                    .tone(TokenId::AccentPrimary),
            )
            .create_node(NODE_TITLE, NodeKind::Text, NODE_HEADER_ROW, 2)
            .patch_props(
                NODE_TITLE,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeTitle)
                    .tone(TokenId::TextPrimary)
                    .f32(PropId::Weight, 1.0),
            )
            .set_text(NODE_TITLE, "Team Lunch Vote", 0)
            .create_node(NODE_TOTAL, NodeKind::Text, NODE_HEADER_ROW, 3)
            .patch_props(
                NODE_TOTAL,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextMuted),
            )
            .set_text(NODE_TOTAL, &format!("{total} total votes"), 0)
            .create_node(NODE_ADD_ROW, NodeKind::Row, NODE_ROOT_COL, 1)
            .patch_props(
                NODE_ADD_ROW,
                PropList::new().gap(TokenId::SpaceSm).width_fill(),
            )
            .create_node(NODE_INPUT, NodeKind::Input, NODE_ADD_ROW, 0)
            .patch_props(
                NODE_INPUT,
                PropList::new()
                    .placeholder("Add lunch option...")
                    .i32(PropId::MaxLength, 80)
                    .f32(PropId::Weight, 1.0),
            )
            .bind_handler(NODE_INPUT, EventKind::Change, H_INPUT_CHANGE)
            .create_node(NODE_BTN_ADD, NodeKind::Button, NODE_ADD_ROW, 1)
            .patch_props(
                NODE_BTN_ADD,
                PropList::new().label("Add").variant("primary"),
            )
            .bind_handler(NODE_BTN_ADD, EventKind::Press, H_ADD)
            .create_node(NODE_SORT_ROW, NodeKind::Row, NODE_ROOT_COL, 2)
            .patch_props(
                NODE_SORT_ROW,
                PropList::new().gap(TokenId::SpaceSm).width_fill(),
            )
            .create_node(NODE_SORT_SWITCH, NodeKind::Switch, NODE_SORT_ROW, 0)
            .patch_props(
                NODE_SORT_SWITCH,
                PropList::new()
                    .checked(false)
                    .str(PropId::AccessibilityLabel, "Sort by votes"),
            )
            .bind_handler(NODE_SORT_SWITCH, EventKind::Change, H_SORT_TOGGLE)
            .create_node(NODE_SORT_LABEL, NodeKind::Text, NODE_SORT_ROW, 1)
            .patch_props(
                NODE_SORT_LABEL,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeBody)
                    .tone(TokenId::TextSecondary),
            )
            .set_text(NODE_SORT_LABEL, "Sort by votes", 0)
            .create_node(NODE_SCROLL_LIST, NodeKind::ScrollList, NODE_ROOT_COL, 3)
            .patch_props(
                NODE_SCROLL_LIST,
                PropList::new()
                    .gap(TokenId::SpaceSm)
                    .width_fill()
                    .i32(PropId::ItemCount, self.options.len() as i32)
                    .f32(PropId::EstimatedItemSize, 44.0),
            );

        for (i, opt) in self.options.iter().enumerate() {
            self.add_option_nodes(&mut c, opt, i as u32, total);
        }

        c.create_node(NODE_ACTIONS_ROW, NodeKind::Row, NODE_ROOT_COL, 4)
            .patch_props(
                NODE_ACTIONS_ROW,
                PropList::new().gap(TokenId::SpaceSm).width_fill(),
            )
            .create_node(NODE_BTN_SHARE, NodeKind::Button, NODE_ACTIONS_ROW, 0)
            .patch_props(
                NODE_BTN_SHARE,
                PropList::new().label("Share Results").variant("primary"),
            )
            .bind_handler(NODE_BTN_SHARE, EventKind::Press, H_SHARE)
            .create_node(NODE_BTN_SYNC, NodeKind::Button, NODE_ACTIONS_ROW, 1)
            .patch_props(
                NODE_BTN_SYNC,
                PropList::new().label("Sync").variant("secondary"),
            )
            .bind_handler(NODE_BTN_SYNC, EventKind::Press, H_SYNC)
            .create_node(NODE_BTN_RESET, NodeKind::Button, NODE_ACTIONS_ROW, 2)
            .patch_props(
                NODE_BTN_RESET,
                PropList::new().label("Reset").variant("danger"),
            )
            .bind_handler(NODE_BTN_RESET, EventKind::Press, H_RESET_OPEN)
            .create_node(NODE_STATUS, NodeKind::Text, NODE_ROOT_COL, 5)
            .patch_props(
                NODE_STATUS,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextMuted),
            )
            .set_text(NODE_STATUS, "Ready", 0)
            .create_node(NODE_MODAL, NodeKind::Modal, NODE_ROOT_COL, 6)
            .patch_props(
                NODE_MODAL,
                PropList::new()
                    .open(false)
                    .gap(TokenId::SpaceSm)
                    .padding(TokenId::SpaceMd)
                    .surface(TokenId::SurfaceElevated)
                    .radius(TokenId::RadiusMd),
            )
            .create_node(NODE_MODAL_TEXT, NodeKind::Text, NODE_MODAL, 0)
            .set_text(NODE_MODAL_TEXT, "Reset all votes to zero?", 0)
            .create_node(NODE_MODAL_BTNS, NodeKind::Row, NODE_MODAL, 1)
            .patch_props(NODE_MODAL_BTNS, PropList::new().gap(TokenId::SpaceSm))
            .create_node(NODE_BTN_CANCEL_RESET, NodeKind::Button, NODE_MODAL_BTNS, 0)
            .patch_props(
                NODE_BTN_CANCEL_RESET,
                PropList::new().label("Cancel").variant("secondary"),
            )
            .bind_handler(NODE_BTN_CANCEL_RESET, EventKind::Press, H_RESET_CANCEL)
            .create_node(NODE_BTN_CONFIRM_RESET, NodeKind::Button, NODE_MODAL_BTNS, 1)
            .patch_props(
                NODE_BTN_CONFIRM_RESET,
                PropList::new().label("Confirm Reset").variant("danger"),
            )
            .bind_handler(NODE_BTN_CONFIRM_RESET, EventKind::Press, H_RESET_CONFIRM);
        c.send();

        self.kv_get_req_id = self.caps.kv_get("poll_state");
    }

    fn on_message(&mut self, msg: HostMessage) {
        match msg {
            HostMessage::UiEvent(ev) => {
                self.ack_event_seq = ev.event_seq;
                if ev.handler_id == H_INPUT_CHANGE {
                    if let Some(v) = ev.value {
                        self.input_text = v;
                    }
                    if let Some(rev) = ev.revision {
                        self.input_revision = rev;
                    }
                } else if ev.handler_id == H_ADD {
                    let trimmed = self.input_text.trim().to_owned();
                    if !trimmed.is_empty() {
                        self.next_custom_idx += 1;
                        let id = format!("opt_custom_{}", self.next_custom_idx);
                        let opt = self.make_option(id, trimmed, 0);
                        let idx = self.options.len() as u32;
                        self.options.push(opt.clone());
                        let total = self.total_votes();
                        let rev = self.input_revision;
                        self.input_text.clear();

                        let ordered = self.ordered_row_ids();
                        let mut c = self.next_commit();
                        self.add_option_nodes(&mut c, &opt, idx, total);
                        c.patch_props(
                            NODE_SCROLL_LIST,
                            PropList::new().i32(PropId::ItemCount, self.options.len() as i32),
                        );
                        c.reorder_children(NODE_SCROLL_LIST, &ordered);
                        c.set_text(NODE_INPUT, "", rev);
                        c.set_text(NODE_TOTAL, &format!("{total} total votes"), 0);
                        c.send();

                        self.save_state();
                    }
                } else if ev.handler_id == H_SORT_TOGGLE {
                    self.sort_by_votes = ev.checked.unwrap_or(!self.sort_by_votes);
                    let checked = self.sort_by_votes;
                    let ordered = self.ordered_row_ids();
                    let mut c = self.next_commit();
                    c.patch_props(NODE_SORT_SWITCH, PropList::new().checked(checked));
                    c.reorder_children(NODE_SCROLL_LIST, &ordered);
                    c.send();
                } else if ev.handler_id == H_SHARE {
                    if self.can_post_card {
                        let total = self.total_votes();
                        let mut sorted: Vec<&PollOption> = self.options.iter().collect();
                        sorted.sort_by(|a, b| b.votes.cmp(&a.votes));
                        let mut lines = Vec::with_capacity(sorted.len());
                        for o in sorted {
                            let pct = if total > 0 {
                                ((o.votes as f64 / total as f64) * 100.0 + 0.5) as i32
                            } else {
                                0
                            };
                            lines.push(format!("{}: {} ({}%)", o.label, o.votes, pct));
                        }
                        let body = lines.join("\n");
                        let subtitle = format!("{total} total votes");
                        let _ = self.caps.chat_post_card(
                            "Team Lunch Vote",
                            &subtitle,
                            Some(&body),
                            ev.gesture_token,
                        );
                    }
                } else if ev.handler_id == H_SYNC {
                    self.set_status("Syncing...");
                    self.auth_req_id = self.caps.auth_get_token(POLL_API_ORIGIN);
                } else if ev.handler_id == H_RESET_OPEN {
                    self.set_modal_open(true);
                } else if ev.handler_id == H_RESET_CANCEL {
                    self.set_modal_open(false);
                } else if ev.handler_id == H_RESET_CONFIRM {
                    for opt in &mut self.options {
                        opt.votes = 0;
                    }
                    self.modal_open = false;
                    let total = self.total_votes();
                    let ordered = self.ordered_row_ids();
                    let mut c = self.next_commit();
                    c.patch_props(NODE_MODAL, PropList::new().open(false));
                    c.set_text(NODE_TOTAL, &format!("{total} total votes"), 0);
                    for opt in &self.options {
                        c.set_text(opt.label_id, &Self::format_option_label(opt, total), 0);
                    }
                    c.reorder_children(NODE_SCROLL_LIST, &ordered);
                    c.send();
                    self.save_state();
                } else if ev.handler_id >= H_VOTE_BASE {
                    if let Some(opt) = self.options.iter_mut().find(|o| o.handler_id == ev.handler_id) {
                        opt.votes += 1;
                        self.refresh_all_labels_and_order();
                        self.save_state();
                    }
                }
            }
            HostMessage::CapResult {
                req_id,
                status,
                payload,
            } => {
                if status != CapStatus::Ok as u16 {
                    log_warn(&format!("cap {req_id} failed with status {status}"));
                    if req_id == self.auth_req_id || req_id == self.sync_net_req_id {
                        self.set_status("Sync failed");
                    }
                    return;
                }
                if req_id == self.kv_get_req_id {
                    let Some(saved_str) = parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned)) else {
                        return;
                    };
                    let Some(saved) = parse_json(&saved_str) else {
                        return;
                    };
                    let Some(arr) = saved.get("options").and_then(|v| v.as_array()) else {
                        return;
                    };
                    if arr.is_empty() {
                        return;
                    }
                    let old_rows: Vec<u32> = self.options.iter().map(|o| o.row_id).collect();
                    self.options.clear();
                    for item in arr {
                        let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let label = item.get("label").and_then(|v| v.as_str()).unwrap_or("").to_owned();
                        let votes = item.get("votes").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                        if !id.is_empty() && !label.is_empty() {
                            let opt = self.make_option(id, label, votes);
                            self.options.push(opt);
                        }
                    }
                    let total = self.total_votes();
                    let mut c = self.next_commit();
                    for rid in old_rows {
                        c.destroy_subtree(rid);
                    }
                    for (i, opt) in self.options.iter().enumerate() {
                        self.add_option_nodes(&mut c, opt, i as u32, total);
                    }
                    c.patch_props(
                        NODE_SCROLL_LIST,
                        PropList::new().i32(PropId::ItemCount, self.options.len() as i32),
                    );
                    c.set_text(NODE_TOTAL, &format!("{total} total votes"), 0);
                    c.send();
                } else if req_id == self.auth_req_id {
                    if let Some(jwt) = parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned)) {
                        let bearer = format!("Bearer {jwt}");
                        let body = self.serialize_state_json();
                        let url = format!("{POLL_API_ORIGIN}/v1/polls");
                        self.sync_net_req_id = self.caps.net_fetch(
                            &url,
                            "POST",
                            &[
                                ("Authorization", &bearer),
                                ("content-type", "application/json"),
                            ],
                            Some(&body),
                        );
                    }
                } else if req_id == self.sync_net_req_id {
                    self.set_status("Synced!");
                }
            }
            _ => {}
        }
    }
}

export_capp!(TeamPollApp);
