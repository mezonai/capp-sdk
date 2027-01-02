use mezon_capp_sdk::{
    export_capp, parse_json, CapClient, CapStatus, Capp, CommitBuilder, EventKind, HostMessage,
    MountConfig, NodeKind, PropId, PropList, TokenId,
};

// Node IDs
const NODE_ROOT: u32 = 1;
const NODE_TITLE: u32 = 2;
const NODE_PERMS_TITLE: u32 = 3;
const NODE_PERM_ROW: u32 = 4;
const NODE_CAM_STATUS: u32 = 5;
const NODE_AUDIO_STATUS: u32 = 6;
const NODE_WALLET_STATUS: u32 = 7;
const NODE_PERM_BTNS: u32 = 8;
const NODE_BTN_REQ_CAM: u32 = 9;
const NODE_BTN_REQ_AUDIO: u32 = 10;
const NODE_BTN_REQ_WALLET: u32 = 11;
const NODE_BTN_REVOKE_ALL: u32 = 12;
const NODE_DIVIDER: u32 = 13;
const NODE_PAY_TITLE: u32 = 14;
const NODE_INP_RECIPIENT: u32 = 15;
const NODE_INP_AMOUNT: u32 = 16;
const NODE_INP_MEMO: u32 = 17;
const NODE_PAY_BTNS: u32 = 18;
const NODE_BTN_SEND: u32 = 19;
const NODE_BTN_SHARE: u32 = 20;
const NODE_STATUS: u32 = 21;
const NODE_LAST_TX: u32 = 22;

// Handler IDs
const H_REQ_CAM: u32 = 1;
const H_REQ_AUDIO: u32 = 2;
const H_REQ_WALLET: u32 = 3;
const H_REVOKE_ALL: u32 = 4;
const H_RECIPIENT_CHG: u32 = 5;
const H_AMOUNT_CHG: u32 = 6;
const H_MEMO_CHG: u32 = 7;
const H_SEND_TOKEN: u32 = 8;
const H_SHARE: u32 = 9;

const KV_LAST_TX: &str = "last_tx_summary";
const KV_TX_COUNTER: &str = "tip_tx_counter";

#[derive(Default)]
struct TokenTipApp {
    commit_seq: u32,
    ack_event_seq: u32,
    caps: CapClient,
    can_post_card: bool,
    tx_counter: u32,

    cam_status: String,
    audio_status: String,
    wallet_status: String,

    recipient: String,
    amount: String,
    memo: String,
    last_tx: String,

    query_req: u32,
    req_cam: u32,
    req_audio: u32,
    req_wallet: u32,
    revoke_reqs: Vec<u32>,
    send_req: u32,
    share_req: u32,
    kv_get_req: u32,
    kv_counter_req: u32,
    send_in_flight: bool,
    cam_in_flight: bool,
    audio_in_flight: bool,
    wallet_in_flight: bool,
}

impl TokenTipApp {
    fn next_commit(&mut self) -> CommitBuilder {
        self.commit_seq += 1;
        CommitBuilder::new(self.commit_seq, self.ack_event_seq)
    }

    fn set_status(&mut self, msg: &str, tone: TokenId) {
        let mut c = self.next_commit();
        c.patch_props(NODE_STATUS, PropList::new().tone(tone))
            .set_text(NODE_STATUS, msg, 0);
        c.send();
    }

    fn render_perms(&mut self) {
        let cam = format!("Camera: {}", self.cam_status);
        let audio = format!("Audio: {}", self.audio_status);
        let wallet = format!("Wallet: {}", self.wallet_status);
        let mut c = self.next_commit();
        c.set_text(NODE_CAM_STATUS, &cam, 0)
            .set_text(NODE_AUDIO_STATUS, &audio, 0)
            .set_text(NODE_WALLET_STATUS, &wallet, 0);
        c.send();
    }

    fn refresh_permissions(&mut self) {
        self.query_req = self
            .caps
            .permissions_query(&["camera", "audio", "wallet.send_token"]);
    }

    fn error_from_payload(payload: &str, status: u16) -> String {
        parse_json(payload)
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_owned))
            .unwrap_or_else(|| format!("cap error {status}"))
    }
}

impl Capp for TokenTipApp {
    fn mount(&mut self, cfg: &MountConfig) {
        self.can_post_card = cfg.supports("chat_card_post");
        self.cam_status = "unknown".to_owned();
        self.audio_status = "unknown".to_owned();
        self.wallet_status = "unknown".to_owned();
        self.recipient = "user_bob".to_owned();
        self.amount = "50000".to_owned();
        self.memo = "Coffee tip".to_owned();

        let mut c = self.next_commit();
        c.create_node(NODE_ROOT, NodeKind::Column, 0, 0)
            .patch_props(
                NODE_ROOT,
                PropList::new()
                    .gap(TokenId::SpaceMd)
                    .padding(TokenId::SpaceMd)
                    .surface(TokenId::SurfaceCard)
                    .radius(TokenId::RadiusLg)
                    .width_fill(),
            )
            .create_node(NODE_TITLE, NodeKind::Text, NODE_ROOT, 0)
            .patch_props(
                NODE_TITLE,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeTitle)
                    .tone(TokenId::TextPrimary),
            )
            .set_text(NODE_TITLE, "Token Tip & Host Permissions", 0)
            .create_node(NODE_PERMS_TITLE, NodeKind::Text, NODE_ROOT, 1)
            .patch_props(
                NODE_PERMS_TITLE,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeSubtitle)
                    .tone(TokenId::TextSecondary),
            )
            .set_text(NODE_PERMS_TITLE, "Runtime Permissions", 0)
            .create_node(NODE_PERM_ROW, NodeKind::Row, NODE_ROOT, 2)
            .patch_props(
                NODE_PERM_ROW,
                PropList::new().gap(TokenId::SpaceMd).width_fill(),
            )
            .create_node(NODE_CAM_STATUS, NodeKind::Text, NODE_PERM_ROW, 0)
            .patch_props(
                NODE_CAM_STATUS,
                PropList::new().token(PropId::Variant, TokenId::TypeMono),
            )
            .set_text(NODE_CAM_STATUS, "Camera: …", 0)
            .create_node(NODE_AUDIO_STATUS, NodeKind::Text, NODE_PERM_ROW, 1)
            .patch_props(
                NODE_AUDIO_STATUS,
                PropList::new().token(PropId::Variant, TokenId::TypeMono),
            )
            .set_text(NODE_AUDIO_STATUS, "Audio: …", 0)
            .create_node(NODE_WALLET_STATUS, NodeKind::Text, NODE_PERM_ROW, 2)
            .patch_props(
                NODE_WALLET_STATUS,
                PropList::new().token(PropId::Variant, TokenId::TypeMono),
            )
            .set_text(NODE_WALLET_STATUS, "Wallet: …", 0)
            .create_node(NODE_PERM_BTNS, NodeKind::Row, NODE_ROOT, 3)
            .patch_props(
                NODE_PERM_BTNS,
                PropList::new().gap(TokenId::SpaceSm).width_fill(),
            )
            .create_node(NODE_BTN_REQ_CAM, NodeKind::Button, NODE_PERM_BTNS, 0)
            .patch_props(
                NODE_BTN_REQ_CAM,
                PropList::new().label("Request Camera").variant("secondary"),
            )
            .bind_handler(NODE_BTN_REQ_CAM, EventKind::Press, H_REQ_CAM)
            .create_node(NODE_BTN_REQ_AUDIO, NodeKind::Button, NODE_PERM_BTNS, 1)
            .patch_props(
                NODE_BTN_REQ_AUDIO,
                PropList::new().label("Request Audio").variant("secondary"),
            )
            .bind_handler(NODE_BTN_REQ_AUDIO, EventKind::Press, H_REQ_AUDIO)
            .create_node(NODE_BTN_REQ_WALLET, NodeKind::Button, NODE_PERM_BTNS, 2)
            .patch_props(
                NODE_BTN_REQ_WALLET,
                PropList::new().label("Request Wallet").variant("secondary"),
            )
            .bind_handler(NODE_BTN_REQ_WALLET, EventKind::Press, H_REQ_WALLET)
            .create_node(NODE_BTN_REVOKE_ALL, NodeKind::Button, NODE_PERM_BTNS, 3)
            .patch_props(
                NODE_BTN_REVOKE_ALL,
                PropList::new().label("Revoke All").variant("secondary"),
            )
            .bind_handler(NODE_BTN_REVOKE_ALL, EventKind::Press, H_REVOKE_ALL)
            .create_node(NODE_DIVIDER, NodeKind::Divider, NODE_ROOT, 4)
            .create_node(NODE_PAY_TITLE, NodeKind::Text, NODE_ROOT, 5)
            .patch_props(
                NODE_PAY_TITLE,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeSubtitle)
                    .tone(TokenId::TextSecondary),
            )
            .set_text(NODE_PAY_TITLE, "Send MEZON Token", 0)
            .create_node(NODE_INP_RECIPIENT, NodeKind::Input, NODE_ROOT, 6)
            .patch_props(
                NODE_INP_RECIPIENT,
                PropList::new()
                    .placeholder("Recipient ID (e.g. user_bob)")
                    .str(PropId::AccessibilityLabel, "Recipient ID")
                    .i32(PropId::MaxLength, 128),
            )
            .set_text(NODE_INP_RECIPIENT, "user_bob", 0)
            .bind_handler(NODE_INP_RECIPIENT, EventKind::Change, H_RECIPIENT_CHG)
            .create_node(NODE_INP_AMOUNT, NodeKind::Input, NODE_ROOT, 7)
            .patch_props(
                NODE_INP_AMOUNT,
                PropList::new()
                    .placeholder("Amount (integer, e.g. 50000)")
                    .str(PropId::AccessibilityLabel, "Token amount")
                    .i32(PropId::MaxLength, 18),
            )
            .set_text(NODE_INP_AMOUNT, "50000", 0)
            .bind_handler(NODE_INP_AMOUNT, EventKind::Change, H_AMOUNT_CHG)
            .create_node(NODE_INP_MEMO, NodeKind::Input, NODE_ROOT, 8)
            .patch_props(
                NODE_INP_MEMO,
                PropList::new()
                    .placeholder("Memo (optional)")
                    .str(PropId::AccessibilityLabel, "Transfer memo")
                    .i32(PropId::MaxLength, 256),
            )
            .set_text(NODE_INP_MEMO, "Coffee tip", 0)
            .bind_handler(NODE_INP_MEMO, EventKind::Change, H_MEMO_CHG)
            .create_node(NODE_PAY_BTNS, NodeKind::Row, NODE_ROOT, 9)
            .patch_props(
                NODE_PAY_BTNS,
                PropList::new().gap(TokenId::SpaceSm).width_fill(),
            )
            .create_node(NODE_BTN_SEND, NodeKind::Button, NODE_PAY_BTNS, 0)
            .patch_props(
                NODE_BTN_SEND,
                PropList::new().label("Send Token").variant("primary"),
            )
            .bind_handler(NODE_BTN_SEND, EventKind::Press, H_SEND_TOKEN)
            .create_node(NODE_BTN_SHARE, NodeKind::Button, NODE_PAY_BTNS, 1)
            .patch_props(
                NODE_BTN_SHARE,
                PropList::new()
                    .label("Share Receipt to Chat")
                    .variant("secondary")
                    .disabled(true),
            )
            .bind_handler(NODE_BTN_SHARE, EventKind::Press, H_SHARE)
            .create_node(NODE_STATUS, NodeKind::Text, NODE_ROOT, 10)
            .patch_props(
                NODE_STATUS,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeBody)
                    .tone(TokenId::TextSecondary),
            )
            .set_text(NODE_STATUS, "Ready — request permissions or send a tip.", 0)
            .create_node(NODE_LAST_TX, NodeKind::Text, NODE_ROOT, 11)
            .patch_props(
                NODE_LAST_TX,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextMuted),
            )
            .set_text(NODE_LAST_TX, "", 0);
        c.send();

        self.refresh_permissions();
        self.kv_get_req = self.caps.kv_get(KV_LAST_TX);
        self.kv_counter_req = self.caps.kv_get(KV_TX_COUNTER);
    }

    fn on_message(&mut self, msg: HostMessage) {
        match msg {
            HostMessage::UiEvent(ev) => {
                self.ack_event_seq = ev.event_seq;
                match ev.handler_id {
                    H_REQ_CAM => {
                        if self.cam_in_flight {
                            return;
                        }
                        self.cam_in_flight = true;
                        self.req_cam = self.caps.permissions_request(
                            "camera",
                            "Take photos inside the app",
                            ev.gesture_token,
                        );
                    }
                    H_REQ_AUDIO => {
                        if self.audio_in_flight {
                            return;
                        }
                        self.audio_in_flight = true;
                        self.req_audio = self.caps.permissions_request(
                            "audio",
                            "Record or stream microphone audio",
                            ev.gesture_token,
                        );
                    }
                    H_REQ_WALLET => {
                        if self.wallet_in_flight {
                            return;
                        }
                        self.wallet_in_flight = true;
                        self.req_wallet = self.caps.permissions_request(
                            "wallet.send_token",
                            "Initiate token transfer prompts",
                            ev.gesture_token,
                        );
                    }
                    H_REVOKE_ALL => {
                        self.revoke_reqs.clear();
                        self.revoke_reqs.push(self.caps.permissions_revoke("camera"));
                        self.revoke_reqs.push(self.caps.permissions_revoke("audio"));
                        self.revoke_reqs
                            .push(self.caps.permissions_revoke("wallet.send_token"));
                        self.set_status("Revoked all permission grants.", TokenId::StatusInfo);
                    }
                    H_RECIPIENT_CHG => {
                        if let Some(v) = ev.value {
                            self.recipient = v;
                        }
                    }
                    H_AMOUNT_CHG => {
                        if let Some(v) = ev.value {
                            self.amount = v;
                        }
                    }
                    H_MEMO_CHG => {
                        if let Some(v) = ev.value {
                            self.memo = v;
                        }
                    }
                    H_SEND_TOKEN => {
                        if self.send_in_flight {
                            return;
                        }
                        let recipient = self.recipient.trim().to_owned();
                        let amount = self.amount.trim().to_owned();
                        let memo_owned = self.memo.trim().to_owned();
                        if recipient.is_empty() {
                            self.set_status("Recipient ID is required.", TokenId::StatusWarning);
                            return;
                        }
                        let valid_amount = !amount.is_empty()
                            && amount.len() <= 18
                            && !amount.starts_with('0')
                            && amount.bytes().all(|b| b.is_ascii_digit());
                        if !valid_amount {
                            self.set_status(
                                "Amount must be a positive integer (1..18 digits).",
                                TokenId::StatusWarning,
                            );
                            return;
                        }
                        self.tx_counter += 1;
                        let counter_str = self.tx_counter.to_string();
                        let _ = self.caps.kv_set(KV_TX_COUNTER, &counter_str);
                        let idem = format!("tip_{}_{}", self.tx_counter, amount);
                        let memo_opt = if memo_owned.is_empty() {
                            None
                        } else {
                            Some(memo_owned.as_str())
                        };
                        self.send_in_flight = true;
                        let mut c = self.next_commit();
                        c.patch_props(NODE_BTN_SEND, PropList::new().disabled(true));
                        c.send();
                        self.set_status("Waiting for host wallet confirmation…", TokenId::StatusInfo);
                        self.send_req = self.caps.wallet_send_token(
                            &recipient,
                            &amount,
                            "MEZON",
                            "tip",
                            memo_opt,
                            &idem,
                            ev.gesture_token,
                        );
                    }
                    H_SHARE => {
                        if self.can_post_card && !self.last_tx.is_empty() {
                            self.share_req = self.caps.chat_post_card(
                                "Token Transfer Receipt",
                                &self.last_tx,
                                Some("Confirmed via Mezon Wallet"),
                                ev.gesture_token,
                            );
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
                if req_id == self.query_req && status == CapStatus::Ok as u16 {
                    if let Some(grants) = parse_json(&payload).and_then(|v| v.get("grants").cloned()) {
                        if let Some(s) = grants.get("camera").and_then(|v| v.as_str()) {
                            self.cam_status = s.to_owned();
                        }
                        if let Some(s) = grants.get("audio").and_then(|v| v.as_str()) {
                            self.audio_status = s.to_owned();
                        }
                        if let Some(s) = grants.get("wallet.send_token").and_then(|v| v.as_str()) {
                            self.wallet_status = s.to_owned();
                        }
                        self.render_perms();
                    }
                    return;
                }
                if req_id == self.req_cam || req_id == self.req_audio || req_id == self.req_wallet {
                    if req_id == self.req_cam {
                        self.cam_in_flight = false;
                    } else if req_id == self.req_audio {
                        self.audio_in_flight = false;
                    } else if req_id == self.req_wallet {
                        self.wallet_in_flight = false;
                    }
                    if status == CapStatus::Ok as u16 {
                        if let Some(val) = parse_json(&payload) {
                            let st = val.get("status").and_then(|v| v.as_str()).unwrap_or("unknown");
                            let mode = val.get("mode").and_then(|v| v.as_str()).unwrap_or("");
                            let scope = val.get("scope").and_then(|v| v.as_str()).unwrap_or("");
                            if scope == "camera" {
                                self.cam_status = st.to_owned();
                            } else if scope == "audio" {
                                self.audio_status = st.to_owned();
                            } else if scope == "wallet.send_token" {
                                self.wallet_status = st.to_owned();
                            }
                            self.render_perms();
                            let tone = if st == "granted" {
                                TokenId::StatusSuccess
                            } else {
                                TokenId::StatusWarning
                            };
                            self.set_status(&format!("{scope}: {st} ({mode})"), tone);
                        }
                    } else {
                        let msg = Self::error_from_payload(&payload, status);
                        self.set_status(&format!("Permission failed: {msg}"), TokenId::TextDanger);
                    }
                    return;
                }
                if self.revoke_reqs.contains(&req_id) {
                    self.revoke_reqs.retain(|&id| id != req_id);
                    if status == CapStatus::Ok as u16 {
                        if let Some(val) = parse_json(&payload) {
                            let scope = val.get("scope").and_then(|v| v.as_str()).unwrap_or("");
                            if scope == "camera" {
                                self.cam_status = "prompt".to_owned();
                            } else if scope == "audio" {
                                self.audio_status = "prompt".to_owned();
                            } else if scope == "wallet.send_token" {
                                self.wallet_status = "prompt".to_owned();
                            }
                            self.render_perms();
                        }
                    }
                    return;
                }
                if req_id == self.send_req {
                    self.send_in_flight = false;
                    let mut btn_c = self.next_commit();
                    btn_c.patch_props(NODE_BTN_SEND, PropList::new().disabled(false));
                    btn_c.send();
                    if status == CapStatus::Ok as u16 {
                        if let Some(val) = parse_json(&payload) {
                            let tx_id = val.get("transactionId").and_then(|v| v.as_str()).unwrap_or("tx");
                            let amt = val.get("amount").and_then(|v| v.as_str()).unwrap_or("");
                            let tok = val.get("token").and_then(|v| v.as_str()).unwrap_or("MEZON");
                            let rcpt = val.get("recipientId").and_then(|v| v.as_str()).unwrap_or("");
                            let summary = format!("Sent {amt} {tok} to {rcpt} ({tx_id})");
                            self.last_tx = summary.clone();
                            let _ = self.caps.kv_set(KV_LAST_TX, &summary);
                            let mut c = self.next_commit();
                            c.set_text(NODE_LAST_TX, &summary, 0)
                                .patch_props(
                                    NODE_BTN_SHARE,
                                    PropList::new().disabled(!self.can_post_card),
                                );
                            c.send();
                            self.set_status(&format!("Confirmed: {summary}"), TokenId::StatusSuccess);
                            self.refresh_permissions();
                        }
                    } else {
                        let msg = Self::error_from_payload(&payload, status);
                        self.set_status(&format!("Transfer failed: {msg}"), TokenId::TextDanger);
                    }
                    return;
                }
                if req_id == self.share_req && self.share_req != 0 {
                    self.share_req = 0;
                    if status != CapStatus::Ok as u16 {
                        let msg = Self::error_from_payload(&payload, status);
                        self.set_status(&format!("Share failed: {msg}"), TokenId::TextDanger);
                    } else {
                        self.set_status("Receipt shared to chat.", TokenId::StatusSuccess);
                    }
                    return;
                }
                if req_id == self.kv_counter_req && status == CapStatus::Ok as u16 {
                    if let Some(s) = parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned)) {
                        if let Ok(parsed) = s.parse::<u32>() {
                            self.tx_counter = self.tx_counter.max(parsed);
                        }
                    }
                    return;
                }
                if req_id == self.kv_get_req && status == CapStatus::Ok as u16 {
                    if let Some(s) = parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned)) {
                        if !s.is_empty() {
                            self.last_tx = s;
                            let mut c = self.next_commit();
                            c.set_text(NODE_LAST_TX, &self.last_tx, 0)
                                .patch_props(
                                    NODE_BTN_SHARE,
                                    PropList::new().disabled(!self.can_post_card),
                                );
                            c.send();
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

export_capp!(TokenTipApp);
