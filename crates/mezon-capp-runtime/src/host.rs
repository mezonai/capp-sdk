use std::collections::HashMap;
use base64::Engine as _;
use mezon_capp_bundle::{
    generate_keypair, open_mza, CappManifest, OpenMzaOptions, RevocationEntry, VersionCodeStore,
};
use mezon_capp_layout::gpui_adapter::GpuiCappViewModel;
use mezon_capp_layout::{LayoutDir, LayoutRect, TaffyLayoutEngine};
use mezon_capp_wire::{
    cap_id, cap_status, decode_control_message, decode_surface2d_frame, encode_control_message,
    event_field_id, event_kind, node_kind, type_tag, ControlMessage, DecodedTlv,
    HostValidationError, Surface2dFrame, TlvValue, ELEVATED_LIMITS, STANDARD_LIMITS,
};
use serde::Serialize;
use serde_json::{json, Value};
use thiserror::Error;

use crate::kv::{EncryptedKvStore, InMemoryKeyring, KeyringProvider};
use crate::policy::{
    AuthTokenBroker, ChatGestureGuard, HostPlatformKind, MediaPolicyGuard, NetPolicyChecker,
    PaymentKind, PaymentProvider, PaymentsPolicyGuard, RemoteVideoTracksSnapshot,
};
use crate::sandbox::{QuickJsSandbox, SandboxError};
use crate::wasm::{WasmComputeEngine, DEFAULT_WASM_FUEL};

#[derive(Debug, Error)]
pub enum HostError {
    #[error("Bundle error: {0}")]
    Bundle(#[from] mezon_capp_bundle::BundleError),
    #[error("Sandbox error: {0}")]
    Sandbox(#[from] SandboxError),
    #[error("Wire/Tree validation error: {0}")]
    Validation(#[from] HostValidationError),
    #[error("KV error: {0}")]
    Kv(#[from] crate::kv::KvError),
}

pub struct HostLaunchConfig<'a> {
    pub instance_id: &'a str,
    pub user_id: &'a str,
    pub display_name: &'a str,
    pub channel_id: &'a str,
    pub viewport_width: f32,
    pub viewport_height: f32,
    pub require_developer_sig: bool,
    pub require_registry_sig: bool,
    pub trusted_developer_keys: Option<&'a HashMap<String, String>>,
    pub trusted_registry_keys: Option<&'a HashMap<String, String>>,
    pub revocations: Option<&'a [RevocationEntry]>,
    pub auth_private_key_hex: Option<String>,
    pub auth_public_key_hex: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveVideoTileBinding {
    pub node_id: u32,
    pub rect: LayoutRect,
    pub track_id: Option<String>,
    pub authorized: bool,
    pub fit: String,
    pub mirror: bool,
    pub quality: String,
}

pub struct CappHost {
    pub manifest: CappManifest,
    pub sandbox: QuickJsSandbox,
    pub view_model: GpuiCappViewModel,
    pub kv: EncryptedKvStore,
    pub auth: AuthTokenBroker,
    pub net: NetPolicyChecker,
    pub chat: ChatGestureGuard,
    pub media: MediaPolicyGuard,
    pub payments: PaymentsPolicyGuard,
    pub wasm_engine: Option<WasmComputeEngine>,
    pub auth_public_key_hex: String,
    pub posted_cards: Vec<Value>,
    pub applied_commits: Vec<Vec<u8>>,
    pub surface2d_frames: Vec<Surface2dFrame>,
    remote_video_snapshot: RemoteVideoTracksSnapshot,
    remote_video_subscriptions: HashMap<u32, u32>,
    mza_bytes: Vec<u8>,
    event_seq: u32,
}

impl CappHost {
    pub fn from_mza_bytes(
        mza_bytes: &[u8],
        cfg: HostLaunchConfig<'_>,
        keyring: Option<&dyn KeyringProvider>,
        version_store: Option<&mut VersionCodeStore>,
    ) -> Result<Self, HostError> {
        let reader = open_mza(
            mza_bytes,
            OpenMzaOptions {
                require_developer_sig: cfg.require_developer_sig,
                require_registry_sig: cfg.require_registry_sig,
                trusted_developer_keys: cfg.trusted_developer_keys,
                trusted_registry_keys: cfg.trusted_registry_keys,
                revocations: cfg.revocations,
                version_store,
            },
        )?;

        let manifest = reader.manifest.clone();
        let budgets = reader.budgets;
        let entry_js = reader.read_text(&manifest.entry)?;

        let default_keyring = InMemoryKeyring::default();
        let kr = keyring.unwrap_or(&default_keyring);
        let kv = EncryptedKvStore::open_in_memory(
            kr,
            &manifest.id,
            cfg.user_id,
            budgets.effective_kv_quota_bytes,
        )?;

        let (auth_priv, auth_pub) = match (cfg.auth_private_key_hex, cfg.auth_public_key_hex) {
            (Some(pr), Some(pu)) => (pr, pu),
            _ => {
                let kp = generate_keypair();
                (kp.private_key_hex, kp.public_key_hex)
            }
        };

        let auth = AuthTokenBroker::new(
            &manifest,
            cfg.user_id.to_owned(),
            cfg.channel_id.to_owned(),
            auth_priv,
        );
        let net = NetPolicyChecker::new(manifest.capabilities.network_allowlist.clone());
        let chat = ChatGestureGuard::new(manifest.capabilities.chat_card_post);
        let media = MediaPolicyGuard::new(
            manifest.capabilities.sfu_audio_meter,
            manifest.capabilities.sfu_remote_video,
        );
        let payments = PaymentsPolicyGuard::new(manifest.capabilities.payments, HostPlatformKind::Desktop);
        let wasm_engine = if let Some(wasm_path) = manifest
            .integrity
            .as_ref()
            .and_then(|i| i.wasm_compute.as_deref())
        {
            let bytes = reader.read_file(wasm_path)?;
            Some(WasmComputeEngine::new_lazy(
                bytes,
                budgets.ceilings.max_asset_bytes,
                DEFAULT_WASM_FUEL,
            ))
        } else {
            None
        };

        let mut limits = match manifest.requested_tier {
            mezon_capp_bundle::ResourceTier::Standard => STANDARD_LIMITS,
            mezon_capp_bundle::ResourceTier::Elevated => ELEVATED_LIMITS,
        };
        if !manifest.capabilities.sfu_remote_video {
            limits.max_video_tiles = 0;
        }
        let view_model =
            GpuiCappViewModel::new(limits, cfg.viewport_width, cfg.viewport_height);

        let sandbox = QuickJsSandbox::new(
            budgets.ceilings.max_heap_mb * 1024 * 1024,
            budgets.ceilings.tick_timeout_ms,
        )?;
        sandbox.eval_script(&entry_js)?;

        let mut supported_features = vec!["surface2d"];
        if wasm_engine.is_some() {
            supported_features.push("wasm_compute");
        }
        if manifest.capabilities.sfu_audio_meter {
            supported_features.push("sfu_audio_meter");
        }
        if manifest.capabilities.sfu_remote_video {
            supported_features.push("sfu_remote_video");
        }
        if manifest.capabilities.payments {
            supported_features.push("payments");
        }
        sandbox.mount_app_with_features(
            cfg.instance_id,
            cfg.user_id,
            cfg.display_name,
            cfg.channel_id,
            &supported_features,
        )?;

        let mut host = Self {
            manifest,
            sandbox,
            view_model,
            kv,
            auth,
            net,
            chat,
            media,
            payments,
            wasm_engine,
            auth_public_key_hex: auth_pub,
            posted_cards: Vec::new(),
            applied_commits: Vec::new(),
            surface2d_frames: Vec::new(),
            remote_video_snapshot: RemoteVideoTracksSnapshot::default(),
            remote_video_subscriptions: HashMap::new(),
            mza_bytes: mza_bytes.to_vec(),
            event_seq: 1,
        };
        host.pump_outbound()?;
        Ok(host)
    }

    pub fn pump_outbound(&mut self) -> Result<(), HostError> {
        loop {
            let commits = self.sandbox.drain_commits();
            let cap_calls = self.sandbox.drain_cap_calls();
            let surface_frames = self.sandbox.drain_surface_frames();
            if commits.is_empty() && cap_calls.is_empty() && surface_frames.is_empty() {
                break;
            }

            for packet in commits {
                self.view_model.apply_commit_and_layout(&packet)?;
                let commit_seq = self.view_model.tree.commit_seq();
                self.applied_commits.push(packet);
                let ack = encode_control_message(&ControlMessage::AckCommit {
                    commit_seq,
                    granted_credits: 1,
                    apply_duration_us: 50,
                });
                self.sandbox.receive_host_message(&ack)?;
            }

            for frame_bytes in surface_frames {
                let frame = decode_surface2d_frame(&frame_bytes)
                    .map_err(HostValidationError::from)?;
                self.surface2d_frames.push(frame);
            }

            for call_bytes in cap_calls {
                for resp in self.handle_cap_call(&call_bytes) {
                    self.sandbox.receive_host_message(&resp)?;
                }
            }
        }
        Ok(())
    }

    fn handle_cap_call(&mut self, bytes: &[u8]) -> Vec<Vec<u8>> {
        let (req_id, cid, method_id, user_gesture_token, payload) =
            match decode_control_message(bytes) {
                Ok(ControlMessage::CapCancel { req_id }) => {
                    self.remote_video_subscriptions.remove(&req_id);
                    return Vec::new();
                }
                Ok(ControlMessage::CapCall {
                    req_id,
                    cap_id: cid,
                    method_id,
                    user_gesture_token,
                    payload,
                }) => (req_id, cid, method_id, user_gesture_token, payload),
                _ => return Vec::new(),
            };

        let mut follow_up_chunk: Option<Vec<u8>> = None;
        let args: Value = serde_json::from_str(&payload).unwrap_or_else(|_| json!({}));
        let (status, body) = match cid {
            cap_id::KV => match method_id {
                1 => {
                    let k = args.get("key").and_then(|v| v.as_str()).unwrap_or("");
                    match self.kv.get(k) {
                        Ok(v) => (cap_status::OK, serde_json::to_string(&v).unwrap()),
                        Err(e) => (cap_status::HOST_ERROR, json!({"error": e.to_string()}).to_string()),
                    }
                }
                2 => {
                    let k = args.get("key").and_then(|v| v.as_str()).unwrap_or("");
                    let val = args.get("value").and_then(|v| v.as_str()).unwrap_or("");
                    match self.kv.set(k, val) {
                        Ok(()) => (cap_status::OK, "true".into()),
                        Err(crate::kv::KvError::QuotaExceeded { .. }) => {
                            (cap_status::QUOTA_EXCEEDED, json!({"error": "KV quota exceeded"}).to_string())
                        }
                        Err(e) => (cap_status::HOST_ERROR, json!({"error": e.to_string()}).to_string()),
                    }
                }
                3 => {
                    let k = args.get("key").and_then(|v| v.as_str()).unwrap_or("");
                    let _ = self.kv.delete(k);
                    (cap_status::OK, "true".into())
                }
                4 => {
                    let p = args.get("prefix").and_then(|v| v.as_str());
                    match self.kv.list_keys(p) {
                        Ok(keys) => (cap_status::OK, serde_json::to_string(&keys).unwrap()),
                        Err(e) => (cap_status::HOST_ERROR, json!({"error": e.to_string()}).to_string()),
                    }
                }
                5 => match self.kv.usage_bytes() {
                    Ok(u) => (cap_status::OK, u.to_string()),
                    Err(e) => (cap_status::HOST_ERROR, json!({"error": e.to_string()}).to_string()),
                },
                _ => (cap_status::INVALID_ARGS, json!({"error": "Unknown KV method"}).to_string()),
            },
            cap_id::AUTH => {
                let aud = args.get("audience").and_then(|v| v.as_str()).unwrap_or("");
                match self.auth.mint_jwt(aud) {
                    Ok(jwt) => (cap_status::OK, serde_json::to_string(&jwt).unwrap()),
                    Err(e) => (cap_status::PERMISSION_DENIED, json!({"error": e.to_string()}).to_string()),
                }
            }
            cap_id::CHAT => {
                if method_id == 1 {
                    (
                        cap_status::OK,
                        serde_json::to_string(&self.manifest.capabilities.chat_card_post).unwrap(),
                    )
                } else {
                    match self.chat.consume_and_check(user_gesture_token) {
                        Ok(()) => {
                            let card = args.get("card").cloned().unwrap_or(args);
                            self.posted_cards.push(card);
                            (cap_status::OK, json!({"ok": true}).to_string())
                        }
                        Err(crate::policy::PolicyError::GestureRequired(m)) => {
                            (cap_status::GESTURE_REQUIRED, json!({"error": m}).to_string())
                        }
                        Err(crate::policy::PolicyError::RateLimited(m)) => {
                            (cap_status::RATE_LIMITED, json!({"error": m}).to_string())
                        }
                        Err(e) => (cap_status::PERMISSION_DENIED, json!({"error": e.to_string()}).to_string()),
                    }
                }
            }
            cap_id::MEDIA => {
                if method_id == 1 {
                    match self.media.check_audio_meter_subscribe() {
                        Ok(()) => (cap_status::OK, json!({"subscribed": true}).to_string()),
                        Err(e) => (cap_status::PERMISSION_DENIED, json!({"error": e.to_string()}).to_string()),
                    }
                } else if method_id == 2 {
                    match self.media.check_media_picker(&self.chat, user_gesture_token) {
                        Ok(()) => (
                            cap_status::OK,
                            json!({"assetToken": "media_stub", "mimeType": "image/png", "byteSize": 0}).to_string(),
                        ),
                        Err(crate::policy::PolicyError::GestureRequired(m)) => {
                            (cap_status::GESTURE_REQUIRED, json!({"error": m}).to_string())
                        }
                        Err(e) => (cap_status::PERMISSION_DENIED, json!({"error": e.to_string()}).to_string()),
                    }
                } else if method_id == 3 {
                    match self.media.check_remote_video() {
                        Ok(()) => (
                            cap_status::OK,
                            serde_json::to_string(&self.remote_video_snapshot).unwrap(),
                        ),
                        Err(e) => (
                            cap_status::PERMISSION_DENIED,
                            json!({"error": e.to_string()}).to_string(),
                        ),
                    }
                } else if method_id == 4 {
                    match self.media.check_remote_video() {
                        Ok(()) => {
                            self.remote_video_subscriptions.insert(req_id, 2);
                            let snap_json =
                                serde_json::to_string(&self.remote_video_snapshot).unwrap();
                            follow_up_chunk = Some(encode_control_message(
                                &ControlMessage::CapStreamChunk {
                                    req_id,
                                    seq: 1,
                                    is_final: false,
                                    payload: snap_json,
                                },
                            ));
                            (
                                cap_status::OK,
                                json!({
                                    "subscribed": true,
                                    "snapshot": self.remote_video_snapshot
                                })
                                .to_string(),
                            )
                        }
                        Err(e) => (
                            cap_status::PERMISSION_DENIED,
                            json!({"error": e.to_string()}).to_string(),
                        ),
                    }
                } else {
                    (cap_status::INVALID_ARGS, json!({"error": "Unknown MEDIA method"}).to_string())
                }
            }
            cap_id::PAYMENTS => {
                if method_id == 1 {
                    (
                        cap_status::OK,
                        serde_json::to_string(&self.manifest.capabilities.payments).unwrap(),
                    )
                } else if method_id == 2 {
                    let product_id = args.get("productId").and_then(|v| v.as_str()).unwrap_or("");
                    let amount = args.get("amountMinor").and_then(|v| v.as_i64()).unwrap_or(0);
                    let currency = args.get("currency").and_then(|v| v.as_str()).unwrap_or("USD");
                    let idem = args.get("idempotencyKey").and_then(|v| v.as_str()).unwrap_or("");
                    let kind = match args.get("kind").and_then(|v| v.as_str()) {
                        Some("subscription") => PaymentKind::Subscription,
                        Some("physical_good") => PaymentKind::PhysicalGood,
                        _ => PaymentKind::DigitalGood,
                    };
                    let req_provider = match args.get("provider").and_then(|v| v.as_str()) {
                        Some("apple_iap") => Some(PaymentProvider::AppleIap),
                        Some("google_play_billing") => Some(PaymentProvider::GooglePlayBilling),
                        Some("mezon_web_checkout") => Some(PaymentProvider::MezonWebCheckout),
                        _ => None,
                    };
                    match self.payments.authorize_purchase(
                        user_gesture_token,
                        product_id,
                        amount,
                        kind,
                        req_provider,
                        idem,
                        true,
                    ) {
                        Ok((provider, tx_id, _)) => (
                            cap_status::OK,
                            json!({
                                "transactionId": tx_id,
                                "provider": provider.as_str(),
                                "productId": product_id,
                                "amountMinor": amount,
                                "currency": currency,
                                "verified": true
                            })
                            .to_string(),
                        ),
                        Err(crate::policy::PolicyError::GestureRequired(m)) => {
                            (cap_status::GESTURE_REQUIRED, json!({"error": m}).to_string())
                        }
                        Err(e) => (cap_status::PERMISSION_DENIED, json!({"error": e.to_string()}).to_string()),
                    }
                } else {
                    (cap_status::INVALID_ARGS, json!({"error": "Unknown PAYMENTS method"}).to_string())
                }
            }
            cap_id::COMPUTE => {
                let fn_name = args.get("fnName").and_then(|v| v.as_str()).unwrap_or("");
                let in_b64 = args.get("inputBase64").and_then(|v| v.as_str()).unwrap_or("");
                let Ok(input_bytes) = base64::engine::general_purpose::STANDARD.decode(in_b64) else {
                    return vec![encode_control_message(&ControlMessage::CapResult {
                        req_id,
                        status: cap_status::INVALID_ARGS,
                        payload: json!({"error": "Invalid base64 input"}).to_string(),
                    })];
                };
                match self.invoke_wasm_compute(fn_name, &input_bytes) {
                    Ok(out) => (
                        cap_status::OK,
                        json!({
                            "outputBase64": base64::engine::general_purpose::STANDARD.encode(out)
                        })
                        .to_string(),
                    ),
                    Err(e) => (cap_status::HOST_ERROR, json!({"error": e.to_string()}).to_string()),
                }
            }
            cap_id::LOG => return Vec::new(),
            _ => (
                cap_status::PERMISSION_DENIED,
                json!({"error": "Unsupported capability"}).to_string(),
            ),
        };

        let mut out = vec![encode_control_message(&ControlMessage::CapResult {
            req_id,
            status,
            payload: body,
        })];
        if let Some(chunk) = follow_up_chunk {
            out.push(chunk);
        }
        out
    }

    pub fn set_remote_video_tracks(
        &mut self,
        snapshot: RemoteVideoTracksSnapshot,
    ) -> Result<(), HostError> {
        self.remote_video_snapshot = snapshot;
        let payload = serde_json::to_string(&self.remote_video_snapshot).unwrap();
        let mut packets = Vec::with_capacity(self.remote_video_subscriptions.len());
        for (&req_id, seq) in self.remote_video_subscriptions.iter_mut() {
            packets.push(encode_control_message(&ControlMessage::CapStreamChunk {
                req_id,
                seq: *seq,
                is_final: false,
                payload: payload.clone(),
            }));
            *seq += 1;
        }
        for pkt in packets {
            self.sandbox.receive_host_message(&pkt)?;
        }
        self.pump_outbound()?;
        Ok(())
    }

    pub fn remote_video_tracks(&self) -> &RemoteVideoTracksSnapshot {
        &self.remote_video_snapshot
    }

    pub fn active_video_tile_bindings(&self) -> Vec<ActiveVideoTileBinding> {
        self.view_model
            .descriptors()
            .into_iter()
            .filter(|d| d.kind == node_kind::VIDEO_TILE)
            .map(|d| {
                let authorized = d.track_id.as_deref().map_or(false, |tid| {
                    self.media
                        .is_track_authorized(&self.remote_video_snapshot, tid)
                });
                ActiveVideoTileBinding {
                    node_id: d.node_id,
                    rect: d.rect,
                    track_id: d.track_id,
                    authorized,
                    fit: d.video_fit.unwrap_or_else(|| "cover".to_owned()),
                    mirror: d.video_mirror,
                    quality: d.video_quality.unwrap_or_else(|| "auto".to_owned()),
                }
            })
            .collect()
    }

    pub fn press_button(&mut self, node_id: u32) -> Result<(), HostError> {
        let handler_id = self
            .view_model
            .tree
            .get_node(node_id)
            .and_then(|n| n.handlers.get(&event_kind::PRESS).copied())
            .ok_or_else(|| {
                HostValidationError::Validation(format!("No PRESS handler on node {node_id}"))
            })?;
        let token = self.chat.mint_token();
        let seq = self.event_seq;
        self.event_seq += 1;

        let msg = encode_control_message(&ControlMessage::UiEvent {
            handler_id,
            node_id,
            event_kind: event_kind::PRESS,
            event_seq: seq,
            user_gesture_token: token,
            fields: vec![],
        });
        self.sandbox.receive_host_message(&msg)?;
        self.pump_outbound()?;
        Ok(())
    }

    pub fn commit_input_text(
        &mut self,
        node_id: u32,
        text: &str,
        ime_composing: bool,
    ) -> Result<u32, HostError> {
        let next_rev = self
            .view_model
            .tree
            .get_node(node_id)
            .map(|n| n.input_revision + 1)
            .unwrap_or(1);
        self.view_model
            .tree
            .set_input_state(node_id, text.to_owned(), next_rev, ime_composing);

        if !ime_composing {
            if let Some(handler_id) = self
                .view_model
                .tree
                .get_node(node_id)
                .and_then(|n| n.handlers.get(&event_kind::CHANGE).copied())
            {
                let seq = self.event_seq;
                self.event_seq += 1;
                let msg = encode_control_message(&ControlMessage::UiEvent {
                    handler_id,
                    node_id,
                    event_kind: event_kind::CHANGE,
                    event_seq: seq,
                    user_gesture_token: 0,
                    fields: vec![
                        DecodedTlv {
                            prop_id: event_field_id::VALUE,
                            type_tag: type_tag::INLINE_UTF8,
                            raw_bytes: vec![],
                            value: TlvValue::InlineUtf8(text.to_owned()),
                        },
                        DecodedTlv {
                            prop_id: event_field_id::REVISION,
                            type_tag: type_tag::U32,
                            raw_bytes: vec![],
                            value: TlvValue::U32(next_rev),
                        },
                    ],
                });
                self.sandbox.receive_host_message(&msg)?;
                self.pump_outbound()?;
            }
        }
        Ok(next_rev)
    }

    pub fn read_asset(&self, asset_path: &str) -> Result<Vec<u8>, HostError> {
        let reader = open_mza(&self.mza_bytes, OpenMzaOptions::default())?;
        Ok(reader.read_file(asset_path)?)
    }

    pub fn dispatch_switch_change(&mut self, node_id: u32, checked: bool) -> Result<(), HostError> {
        let handler_id = self
            .view_model
            .tree
            .get_node(node_id)
            .and_then(|n| n.handlers.get(&event_kind::CHANGE).copied())
            .ok_or_else(|| {
                HostValidationError::Validation(format!("No CHANGE handler on node {node_id}"))
            })?;
        let token = self.chat.mint_token();
        let seq = self.event_seq;
        self.event_seq += 1;
        let msg = encode_control_message(&ControlMessage::UiEvent {
            handler_id,
            node_id,
            event_kind: event_kind::CHANGE,
            event_seq: seq,
            user_gesture_token: token,
            fields: vec![DecodedTlv {
                prop_id: event_field_id::CHECKED,
                type_tag: type_tag::BOOL,
                raw_bytes: vec![],
                value: TlvValue::Bool(checked),
            }],
        });
        self.sandbox.receive_host_message(&msg)?;
        self.pump_outbound()?;
        Ok(())
    }

    pub fn dispatch_submit(&mut self, node_id: u32) -> Result<(), HostError> {
        let handler_id = self
            .view_model
            .tree
            .get_node(node_id)
            .and_then(|n| n.handlers.get(&event_kind::SUBMIT).copied())
            .ok_or_else(|| {
                HostValidationError::Validation(format!("No SUBMIT handler on node {node_id}"))
            })?;
        let token = self.chat.mint_token();
        let seq = self.event_seq;
        self.event_seq += 1;
        let msg = encode_control_message(&ControlMessage::UiEvent {
            handler_id,
            node_id,
            event_kind: event_kind::SUBMIT,
            event_seq: seq,
            user_gesture_token: token,
            fields: vec![],
        });
        self.sandbox.receive_host_message(&msg)?;
        self.pump_outbound()?;
        Ok(())
    }

    pub fn dispatch_visible_range(
        &mut self,
        node_id: u32,
        start_index: i32,
        end_index: i32,
    ) -> Result<(), HostError> {
        let Some(handler_id) = self
            .view_model
            .tree
            .get_node(node_id)
            .and_then(|n| n.handlers.get(&event_kind::VISIBLE_RANGE_CHANGE).copied())
        else {
            return Ok(());
        };
        let seq = self.event_seq;
        self.event_seq += 1;
        let msg = encode_control_message(&ControlMessage::UiEvent {
            handler_id,
            node_id,
            event_kind: event_kind::VISIBLE_RANGE_CHANGE,
            event_seq: seq,
            user_gesture_token: 0,
            fields: vec![
                DecodedTlv {
                    prop_id: event_field_id::START_INDEX,
                    type_tag: type_tag::I32,
                    raw_bytes: vec![],
                    value: TlvValue::I32(start_index),
                },
                DecodedTlv {
                    prop_id: event_field_id::END_INDEX,
                    type_tag: type_tag::I32,
                    raw_bytes: vec![],
                    value: TlvValue::I32(end_index),
                },
            ],
        });
        self.sandbox.receive_host_message(&msg)?;
        self.pump_outbound()?;
        Ok(())
    }

    pub fn dispatch_dismiss(&mut self, node_id: u32) -> Result<(), HostError> {
        let handler_id = self
            .view_model
            .tree
            .get_node(node_id)
            .and_then(|n| n.handlers.get(&event_kind::DISMISS).copied())
            .ok_or_else(|| {
                HostValidationError::Validation(format!("No DISMISS handler on node {node_id}"))
            })?;
        let seq = self.event_seq;
        self.event_seq += 1;
        let msg = encode_control_message(&ControlMessage::UiEvent {
            handler_id,
            node_id,
            event_kind: event_kind::DISMISS,
            event_seq: seq,
            user_gesture_token: 0,
            fields: vec![],
        });
        self.sandbox.receive_host_message(&msg)?;
        self.pump_outbound()?;
        Ok(())
    }

    pub fn take_posted_cards(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.posted_cards)
    }

    pub fn submit_surface2d_packet(&mut self, packet_bytes: &[u8]) -> Result<Surface2dFrame, HostError> {
        let frame = decode_surface2d_frame(packet_bytes)
            .map_err(HostValidationError::from)?;
        self.surface2d_frames.push(frame.clone());
        Ok(frame)
    }

    pub fn take_surface2d_frames(&mut self) -> Vec<Surface2dFrame> {
        std::mem::take(&mut self.surface2d_frames)
    }

    pub fn dispatch_surface_frame_tick(
        &mut self,
        node_id: u32,
        frame_seq: u32,
        timestamp_ms: f64,
        width_dp: f32,
        height_dp: f32,
    ) -> Result<(), HostError> {
        let msg = encode_control_message(&ControlMessage::SurfaceFrameTick {
            node_id,
            frame_seq,
            timestamp_ms,
            width_dp,
            height_dp,
        });
        self.sandbox.receive_host_message(&msg)?;
        self.pump_outbound()?;
        Ok(())
    }

    pub fn invoke_wasm_compute(&self, fn_name: &str, input: &[u8]) -> Result<Vec<u8>, HostError> {
        let engine = self.wasm_engine.as_ref().ok_or_else(|| {
            HostValidationError::Validation("wasm_compute module not configured".into())
        })?;
        engine
            .invoke(fn_name, input)
            .map_err(|e| HostValidationError::Validation(e.to_string()).into())
    }

    pub fn update_env(
        &mut self,
        viewport_width: f32,
        viewport_height: f32,
        dir: LayoutDir,
        theme_token_set: u8,
        locale: &str,
    ) -> Result<(), HostError> {
        self.view_model.viewport_width = viewport_width;
        self.view_model.viewport_height = viewport_height;
        self.view_model.dir = dir;
        if let Ok(rects) = TaffyLayoutEngine::compute(
            &self.view_model.tree,
            viewport_width,
            viewport_height,
            dir,
        ) {
            self.view_model.rects = rects;
        }
        let msg = encode_control_message(&ControlMessage::HostUpdate {
            viewport_class: if viewport_width < 600.0 { 0 } else { 1 },
            width_dp: viewport_width,
            height_dp: viewport_height,
            safe_top: 0.0,
            safe_right: 0.0,
            safe_bottom: 0.0,
            safe_left: 0.0,
            theme_token_set,
            dir: if dir == LayoutDir::Rtl { 1 } else { 0 },
            visibility_state: 0,
            locale: locale.to_owned(),
        });
        self.sandbox.receive_host_message(&msg)?;
        self.pump_outbound()?;
        Ok(())
    }

    pub fn layout_rects(&self) -> &HashMap<u32, LayoutRect> {
        &self.view_model.rects
    }
}
