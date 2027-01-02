use mezon_capp_sdk::{
    export_capp, json_escape, log_info, log_warn, parse_json, CapClient, CapStatus, Capp,
    CommitBuilder, EventKind, HostMessage, JsonVal, MountConfig, NodeKind, PropId, PropList,
    TokenId,
};

const IMS_API_BASE: &str = "https://ims-api.nccsoft.vn/api";
const KV_ACCESS_TOKEN: &str = "ims_access_token";
const KV_REFRESH_TOKEN: &str = "ims_refresh_token";
const KV_LAST_CHECKIN: &str = "ims_last_checkin";

// Node IDs
const NODE_ROOT_COL: u32 = 1;
const NODE_HEADER_ROW: u32 = 2;
const NODE_LOGO_IMG: u32 = 3;
const NODE_HEADER_ICON: u32 = 4;
const NODE_TITLE: u32 = 5;
const NODE_AUTH_STATUS: u32 = 6;
const NODE_PREVIEW_CARD: u32 = 7;
const NODE_PREVIEW_IMG: u32 = 8;
const NODE_CAPTURE_INFO: u32 = 9;
const NODE_AUTO_ROW: u32 = 10;
const NODE_AUTO_SWITCH: u32 = 11;
const NODE_AUTO_LABEL: u32 = 12;
const NODE_BTN_ROW: u32 = 13;
const NODE_BTN_CAPTURE: u32 = 14;
const NODE_BTN_SUBMIT: u32 = 15;
const NODE_BTN_REAUTH: u32 = 16;
const NODE_BTN_SHARE: u32 = 17;
const NODE_STATUS_TEXT: u32 = 18;
const NODE_LAST_CHECKIN: u32 = 19;
const NODE_MODAL: u32 = 20;
const NODE_MODAL_TITLE: u32 = 21;
const NODE_MODAL_BODY: u32 = 22;
const NODE_MODAL_PROB: u32 = 23;
const NODE_MODAL_BTNS: u32 = 24;
const NODE_MODAL_CANCEL: u32 = 25;
const NODE_MODAL_CONFIRM: u32 = 26;

// Handler IDs
const H_CAPTURE: u32 = 1;
const H_SUBMIT: u32 = 2;
const H_REAUTH: u32 = 3;
const H_SHARE: u32 = 4;
const H_AUTO_TOGGLE: u32 = 5;
const H_MODAL_CANCEL: u32 = 6;
const H_MODAL_CONFIRM: u32 = 7;

#[derive(Clone)]
enum PendingAction {
    Profile,
    CheckIn,
    Confirm {
        verified_image_id_json: String,
        accept: bool,
        name: String,
    },
}

struct PendingConfirm {
    image_verify_id_json: String,
    first_name: String,
    last_name: String,
    probability: f64,
}

#[derive(Default)]
struct ImsCheckinApp {
    commit_seq: u32,
    ack_event_seq: u32,
    caps: CapClient,
    can_post_card: bool,
    display_name: String,
    profile_name: String,
    access_token: String,
    refresh_token: String,
    auto_verify: bool,
    last_checkin: String,

    // Captured photo state
    captured_token: String,
    captured_data_url: String,
    captured_full_url: String,
    captured_meta: String,

    // Auth / request correlation
    kv_access_req: u32,
    kv_refresh_req: u32,
    kv_last_req: u32,
    kv_access_loaded: bool,
    kv_refresh_loaded: bool,
    login_started: bool,
    host_session_req: u32,
    login_req: u32,
    refresh_req: u32,
    profile_req: u32,
    capture_req: u32,
    checkin_req: u32,
    confirm_req: u32,
    capture_in_flight: bool,
    checkin_in_flight: bool,
    auth_in_flight: bool,
    refreshed_for_pending: bool,
    pending_action: Option<PendingAction>,
    pending_confirm: Option<PendingConfirm>,
}

fn percent_encode_component(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        let unreserved = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')');
        if unreserved {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
    }
    out
}

fn format_full_name(last: &str, first: &str) -> String {
    let combined = format!("{} {}", last.trim(), first.trim());
    combined.trim().to_owned()
}

fn json_string_id(val: &JsonVal) -> Option<String> {
    // ConfirmImageIsMe validates `@IsString() verifiedImageId`, so always encode as a JSON string.
    match val {
        JsonVal::Str(s) if !s.is_empty() => Some(json_escape(s)),
        JsonVal::Num(n) => {
            let s = if n.fract() == 0.0 {
                format!("{}", *n as i64)
            } else {
                format!("{n}")
            };
            Some(json_escape(&s))
        }
        _ => None,
    }
}

fn extract_error_message(body: &str, http_status: i64) -> String {
    if let Some(val) = parse_json(body) {
        if let Some(msg) = val
            .get("detail")
            .and_then(|d| d.get("message"))
            .and_then(|v| v.as_str())
        {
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
        if let Some(msg) = val.get("error").and_then(|v| v.as_str()) {
            if !msg.is_empty() {
                return msg.to_owned();
            }
        }
    }
    format!("HTTP {http_status}")
}

impl ImsCheckinApp {
    fn next_commit(&mut self) -> CommitBuilder {
        self.commit_seq += 1;
        CommitBuilder::new(self.commit_seq, self.ack_event_seq)
    }

    fn set_status(&mut self, text: &str, tone: TokenId) {
        let mut c = self.next_commit();
        c.patch_props(NODE_STATUS_TEXT, PropList::new().tone(tone))
            .set_text(NODE_STATUS_TEXT, text, 0);
        c.send();
    }

    fn set_auth_status(&mut self, text: &str) {
        let mut c = self.next_commit();
        c.set_text(NODE_AUTH_STATUS, text, 0);
        c.send();
    }

    fn set_last_checkin(&mut self, text: &str) {
        self.last_checkin = text.to_owned();
        let _ = self.caps.kv_set(KV_LAST_CHECKIN, &self.last_checkin);
        let mut c = self.next_commit();
        c.set_text(NODE_LAST_CHECKIN, &self.last_checkin, 0)
            .patch_props(
                NODE_BTN_SHARE,
                PropList::new().disabled(!self.can_post_card || self.last_checkin.is_empty()),
            );
        c.send();
    }

    fn set_modal_open(&mut self, open: bool, name: &str, probability: f64) {
        let mut c = self.next_commit();
        if open {
            let pct = (probability * 100.0).floor() as i32;
            c.set_text(NODE_MODAL_BODY, &format!("Are you {name}?"), 0)
                .set_text(NODE_MODAL_PROB, &format!("Match confidence: {pct}%"), 0);
        }
        c.patch_props(NODE_MODAL, PropList::new().open(open));
        c.send();
    }

    fn save_tokens(&mut self, access: &str, refresh: Option<&str>) {
        self.access_token = access.to_owned();
        let _ = self.caps.kv_set(KV_ACCESS_TOKEN, access);
        if let Some(rt) = refresh {
            if !rt.is_empty() {
                self.refresh_token = rt.to_owned();
                let _ = self.caps.kv_set(KV_REFRESH_TOKEN, rt);
            }
        }
    }

    fn clear_tokens(&mut self) {
        self.access_token.clear();
        self.refresh_token.clear();
        let _ = self.caps.kv_delete(KV_ACCESS_TOKEN);
        let _ = self.caps.kv_delete(KV_REFRESH_TOKEN);
    }

    fn start_host_login(&mut self, _force_refresh: bool) {
        // IMS verifyMezonHash enforces a strict 60-second auth_date window, so always request a fresh session.
        self.auth_in_flight = true;
        self.set_auth_status("Signing in via Mezon…");
        self.host_session_req = self.caps.auth_get_host_session(true);
    }

    fn maybe_bootstrap_auth(&mut self) {
        if self.login_started || !self.kv_access_loaded || !self.kv_refresh_loaded {
            return;
        }
        self.login_started = true;
        if !self.access_token.is_empty() {
            self.set_auth_status("Restoring IMS session…");
            self.fetch_profile();
        } else {
            self.start_host_login(false);
        }
    }

    fn fetch_profile(&mut self) {
        if self.access_token.is_empty() {
            self.pending_action = Some(PendingAction::Profile);
            if !self.auth_in_flight {
                self.start_host_login(false);
            }
            return;
        }
        let url = format!("{IMS_API_BASE}/user/profile");
        let bearer = format!("Bearer {}", self.access_token);
        self.profile_req = self.caps.net_fetch(
            &url,
            "GET",
            &[("Authorization", &bearer), ("Accept", "application/json")],
            None,
        );
    }

    fn start_token_refresh_or_relogin(&mut self) {
        if self.auth_in_flight {
            return;
        }
        if !self.refresh_token.is_empty() {
            self.auth_in_flight = true;
            self.set_auth_status("Refreshing IMS token…");
            let url = format!("{IMS_API_BASE}/auth/refresh");
            let bearer = format!("Bearer {}", self.refresh_token);
            self.refresh_req = self.caps.net_fetch(
                &url,
                "GET",
                &[("Authorization", &bearer), ("Accept", "application/json")],
                None,
            );
        } else {
            self.start_host_login(true);
        }
    }

    fn submit_checkin(&mut self, reset_refresh_flag: bool) {
        if self.checkin_in_flight {
            return;
        }
        if self.captured_data_url.is_empty() {
            self.set_status("Capture a photo first.", TokenId::StatusWarning);
            return;
        }
        if self.access_token.is_empty() {
            self.pending_action = Some(PendingAction::CheckIn);
            self.set_status("Waiting for IMS sign-in before verifying…", TokenId::StatusInfo);
            if !self.auth_in_flight {
                self.start_host_login(false);
            }
            return;
        }
        if reset_refresh_flag {
            self.refreshed_for_pending = false;
        }
        self.checkin_in_flight = true;
        self.pending_action = Some(PendingAction::CheckIn);
        let url = format!("{IMS_API_BASE}/face-id/check-in");
        let bearer = format!("Bearer {}", self.access_token);
        let full = if self.captured_full_url.is_empty() {
            &self.captured_data_url
        } else {
            &self.captured_full_url
        };
        let body = format!(
            r#"{{"img":{},"fullImg":{}}}"#,
            json_escape(&self.captured_data_url),
            json_escape(full),
        );
        self.set_status("Sending selfie to IMS Face-ID API…", TokenId::StatusInfo);
        self.checkin_req = self.caps.net_fetch(
            &url,
            "POST",
            &[
                ("Authorization", &bearer),
                ("Content-Type", "application/json"),
                ("Accept", "application/json"),
            ],
            Some(&body),
        );
    }

    fn submit_confirm(&mut self, verified_id_json: String, accept: bool, name: String, reset_refresh_flag: bool) {
        if self.access_token.is_empty() {
            self.pending_action = Some(PendingAction::Confirm {
                verified_image_id_json: verified_id_json,
                accept,
                name,
            });
            if !self.auth_in_flight {
                self.start_host_login(false);
            }
            return;
        }
        if reset_refresh_flag {
            self.refreshed_for_pending = false;
        }
        self.pending_action = Some(PendingAction::Confirm {
            verified_image_id_json: verified_id_json.clone(),
            accept,
            name,
        });
        let url = format!("{IMS_API_BASE}/face-id/confirm-check-in-is-me");
        let bearer = format!("Bearer {}", self.access_token);
        let body = format!(
            r#"{{"verifiedImageId":{},"isAccept":{},"isReject":{}}}"#,
            verified_id_json,
            if accept { "true" } else { "false" },
            if accept { "false" } else { "true" },
        );
        self.set_status(
            if accept { "Confirming identity…" } else { "Rejecting low-confidence match…" },
            TokenId::StatusInfo,
        );
        self.confirm_req = self.caps.net_fetch(
            &url,
            "PUT",
            &[
                ("Authorization", &bearer),
                ("Content-Type", "application/json"),
                ("Accept", "application/json"),
            ],
            Some(&body),
        );
    }

    fn replay_pending_action(&mut self) {
        let Some(action) = self.pending_action.clone() else {
            return;
        };
        match action {
            PendingAction::Profile => self.fetch_profile(),
            PendingAction::CheckIn => self.submit_checkin(false),
            PendingAction::Confirm {
                verified_image_id_json,
                accept,
                name,
            } => self.submit_confirm(verified_image_id_json, accept, name, false),
        }
    }

    fn handle_checkin_response(&mut self, http_status: i64, resp_body: &str) {
        self.checkin_in_flight = false;
        if http_status == 401 && !self.refreshed_for_pending {
            self.refreshed_for_pending = true;
            self.start_token_refresh_or_relogin();
            return;
        }
        self.pending_action = None;
        self.refreshed_for_pending = false;

        if !(200..300).contains(&http_status) {
            let msg = extract_error_message(resp_body, http_status);
            self.set_status(&format!("Check In Failed: {msg}"), TokenId::TextDanger);
            return;
        }

        let Some(val) = parse_json(resp_body) else {
            self.set_status("Check In Success", TokenId::StatusSuccess);
            self.set_last_checkin("Last check-in verified");
            return;
        };
        let status = val
            .get("facialRecognitionStatus")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let probability = val
            .get("probability")
            .and_then(|v| v.as_f64())
            .unwrap_or(1.0);
        let first = val.get("firstName").and_then(|v| v.as_str()).unwrap_or("");
        let last = val.get("lastName").and_then(|v| v.as_str()).unwrap_or("");
        let name = format_full_name(last, first);
        let display = if name.is_empty() {
            if !self.profile_name.is_empty() {
                self.profile_name.clone()
            } else {
                self.display_name.clone()
            }
        } else {
            name
        };

        if status == "PENDING" && probability <= 0.6 {
            if let Some(id_json) = val.get("imageVerifyId").and_then(json_string_id) {
                self.pending_confirm = Some(PendingConfirm {
                    image_verify_id_json: id_json,
                    first_name: first.to_owned(),
                    last_name: last.to_owned(),
                    probability,
                });
                let pct = (probability * 100.0).floor() as i32;
                self.set_status(
                    &format!("Low confidence ({pct}%) — please confirm identity."),
                    TokenId::StatusWarning,
                );
                self.set_modal_open(true, &display, probability);
                return;
            }
        }

        let pct = (probability * 100.0).floor() as i32;
        self.set_status(
            &format!("Check In Success: {display}"),
            TokenId::StatusSuccess,
        );
        self.set_last_checkin(&format!("Checked in: {display} ({pct}%)"));
    }

    fn handle_confirm_response(&mut self, http_status: i64, resp_body: &str) {
        if http_status == 401 && !self.refreshed_for_pending {
            self.refreshed_for_pending = true;
            self.start_token_refresh_or_relogin();
            return;
        }
        let action = self.pending_action.take();
        self.refreshed_for_pending = false;
        self.pending_confirm = None;
        self.set_modal_open(false, "", 0.0);

        if !(200..300).contains(&http_status) {
            let msg = extract_error_message(resp_body, http_status);
            self.set_status(&format!("Confirmation Failed: {msg}"), TokenId::TextDanger);
            return;
        }

        if let Some(PendingAction::Confirm { accept: true, name, .. }) = action {
            self.set_status(&format!("Check In Success: {name}"), TokenId::StatusSuccess);
            self.set_last_checkin(&format!("Checked in (confirmed): {name}"));
        } else {
            self.set_status("Check-in match rejected. Please recapture.", TokenId::StatusWarning);
        }
    }

    fn handle_login_response(&mut self, http_status: i64, resp_body: &str) {
        self.auth_in_flight = false;
        if !(200..300).contains(&http_status) {
            let msg = extract_error_message(resp_body, http_status);
            self.set_auth_status(&format!("Sign-in failed ({msg})"));
            self.set_status(
                &format!("IMS login failed: {msg} (check Mezon session signature)"),
                TokenId::StatusWarning,
            );
            self.pending_action = None;
            return;
        }
        let Some(val) = parse_json(resp_body) else {
            self.set_auth_status("Sign-in failed (invalid JSON)");
            return;
        };
        let Some(access) = val.get("accessToken").and_then(|v| v.as_str()) else {
            self.set_auth_status("Sign-in failed (missing accessToken)");
            return;
        };
        let refresh = val.get("refreshToken").and_then(|v| v.as_str());
        self.save_tokens(access, refresh);
        self.set_auth_status("Signed in to IMS");
        log_info("ims-checkin signed in via /auth/login-mezon");
        if self.pending_action.is_some() {
            self.replay_pending_action();
        } else {
            self.fetch_profile();
        }
    }

    fn handle_refresh_response(&mut self, http_status: i64, resp_body: &str) {
        self.auth_in_flight = false;
        if (200..300).contains(&http_status) {
            if let Some(val) = parse_json(resp_body) {
                if let Some(access) = val.get("accessToken").and_then(|v| v.as_str()) {
                    let refresh = val.get("refreshToken").and_then(|v| v.as_str());
                    self.save_tokens(access, refresh);
                    self.set_auth_status("IMS session refreshed");
                    self.replay_pending_action();
                    return;
                }
            }
        }
        if http_status == 400 || http_status == 401 {
            self.clear_tokens();
            self.start_host_login(true);
            return;
        }
        let msg = extract_error_message(resp_body, http_status);
        self.set_auth_status(&format!("Token refresh failed ({msg})"));
        self.set_status(&format!("Check In Failed: {msg}"), TokenId::TextDanger);
        self.pending_action = None;
        self.refreshed_for_pending = false;
    }

    fn handle_profile_response(&mut self, http_status: i64, resp_body: &str) {
        if http_status == 401 && !self.refreshed_for_pending {
            self.refreshed_for_pending = true;
            self.pending_action = Some(PendingAction::Profile);
            self.start_token_refresh_or_relogin();
            return;
        }
        if matches!(self.pending_action, Some(PendingAction::Profile)) {
            self.pending_action = None;
        }
        self.refreshed_for_pending = false;
        if !(200..300).contains(&http_status) {
            self.set_auth_status(&format!("Profile unavailable (HTTP {http_status})"));
            return;
        }
        if let Some(val) = parse_json(resp_body) {
            let surname = val.get("surname").and_then(|v| v.as_str()).unwrap_or("");
            let name = val.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let user_name = val.get("userName").and_then(|v| v.as_str()).unwrap_or("");
            let full = {
                let real_full = format_full_name(surname, name);
                if !real_full.is_empty() {
                    real_full
                } else if !user_name.is_empty() {
                    user_name.to_owned()
                } else if let Some(fn_str) = val
                    .get("fullName")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                {
                    fn_str.to_owned()
                } else {
                    let last = val.get("lastName").and_then(|v| v.as_str()).unwrap_or("");
                    let first = val.get("firstName").and_then(|v| v.as_str()).unwrap_or("");
                    format_full_name(last, first)
                }
            };
            let email = val
                .get("emailAddress")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| val.get("email").and_then(|v| v.as_str()))
                .unwrap_or("");
            if !full.is_empty() {
                self.profile_name = full.clone();
            }
            let badge = if !full.is_empty() && !email.is_empty() {
                format!("Signed in: {full} ({email})")
            } else if !full.is_empty() {
                format!("Signed in: {full}")
            } else if !email.is_empty() {
                format!("Signed in: {email}")
            } else {
                "Signed in to IMS".to_owned()
            };
            self.set_auth_status(&badge);
        }
    }

    fn handle_capture_result(&mut self, payload: &str) {
        let Some(val) = parse_json(payload) else {
            self.set_status("Invalid camera capture response", TokenId::TextDanger);
            return;
        };
        let token = val.get("assetToken").and_then(|v| v.as_str()).unwrap_or("");
        let data_url = val.get("dataUrl").and_then(|v| v.as_str()).unwrap_or("");
        let full_url = val
            .get("fullDataUrl")
            .and_then(|v| v.as_str())
            .unwrap_or(data_url);
        let width = val.get("width").and_then(|v| v.as_i64()).unwrap_or(0);
        let height = val.get("height").and_then(|v| v.as_i64()).unwrap_or(0);
        let bytes = val.get("byteSize").and_then(|v| v.as_i64()).unwrap_or(0);

        if token.is_empty() || data_url.is_empty() {
            self.set_status("Camera capture returned no image data", TokenId::TextDanger);
            return;
        }

        self.captured_token = token.to_owned();
        self.captured_data_url = data_url.to_owned();
        self.captured_full_url = full_url.to_owned();
        let kb = (bytes as f64) / 1024.0;
        self.captured_meta = format!("Captured {width}x{height} JPEG ({kb:.1} KiB)");

        let media_src = format!("media://{token}");
        let mut c = self.next_commit();
        c.patch_props(
            NODE_PREVIEW_IMG,
            PropList::new()
                .str(PropId::Src, media_src)
                .str(PropId::AccessibilityLabel, "Captured check-in selfie")
                .width_dp(280.0)
                .height_dp(210.0)
                .radius(TokenId::RadiusMd),
        )
        .set_text(NODE_CAPTURE_INFO, &self.captured_meta, 0)
        .patch_props(NODE_BTN_SUBMIT, PropList::new().disabled(false));
        c.send();

        if self.auto_verify {
            self.submit_checkin(true);
        } else {
            self.set_status("Photo captured. Click Verify & Check In to submit.", TokenId::StatusInfo);
        }
    }

    fn trigger_modal_confirm(&mut self, accept: bool) {
        let Some(pc) = self.pending_confirm.as_ref() else {
            self.set_modal_open(false, "", 0.0);
            return;
        };
        let id_json = pc.image_verify_id_json.clone();
        let name = format_full_name(&pc.last_name, &pc.first_name);
        let name = if name.is_empty() {
            self.profile_name.clone()
        } else {
            name
        };
        self.submit_confirm(id_json, accept, name, true);
    }
}

impl Capp for ImsCheckinApp {
    fn mount(&mut self, cfg: &MountConfig) {
        self.display_name = if cfg.display_name.is_empty() {
            "User".to_owned()
        } else {
            cfg.display_name.clone()
        };
        self.can_post_card = cfg.supports("chat_card_post");
        self.auto_verify = true;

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
            // Header
            .create_node(NODE_HEADER_ROW, NodeKind::Row, NODE_ROOT_COL, 0)
            .patch_props(
                NODE_HEADER_ROW,
                PropList::new().gap(TokenId::SpaceSm).i32(PropId::Align, 1).width_fill(),
            )
            .create_node(NODE_LOGO_IMG, NodeKind::Image, NODE_HEADER_ROW, 0)
            .patch_props(
                NODE_LOGO_IMG,
                PropList::new()
                    .str(PropId::Src, "asset://assets/icon.png")
                    .width_dp(28.0)
                    .height_dp(28.0)
                    .radius(TokenId::RadiusSm),
            )
            .create_node(NODE_HEADER_ICON, NodeKind::Icon, NODE_HEADER_ROW, 1)
            .patch_props(
                NODE_HEADER_ICON,
                PropList::new()
                    .str(PropId::IconName, "camera")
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
            .set_text(NODE_TITLE, "IMS Face Check-in", 0)
            .create_node(NODE_AUTH_STATUS, NodeKind::Text, NODE_ROOT_COL, 1)
            .patch_props(
                NODE_AUTH_STATUS,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextMuted),
            )
            .set_text(NODE_AUTH_STATUS, "Initializing IMS session…", 0)
            // Preview Card
            .create_node(NODE_PREVIEW_CARD, NodeKind::Column, NODE_ROOT_COL, 2)
            .patch_props(
                NODE_PREVIEW_CARD,
                PropList::new()
                    .gap(TokenId::SpaceSm)
                    .padding(TokenId::SpaceMd)
                    .surface(TokenId::SurfaceSubtle)
                    .radius(TokenId::RadiusMd)
                    .i32(PropId::Align, 1)
                    .width_fill(),
            )
            .create_node(NODE_PREVIEW_IMG, NodeKind::Image, NODE_PREVIEW_CARD, 0)
            .patch_props(
                NODE_PREVIEW_IMG,
                PropList::new()
                    .str(PropId::Src, "asset://assets/icon.png")
                    .str(PropId::AccessibilityLabel, "Check-in photo preview")
                    .width_dp(280.0)
                    .height_dp(210.0)
                    .radius(TokenId::RadiusMd),
            )
            .create_node(NODE_CAPTURE_INFO, NodeKind::Text, NODE_PREVIEW_CARD, 1)
            .patch_props(
                NODE_CAPTURE_INFO,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextSecondary),
            )
            .set_text(NODE_CAPTURE_INFO, "No photo captured yet", 0)
            // Auto-verify switch
            .create_node(NODE_AUTO_ROW, NodeKind::Row, NODE_ROOT_COL, 3)
            .patch_props(
                NODE_AUTO_ROW,
                PropList::new().gap(TokenId::SpaceSm).i32(PropId::Align, 1).width_fill(),
            )
            .create_node(NODE_AUTO_SWITCH, NodeKind::Switch, NODE_AUTO_ROW, 0)
            .patch_props(
                NODE_AUTO_SWITCH,
                PropList::new()
                    .checked(true)
                    .str(PropId::AccessibilityLabel, "Auto-verify after capture"),
            )
            .bind_handler(NODE_AUTO_SWITCH, EventKind::Change, H_AUTO_TOGGLE)
            .create_node(NODE_AUTO_LABEL, NodeKind::Text, NODE_AUTO_ROW, 1)
            .patch_props(
                NODE_AUTO_LABEL,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeBody)
                    .tone(TokenId::TextSecondary),
            )
            .set_text(NODE_AUTO_LABEL, "Auto-verify after capture", 0)
            // Controls row
            .create_node(NODE_BTN_ROW, NodeKind::Row, NODE_ROOT_COL, 4)
            .patch_props(
                NODE_BTN_ROW,
                PropList::new().gap(TokenId::SpaceSm).width_fill(),
            )
            .create_node(NODE_BTN_CAPTURE, NodeKind::Button, NODE_BTN_ROW, 0)
            .patch_props(
                NODE_BTN_CAPTURE,
                PropList::new()
                    .label("Open Camera & Capture")
                    .variant("primary"),
            )
            .bind_handler(NODE_BTN_CAPTURE, EventKind::Press, H_CAPTURE)
            .create_node(NODE_BTN_SUBMIT, NodeKind::Button, NODE_BTN_ROW, 1)
            .patch_props(
                NODE_BTN_SUBMIT,
                PropList::new()
                    .label("Verify & Check In")
                    .variant("primary")
                    .disabled(true),
            )
            .bind_handler(NODE_BTN_SUBMIT, EventKind::Press, H_SUBMIT)
            .create_node(NODE_BTN_REAUTH, NodeKind::Button, NODE_BTN_ROW, 2)
            .patch_props(
                NODE_BTN_REAUTH,
                PropList::new().label("Re-auth").variant("secondary"),
            )
            .bind_handler(NODE_BTN_REAUTH, EventKind::Press, H_REAUTH)
            .create_node(NODE_BTN_SHARE, NodeKind::Button, NODE_BTN_ROW, 3)
            .patch_props(
                NODE_BTN_SHARE,
                PropList::new()
                    .label("Share to Chat")
                    .variant("secondary")
                    .disabled(true),
            )
            .bind_handler(NODE_BTN_SHARE, EventKind::Press, H_SHARE)
            // Status & last check-in
            .create_node(NODE_STATUS_TEXT, NodeKind::Text, NODE_ROOT_COL, 5)
            .patch_props(
                NODE_STATUS_TEXT,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeBody)
                    .tone(TokenId::TextSecondary),
            )
            .set_text(NODE_STATUS_TEXT, "Ready — open camera to check in.", 0)
            .create_node(NODE_LAST_CHECKIN, NodeKind::Text, NODE_ROOT_COL, 6)
            .patch_props(
                NODE_LAST_CHECKIN,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextMuted),
            )
            .set_text(NODE_LAST_CHECKIN, "", 0)
            // Low-confidence confirmation Modal (IMS: PENDING && probability <= 0.6)
            .create_node(NODE_MODAL, NodeKind::Modal, NODE_ROOT_COL, 7)
            .patch_props(
                NODE_MODAL,
                PropList::new()
                    .open(false)
                    .str(PropId::Role, "dialog")
                    .str(PropId::AccessibilityLabel, "Confirm is this you?")
                    .gap(TokenId::SpaceSm)
                    .padding(TokenId::SpaceMd)
                    .surface(TokenId::SurfaceElevated)
                    .radius(TokenId::RadiusLg),
            )
            .bind_handler(NODE_MODAL, EventKind::Dismiss, H_MODAL_CANCEL)
            .create_node(NODE_MODAL_TITLE, NodeKind::Text, NODE_MODAL, 0)
            .patch_props(
                NODE_MODAL_TITLE,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeSubtitle)
                    .tone(TokenId::TextPrimary),
            )
            .set_text(NODE_MODAL_TITLE, "Confirm is this you?", 0)
            .create_node(NODE_MODAL_BODY, NodeKind::Text, NODE_MODAL, 1)
            .patch_props(
                NODE_MODAL_BODY,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeBody)
                    .tone(TokenId::TextPrimary),
            )
            .set_text(NODE_MODAL_BODY, "Are you?", 0)
            .create_node(NODE_MODAL_PROB, NodeKind::Text, NODE_MODAL, 2)
            .patch_props(
                NODE_MODAL_PROB,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeCaption)
                    .tone(TokenId::TextMuted),
            )
            .set_text(NODE_MODAL_PROB, "Match confidence: 0%", 0)
            .create_node(NODE_MODAL_BTNS, NodeKind::Row, NODE_MODAL, 3)
            .patch_props(
                NODE_MODAL_BTNS,
                PropList::new().gap(TokenId::SpaceSm).i32(PropId::Justify, 2),
            )
            .create_node(NODE_MODAL_CANCEL, NodeKind::Button, NODE_MODAL_BTNS, 0)
            .patch_props(
                NODE_MODAL_CANCEL,
                PropList::new().label("Cancel").variant("secondary"),
            )
            .bind_handler(NODE_MODAL_CANCEL, EventKind::Press, H_MODAL_CANCEL)
            .create_node(NODE_MODAL_CONFIRM, NodeKind::Button, NODE_MODAL_BTNS, 1)
            .patch_props(
                NODE_MODAL_CONFIRM,
                PropList::new().label("Confirm").variant("primary"),
            )
            .bind_handler(NODE_MODAL_CONFIRM, EventKind::Press, H_MODAL_CONFIRM);
        c.send();

        self.kv_access_req = self.caps.kv_get(KV_ACCESS_TOKEN);
        self.kv_refresh_req = self.caps.kv_get(KV_REFRESH_TOKEN);
        self.kv_last_req = self.caps.kv_get(KV_LAST_CHECKIN);
    }

    fn on_message(&mut self, msg: HostMessage) {
        match msg {
            HostMessage::UiEvent(ev) => {
                self.ack_event_seq = ev.event_seq;
                match ev.handler_id {
                    H_CAPTURE => {
                        if self.capture_in_flight {
                            return;
                        }
                        self.capture_in_flight = true;
                        self.set_status("Opening camera…", TokenId::StatusInfo);
                        self.capture_req = self
                            .caps
                            .media_capture_camera(640, 480, true, true, ev.gesture_token);
                    }
                    H_SUBMIT => self.submit_checkin(true),
                    H_REAUTH => {
                        self.clear_tokens();
                        self.pending_action = None;
                        self.pending_confirm = None;
                        self.checkin_in_flight = false;
                        self.refreshed_for_pending = false;
                        self.set_modal_open(false, "", 0.0);
                        self.start_host_login(true);
                    }
                    H_SHARE => {
                        if self.can_post_card && !self.last_checkin.is_empty() {
                            let _ = self.caps.chat_post_card(
                                "IMS Face Check-in",
                                &self.last_checkin,
                                Some("Verified via ims-api.nccsoft.vn"),
                                ev.gesture_token,
                            );
                        }
                    }
                    H_AUTO_TOGGLE => {
                        self.auto_verify = ev.checked.unwrap_or(!self.auto_verify);
                        let mut c = self.next_commit();
                        c.patch_props(NODE_AUTO_SWITCH, PropList::new().checked(self.auto_verify));
                        c.send();
                    }
                    H_MODAL_CANCEL => self.trigger_modal_confirm(false),
                    H_MODAL_CONFIRM => self.trigger_modal_confirm(true),
                    _ => {}
                }
            }
            HostMessage::CapResult {
                req_id,
                status,
                payload,
            } => {
                if req_id == self.kv_access_req {
                    if status == CapStatus::Ok as u16 {
                        if let Some(s) = parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned)) {
                            self.access_token = s;
                        }
                    }
                    self.kv_access_loaded = true;
                    self.maybe_bootstrap_auth();
                    return;
                }
                if req_id == self.kv_refresh_req {
                    if status == CapStatus::Ok as u16 {
                        if let Some(s) = parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned)) {
                            self.refresh_token = s;
                        }
                    }
                    self.kv_refresh_loaded = true;
                    self.maybe_bootstrap_auth();
                    return;
                }
                if req_id == self.kv_last_req {
                    if status == CapStatus::Ok as u16 {
                        if let Some(s) = parse_json(&payload).and_then(|v| v.as_str().map(str::to_owned)) {
                            if !s.is_empty() {
                                self.last_checkin = s;
                                let mut c = self.next_commit();
                                c.set_text(NODE_LAST_CHECKIN, &self.last_checkin, 0)
                                    .patch_props(
                                        NODE_BTN_SHARE,
                                        PropList::new().disabled(!self.can_post_card),
                                    );
                                c.send();
                            }
                        }
                    }
                    return;
                }
                if req_id == self.capture_req {
                    self.capture_in_flight = false;
                    if status == CapStatus::Ok as u16 {
                        self.handle_capture_result(&payload);
                    } else {
                        let msg = extract_error_message(&payload, status as i64);
                        if status == CapStatus::PermissionDenied as u16 {
                            self.set_status(&format!("Camera permission denied: {msg}"), TokenId::TextDanger);
                        } else {
                            self.set_status(&format!("Camera cancelled: {msg}"), TokenId::StatusWarning);
                        }
                    }
                    return;
                }
                if req_id == self.host_session_req {
                    if status != CapStatus::Ok as u16 {
                        self.auth_in_flight = false;
                        self.pending_action = None;
                        self.set_auth_status("Host session unavailable");
                        self.set_status(
                            "Could not obtain Mezon host session.",
                            TokenId::StatusWarning,
                        );
                        return;
                    }
                    let Some(val) = parse_json(&payload) else {
                        self.auth_in_flight = false;
                        return;
                    };
                    let wad = val
                        .get("webAppData")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let encoded = percent_encode_component(wad);
                    let url = format!("{IMS_API_BASE}/auth/login-mezon");
                    let body = format!(r#"{{"web_app_data":{}}}"#, json_escape(&encoded));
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
                    if status != CapStatus::Ok as u16 {
                        self.auth_in_flight = false;
                        self.pending_action = None;
                        let msg = extract_error_message(&payload, status as i64);
                        self.set_auth_status("IMS login network error");
                        self.set_status(&format!("IMS login failed: {msg}"), TokenId::StatusWarning);
                        return;
                    }
                    let Some(net) = parse_json(&payload) else {
                        self.auth_in_flight = false;
                        return;
                    };
                    let http_status = net.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                    let body = net.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                    self.handle_login_response(http_status, body);
                    return;
                }
                if req_id == self.refresh_req {
                    if status != CapStatus::Ok as u16 {
                        self.auth_in_flight = false;
                        self.clear_tokens();
                        self.start_host_login(true);
                        return;
                    }
                    let Some(net) = parse_json(&payload) else {
                        self.auth_in_flight = false;
                        return;
                    };
                    let http_status = net.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                    let body = net.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                    self.handle_refresh_response(http_status, body);
                    return;
                }
                if req_id == self.profile_req {
                    if status != CapStatus::Ok as u16 {
                        self.set_auth_status("Profile fetch failed");
                        log_warn(&format!("profile cap failed status={status}"));
                        return;
                    }
                    if let Some(net) = parse_json(&payload) {
                        let http_status = net.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                        let body = net.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                        self.handle_profile_response(http_status, body);
                    }
                    return;
                }
                if req_id == self.checkin_req {
                    if status != CapStatus::Ok as u16 {
                        self.checkin_in_flight = false;
                        self.pending_action = None;
                        let msg = extract_error_message(&payload, status as i64);
                        self.set_status(&format!("Check In Failed: {msg}"), TokenId::TextDanger);
                        return;
                    }
                    if let Some(net) = parse_json(&payload) {
                        let http_status = net.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                        let body = net.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                        self.handle_checkin_response(http_status, body);
                    }
                    return;
                }
                if req_id == self.confirm_req {
                    if status != CapStatus::Ok as u16 {
                        self.pending_action = None;
                        self.pending_confirm = None;
                        self.set_modal_open(false, "", 0.0);
                        let msg = extract_error_message(&payload, status as i64);
                        self.set_status(&format!("Confirmation Failed: {msg}"), TokenId::TextDanger);
                        return;
                    }
                    if let Some(net) = parse_json(&payload) {
                        let http_status = net.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
                        let body = net.get("body").and_then(|v| v.as_str()).unwrap_or("{}");
                        self.handle_confirm_response(http_status, body);
                    }
                }
            }
            _ => {}
        }
    }
}

export_capp!(ImsCheckinApp);
