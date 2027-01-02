//! Typed capability RPC client emitting `MZMS` `CAP_CALL` / `CAP_CANCEL` packets.

use crate::abi::send_cap_call;
use crate::json::json_escape;
use crate::wire::{encode_cap_call, encode_cap_cancel, CapId};

pub struct CapClient {
    next_req_id: u32,
}

impl CapClient {
    pub const fn new() -> Self {
        Self { next_req_id: 1 }
    }

    pub fn next_id(&mut self) -> u32 {
        let id = self.next_req_id;
        self.next_req_id = self.next_req_id.wrapping_add(1).max(1);
        id
    }

    pub fn call(&mut self, cap_id: CapId, method_id: u16, gesture_token: u64, payload_json: &str) -> u32 {
        let req_id = self.next_id();
        let pkt = encode_cap_call(req_id, cap_id, method_id, gesture_token, payload_json);
        let _ = send_cap_call(&pkt);
        req_id
    }

    pub fn cancel(&self, req_id: u32) {
        let pkt = encode_cap_cancel(req_id);
        let _ = send_cap_call(&pkt);
    }

    pub fn kv_get(&mut self, key: &str) -> u32 {
        let body = format!(r#"{{"key":{}}}"#, json_escape(key));
        self.call(CapId::Kv, 1, 0, &body)
    }

    pub fn kv_set(&mut self, key: &str, value: &str) -> u32 {
        let body = format!(r#"{{"key":{},"value":{}}}"#, json_escape(key), json_escape(value));
        self.call(CapId::Kv, 2, 0, &body)
    }

    pub fn kv_delete(&mut self, key: &str) -> u32 {
        let body = format!(r#"{{"key":{}}}"#, json_escape(key));
        self.call(CapId::Kv, 3, 0, &body)
    }

    pub fn auth_get_token(&mut self, audience: &str) -> u32 {
        let body = format!(r#"{{"audience":{}}}"#, json_escape(audience));
        self.call(CapId::Auth, 1, 0, &body)
    }

    pub fn auth_get_host_session(&mut self, force_refresh: bool) -> u32 {
        let body = if force_refresh {
            r#"{"forceRefresh":true}"#
        } else {
            r#"{"forceRefresh":false}"#
        };
        self.call(CapId::Auth, 2, 0, body)
    }

    pub fn net_fetch(
        &mut self,
        url: &str,
        method: &str,
        headers: &[(&str, &str)],
        body_json: Option<&str>,
    ) -> u32 {
        let mut hdrs = String::from("{");
        for (i, (k, v)) in headers.iter().enumerate() {
            if i > 0 {
                hdrs.push(',');
            }
            hdrs.push_str(&json_escape(k));
            hdrs.push(':');
            hdrs.push_str(&json_escape(v));
        }
        hdrs.push('}');
        let payload = match body_json {
            Some(b) => format!(
                r#"{{"url":{},"init":{{"method":{},"headers":{},"body":{}}}}}"#,
                json_escape(url),
                json_escape(method),
                hdrs,
                json_escape(b),
            ),
            None => format!(
                r#"{{"url":{},"init":{{"method":{},"headers":{}}}}}"#,
                json_escape(url),
                json_escape(method),
                hdrs,
            ),
        };
        self.call(CapId::Net, 1, 0, &payload)
    }

    pub fn chat_post_card_json(&mut self, card_json: &str, gesture_token: u64) -> u32 {
        let body = format!(r#"{{"card":{card_json}}}"#);
        self.call(CapId::Chat, 2, gesture_token, &body)
    }

    pub fn chat_post_card(
        &mut self,
        title: &str,
        subtitle: &str,
        body: Option<&str>,
        gesture_token: u64,
    ) -> u32 {
        let card = match body {
            Some(b) if !b.is_empty() => format!(
                r#"{{"title":{},"subtitle":{},"body":{}}}"#,
                json_escape(title),
                json_escape(subtitle),
                json_escape(b),
            ),
            _ => format!(
                r#"{{"title":{},"subtitle":{}}}"#,
                json_escape(title),
                json_escape(subtitle),
            ),
        };
        self.chat_post_card_json(&card, gesture_token)
    }

    pub fn chat_reply_interaction(&mut self, payload_json: &str, gesture_token: u64) -> u32 {
        let body = format!(r#"{{"payload":{payload_json}}}"#);
        self.call(CapId::Chat, 3, gesture_token, &body)
    }

    pub fn chat_open_deep_link(&mut self, target: &str) -> u32 {
        let body = format!(r#"{{"target":{}}}"#, json_escape(target));
        self.call(CapId::Chat, 4, 0, &body)
    }

    pub fn media_pick_media(&mut self, options_json: &str, gesture_token: u64) -> u32 {
        self.call(CapId::Media, 2, gesture_token, options_json)
    }

    pub fn media_capture_camera(
        &mut self,
        max_width: u32,
        max_height: u32,
        mirror: bool,
        include_full_frame: bool,
        gesture_token: u64,
    ) -> u32 {
        let body = format!(
            r#"{{"source":"camera","facing":"user","mirror":{},"mimeType":"image/jpeg","quality":0.88,"maxWidth":{},"maxHeight":{},"includeFullFrame":{}}}"#,
            if mirror { "true" } else { "false" },
            max_width,
            max_height,
            if include_full_frame { "true" } else { "false" },
        );
        self.media_pick_media(&body, gesture_token)
    }

    pub fn media_subscribe_remote_video(&mut self) -> u32 {
        self.call(CapId::Media, 4, 0, "{}")
    }

    pub fn media_join_voice_room(
        &mut self,
        room_key: &str,
        audio: bool,
        video: bool,
        gesture_token: u64,
    ) -> u32 {
        let body = format!(
            r#"{{"roomKey":{},"audio":{},"video":{}}}"#,
            json_escape(room_key),
            if audio { "true" } else { "false" },
            if video { "true" } else { "false" },
        );
        self.call(CapId::Media, 5, gesture_token, &body)
    }

    pub fn media_leave_voice_room(&mut self) -> u32 {
        self.call(CapId::Media, 6, 0, "{}")
    }

    pub fn media_set_mic(&mut self, enabled: bool, gesture_token: u64) -> u32 {
        let body = if enabled { r#"{"enabled":true}"# } else { r#"{"enabled":false}"# };
        self.call(CapId::Media, 7, if enabled { gesture_token } else { 0 }, body)
    }

    pub fn media_set_camera(&mut self, enabled: bool, gesture_token: u64) -> u32 {
        let body = if enabled { r#"{"enabled":true}"# } else { r#"{"enabled":false}"# };
        self.call(CapId::Media, 8, if enabled { gesture_token } else { 0 }, body)
    }

    pub fn media_set_screen(&mut self, enabled: bool, gesture_token: u64) -> u32 {
        let body = if enabled { r#"{"enabled":true}"# } else { r#"{"enabled":false}"# };
        self.call(CapId::Media, 9, if enabled { gesture_token } else { 0 }, body)
    }

    pub fn media_subscribe_voice_session(&mut self) -> u32 {
        self.call(CapId::Media, 10, 0, "{}")
    }

    pub fn payments_request_purchase(
        &mut self,
        product_id: &str,
        amount_minor: i64,
        currency: &str,
        kind: &str,
        idempotency_key: &str,
        gesture_token: u64,
    ) -> u32 {
        let body = format!(
            r#"{{"productId":{},"amountMinor":{},"currency":{},"kind":{},"idempotencyKey":{}}}"#,
            json_escape(product_id),
            amount_minor,
            json_escape(currency),
            json_escape(kind),
            json_escape(idempotency_key),
        );
        self.call(CapId::Payments, 2, gesture_token, &body)
    }

    pub fn permissions_query(&mut self, scopes: &[&str]) -> u32 {
        let mut arr = String::from("[");
        for (i, s) in scopes.iter().enumerate() {
            if i > 0 {
                arr.push(',');
            }
            arr.push_str(&json_escape(s));
        }
        arr.push(']');
        let body = format!(r#"{{"scopes":{arr}}}"#);
        self.call(CapId::Permissions, 1, 0, &body)
    }

    pub fn permissions_request(&mut self, scope: &str, reason: &str, gesture_token: u64) -> u32 {
        let body = if reason.is_empty() {
            format!(r#"{{"scope":{}}}"#, json_escape(scope))
        } else {
            format!(
                r#"{{"scope":{},"reason":{}}}"#,
                json_escape(scope),
                json_escape(reason),
            )
        };
        self.call(CapId::Permissions, 2, gesture_token, &body)
    }

    pub fn permissions_revoke(&mut self, scope: &str) -> u32 {
        let body = format!(r#"{{"scope":{}}}"#, json_escape(scope));
        self.call(CapId::Permissions, 3, 0, &body)
    }

    pub fn wallet_enabled(&mut self) -> u32 {
        self.call(CapId::Wallet, 1, 0, "{}")
    }

    pub fn wallet_send_token(
        &mut self,
        recipient_id: &str,
        amount: &str,
        token: &str,
        purpose: &str,
        memo: Option<&str>,
        idempotency_key: &str,
        gesture_token: u64,
    ) -> u32 {
        let body = match memo {
            Some(m) if !m.is_empty() => format!(
                r#"{{"recipientId":{},"amount":{},"token":{},"purpose":{},"memo":{},"idempotencyKey":{}}}"#,
                json_escape(recipient_id),
                json_escape(amount),
                json_escape(token),
                json_escape(purpose),
                json_escape(m),
                json_escape(idempotency_key),
            ),
            _ => format!(
                r#"{{"recipientId":{},"amount":{},"token":{},"purpose":{},"idempotencyKey":{}}}"#,
                json_escape(recipient_id),
                json_escape(amount),
                json_escape(token),
                json_escape(purpose),
                json_escape(idempotency_key),
            ),
        };
        self.call(CapId::Wallet, 2, gesture_token, &body)
    }
}

impl Default for CapClient {
    fn default() -> Self {
        Self::new()
    }
}
