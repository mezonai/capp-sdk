use mezon_capp_sdk::{
    export_capp, json_escape, log_warn, parse_json, CapClient, CapStatus, Capp, CommitBuilder,
    EventKind, HostMessage, MountConfig, NodeKind, PropId, PropList, TokenId,
};

const NODE_ROOT_COL: u32 = 1;
const NODE_HEADER_ROW: u32 = 2;
const NODE_COUNTER: u32 = 3;
const NODE_VIEWPORT: u32 = 4;
const NODE_INPUT: u32 = 5;
const NODE_BTN_ROW: u32 = 6;
const NODE_BTN_BLOCKERS: u32 = 7;
const NODE_BTN_REVIEWS: u32 = 8;
const NODE_BTN_SHARE: u32 = 9;

const H_INPUT_CHANGE: u32 = 1;
const H_INC_BLOCKERS: u32 = 2;
const H_INC_REVIEWS: u32 = 3;
const H_SHARE: u32 = 4;

#[derive(Default)]
struct StandupBot {
    commit_seq: u32,
    ack_event_seq: u32,
    caps: CapClient,
    count: i32,
    note: String,
    display_name: String,
    can_post_card: bool,
    kv_get_req_id: u32,
}

impl StandupBot {
    fn next_commit(&mut self) -> CommitBuilder {
        self.commit_seq += 1;
        CommitBuilder::new(self.commit_seq, self.ack_event_seq)
    }

    fn update_count_ui(&mut self) {
        let txt = format!("Count: {}", self.count);
        let mut c = self.next_commit();
        c.set_text(NODE_COUNTER, &txt, 0)
            .patch_props(NODE_BTN_SHARE, PropList::new().disabled(self.count == 0));
        c.send();
    }

    fn increment(&mut self) {
        self.count += 1;
        self.update_count_ui();
        let val = self.count.to_string();
        let _ = self.caps.kv_set("count", &val);
    }
}

impl Capp for StandupBot {
    fn mount(&mut self, cfg: &MountConfig) {
        self.display_name = if cfg.display_name.is_empty() {
            "User".to_owned()
        } else {
            cfg.display_name.clone()
        };
        self.can_post_card = cfg.supports("chat_card_post");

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
                PropList::new().i32(PropId::Justify, 3).width_fill(),
            )
            .create_node(NODE_COUNTER, NodeKind::Text, NODE_HEADER_ROW, 0)
            .patch_props(
                NODE_COUNTER,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeTitle)
                    .tone(TokenId::TextPrimary),
            )
            .set_text(NODE_COUNTER, "Count: 0", 0)
            .create_node(NODE_VIEWPORT, NodeKind::Text, NODE_HEADER_ROW, 1)
            .patch_props(
                NODE_VIEWPORT,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextMuted),
            )
            .set_text(NODE_VIEWPORT, "Regular", 0)
            .create_node(NODE_INPUT, NodeKind::Input, NODE_ROOT_COL, 1)
            .patch_props(
                NODE_INPUT,
                PropList::new()
                    .placeholder("Add standup note...")
                    .i32(PropId::MaxLength, 200),
            )
            .bind_handler(NODE_INPUT, EventKind::Change, H_INPUT_CHANGE)
            .create_node(NODE_BTN_ROW, NodeKind::Row, NODE_ROOT_COL, 2)
            .patch_props(NODE_BTN_ROW, PropList::new().gap(TokenId::SpaceSm).width_fill())
            .create_node(NODE_BTN_BLOCKERS, NodeKind::Button, NODE_BTN_ROW, 0)
            .patch_props(
                NODE_BTN_BLOCKERS,
                PropList::new().label("+1 Cleared Blockers").variant("secondary"),
            )
            .bind_handler(NODE_BTN_BLOCKERS, EventKind::Press, H_INC_BLOCKERS)
            .create_node(NODE_BTN_REVIEWS, NodeKind::Button, NODE_BTN_ROW, 1)
            .patch_props(
                NODE_BTN_REVIEWS,
                PropList::new().label("+1 PRs Reviewed").variant("secondary"),
            )
            .bind_handler(NODE_BTN_REVIEWS, EventKind::Press, H_INC_REVIEWS)
            .create_node(NODE_BTN_SHARE, NodeKind::Button, NODE_ROOT_COL, 3)
            .patch_props(
                NODE_BTN_SHARE,
                PropList::new()
                    .label("Share to Chat")
                    .variant("primary")
                    .disabled(true),
            )
            .bind_handler(NODE_BTN_SHARE, EventKind::Press, H_SHARE);
        c.send();

        self.kv_get_req_id = self.caps.kv_get("count");
    }

    fn on_message(&mut self, msg: HostMessage) {
        match msg {
            HostMessage::UiEvent(ev) => {
                self.ack_event_seq = ev.event_seq;
                match ev.handler_id {
                    H_INPUT_CHANGE => {
                        if let Some(v) = ev.value {
                            self.note = v;
                        }
                    }
                    H_INC_BLOCKERS | H_INC_REVIEWS => {
                        self.increment();
                    }
                    H_SHARE => {
                        if self.can_post_card && self.count > 0 {
                            let subtitle =
                                format!("{}: {} items completed", self.display_name, self.count);
                            let trimmed = self.note.trim();
                            let card = if trimmed.is_empty() {
                                format!(
                                    r#"{{"title":"Standup Progress","subtitle":{}}}"#,
                                    json_escape(&subtitle)
                                )
                            } else {
                                format!(
                                    r#"{{"title":"Standup Progress","subtitle":{},"body":{}}}"#,
                                    json_escape(&subtitle),
                                    json_escape(trimmed)
                                )
                            };
                            let _ = self.caps.chat_post_card_json(&card, ev.gesture_token);
                        }
                    }
                    _ => {}
                }
            }
            HostMessage::HostUpdate(u) => {
                let label = if u.is_compact() { "Compact" } else { "Regular" };
                let mut c = self.next_commit();
                c.set_text(NODE_VIEWPORT, label, 0);
                c.send();
            }
            HostMessage::CapResult {
                req_id,
                status,
                payload,
            } => {
                if req_id == self.kv_get_req_id && status == CapStatus::Ok as u16 {
                    if let Some(s) = parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned)) {
                        if let Ok(parsed) = s.parse::<i32>() {
                            self.count = parsed;
                            self.update_count_ui();
                        }
                    }
                } else if status != CapStatus::Ok as u16 {
                    log_warn(&format!("cap {req_id} failed with status {status}"));
                }
            }
            _ => {}
        }
    }
}

export_capp!(StandupBot);
