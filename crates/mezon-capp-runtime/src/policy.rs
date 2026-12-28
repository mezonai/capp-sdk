use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use mezon_capp_bundle::{sha256_bytes, sign_ed25519, verify_ed25519, CappManifest};
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::json;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PolicyError {
    #[error("{0}")]
    Denied(String),
    #[error("SSRF blocked: {0}")]
    SsrfBlocked(String),
    #[error("Gesture required: {0}")]
    GestureRequired(String),
    #[error("Rate limited: {0}")]
    RateLimited(String),
}

pub fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    o[0] == 0
        || o[0] == 10
        || o[0] == 127
        || (o[0] == 169 && o[1] == 254)
        || (o[0] == 172 && (16..=31).contains(&o[1]))
        || (o[0] == 192 && o[1] == 168)
        || (o[0] == 100 && (64..=127).contains(&o[1]))
        || o[0] >= 224
}

pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => {
            if v6.is_unspecified() || v6.is_loopback() || v6.is_multicast() {
                return true;
            }
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_ipv4(mapped);
            }
            let seg0 = v6.segments()[0];
            // fc00::/7 ULA or fe80::/10 link-local
            (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80
        }
    }
}

pub fn extract_https_origin(raw_url: &str) -> Result<(String, String), PolicyError> {
    let rest = raw_url
        .strip_prefix("https://")
        .ok_or_else(|| PolicyError::Denied(format!("Only https:// URLs permitted: {raw_url}")))?;
    let host_port = rest.split(['/', '?', '#']).next().unwrap_or("");
    if host_port.is_empty() || host_port.contains('@') {
        return Err(PolicyError::Denied(format!("Malformed authority in URL: {raw_url}")));
    }
    let host = if host_port.starts_with('[') {
        host_port
            .split(']')
            .next()
            .unwrap_or("")
            .trim_start_matches('[')
            .to_owned()
    } else {
        host_port.split(':').next().unwrap_or("").to_owned()
    };
    Ok((format!("https://{host_port}"), host))
}

pub struct NetPolicyChecker {
    allowlist: Vec<String>,
}

impl NetPolicyChecker {
    pub fn new(allowlist: Vec<String>) -> Self {
        Self { allowlist }
    }

    pub fn validate_target(&self, raw_url: &str, resolved_ips: &[IpAddr]) -> Result<(), PolicyError> {
        let (origin, host) = extract_https_origin(raw_url)?;
        if !self.allowlist.iter().any(|a| a == &origin) {
            return Err(PolicyError::Denied(format!(
                "Origin '{origin}' not in network_allowlist"
            )));
        }
        if let Ok(literal) = host.parse::<IpAddr>() {
            if is_blocked_ip(literal) {
                return Err(PolicyError::SsrfBlocked(format!("Blocked literal IP {literal}")));
            }
        }
        if resolved_ips.is_empty() || resolved_ips.iter().copied().any(is_blocked_ip) {
            return Err(PolicyError::SsrfBlocked(format!(
                "DNS resolved to blocked/empty IPs for {host}"
            )));
        }
        Ok(())
    }
}

pub struct AuthTokenBroker {
    app_id: String,
    user_id: String,
    channel_id: String,
    audiences: Vec<String>,
    private_key_hex: String,
}

impl AuthTokenBroker {
    pub fn new(
        manifest: &CappManifest,
        user_id: String,
        channel_id: String,
        private_key_hex: String,
    ) -> Self {
        Self {
            app_id: manifest.id.clone(),
            user_id,
            channel_id,
            audiences: manifest.capabilities.auth_audiences.clone(),
            private_key_hex,
        }
    }

    pub fn mint_jwt(&self, audience: &str) -> Result<String, PolicyError> {
        if !self.audiences.iter().any(|a| a == audience) {
            return Err(PolicyError::Denied(format!(
                "Audience '{audience}' not in auth_audiences"
            )));
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let pairwise_sub = hex::encode(sha256_bytes(
            format!("{}:{}", self.app_id, self.user_id).as_bytes(),
        ));
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"EdDSA","typ":"JWT"}"#);
        let payload_json = json!({
            "iss": "https://auth.mezon.ai",
            "sub": pairwise_sub,
            "app_id": self.app_id,
            "channel_id": self.channel_id,
            "aud": audience,
            "iat": now,
            "exp": now + 300,
        })
        .to_string();
        let payload = URL_SAFE_NO_PAD.encode(payload_json.as_bytes());
        let signing_input = format!("{header}.{payload}");
        let sig = sign_ed25519(signing_input.as_bytes(), &self.private_key_hex)
            .map_err(|e| PolicyError::Denied(e.to_string()))?;
        Ok(format!("{signing_input}.{}", URL_SAFE_NO_PAD.encode(sig)))
    }
}

pub fn verify_jwt_ed25519(
    jwt: &str,
    public_key_hex: &str,
    expected_audience: &str,
) -> Result<serde_json::Value, PolicyError> {
    let parts: Vec<&str> = jwt.split('.').collect();
    if parts.len() != 3 {
        return Err(PolicyError::Denied("Malformed JWT".into()));
    }
    let signing_input = format!("{}.{}", parts[0], parts[1]);
    let sig = URL_SAFE_NO_PAD
        .decode(parts[2])
        .map_err(|e| PolicyError::Denied(e.to_string()))?;
    if !verify_ed25519(signing_input.as_bytes(), &sig, public_key_hex) {
        return Err(PolicyError::Denied("Invalid JWT signature".into()));
    }
    let payload_bytes = URL_SAFE_NO_PAD
        .decode(parts[1])
        .map_err(|e| PolicyError::Denied(e.to_string()))?;
    let claims: serde_json::Value =
        serde_json::from_slice(&payload_bytes).map_err(|e| PolicyError::Denied(e.to_string()))?;
    if claims.get("aud").and_then(|v| v.as_str()) != Some(expected_audience) {
        return Err(PolicyError::Denied("JWT audience mismatch".into()));
    }
    Ok(claims)
}

pub struct ChatGestureGuard {
    enabled: bool,
    tokens: Mutex<HashMap<u64, Instant>>,
    recent_posts: Mutex<VecDeque<Instant>>,
}

impl ChatGestureGuard {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            tokens: Mutex::new(HashMap::new()),
            recent_posts: Mutex::new(VecDeque::new()),
        }
    }

    pub fn mint_token(&self) -> u64 {
        let mut buf = [0u8; 8];
        OsRng.fill_bytes(&mut buf);
        let tok = u64::from_le_bytes(buf).max(1);
        if let Ok(mut m) = self.tokens.lock() {
            m.insert(tok, Instant::now());
        }
        tok
    }

    pub fn consume_and_check(&self, token: u64) -> Result<(), PolicyError> {
        if !self.enabled {
            return Err(PolicyError::Denied("chat_card_post disabled in manifest".into()));
        }
        if token == 0 {
            return Err(PolicyError::GestureRequired("Missing user_gesture_token".into()));
        }
        let issued = {
            let mut m = self.tokens.lock().unwrap();
            m.remove(&token)
        }
        .ok_or_else(|| PolicyError::GestureRequired("Unknown or replayed gesture token".into()))?;

        if issued.elapsed() > Duration::from_secs(5) {
            return Err(PolicyError::GestureRequired("Expired user_gesture_token".into()));
        }

        let mut posts = self.recent_posts.lock().unwrap();
        let now = Instant::now();
        while let Some(&front) = posts.front() {
            if now.duration_since(front) > Duration::from_secs(10) {
                posts.pop_front();
            } else {
                break;
            }
        }
        if posts.len() >= 5 {
            return Err(PolicyError::RateLimited("Chat post rate limit exceeded".into()));
        }
        posts.push_back(now);
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RemoteVideoTrackSource {
    Camera,
    Screen,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteVideoTrack {
    pub track_id: String,
    pub participant_scoped_id: String,
    pub display_name: String,
    pub source: RemoteVideoTrackSource,
    pub enabled: bool,
    pub muted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_speaking: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteVideoTracksSnapshot {
    pub call_active: bool,
    pub tracks: Vec<RemoteVideoTrack>,
}

pub struct MediaPolicyGuard {
    sfu_audio_meter_enabled: bool,
    sfu_remote_video_enabled: bool,
}

impl MediaPolicyGuard {
    pub fn new(sfu_audio_meter_enabled: bool, sfu_remote_video_enabled: bool) -> Self {
        Self {
            sfu_audio_meter_enabled,
            sfu_remote_video_enabled,
        }
    }

    pub fn check_audio_meter_subscribe(&self) -> Result<(), PolicyError> {
        if !self.sfu_audio_meter_enabled {
            return Err(PolicyError::Denied(
                "sfu_audio_meter disabled in manifest".into(),
            ));
        }
        Ok(())
    }

    pub fn check_remote_video(&self) -> Result<(), PolicyError> {
        if !self.sfu_remote_video_enabled {
            return Err(PolicyError::Denied(
                "sfu_remote_video disabled in manifest".into(),
            ));
        }
        Ok(())
    }

    pub fn is_remote_video_enabled(&self) -> bool {
        self.sfu_remote_video_enabled
    }

    pub fn is_track_authorized(&self, snapshot: &RemoteVideoTracksSnapshot, track_id: &str) -> bool {
        self.sfu_remote_video_enabled
            && snapshot.call_active
            && !track_id.is_empty()
            && snapshot
                .tracks
                .iter()
                .any(|t| t.enabled && !t.muted && t.track_id == track_id)
    }

    pub fn check_media_picker(
        &self,
        gesture_guard: &ChatGestureGuard,
        gesture_token: u64,
    ) -> Result<(), PolicyError> {
        let _ = (gesture_guard, gesture_token);
        if gesture_token == 0 {
            return Err(PolicyError::GestureRequired(
                "Media picker requires a user gesture token".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostPlatformKind {
    Web,
    Desktop,
    Android,
    Ios,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaymentKind {
    DigitalGood,
    Subscription,
    PhysicalGood,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaymentProvider {
    AppleIap,
    GooglePlayBilling,
    MezonWebCheckout,
}

impl PaymentProvider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::AppleIap => "apple_iap",
            Self::GooglePlayBilling => "google_play_billing",
            Self::MezonWebCheckout => "mezon_web_checkout",
        }
    }
}

pub struct PaymentsPolicyGuard {
    enabled: bool,
    platform: HostPlatformKind,
    completed_receipts: Mutex<HashMap<String, String>>,
}

impl PaymentsPolicyGuard {
    pub fn new(enabled: bool, platform: HostPlatformKind) -> Self {
        Self {
            enabled,
            platform,
            completed_receipts: Mutex::new(HashMap::new()),
        }
    }

    pub fn authorize_purchase(
        &self,
        gesture_token: u64,
        product_id: &str,
        amount_minor: i64,
        kind: PaymentKind,
        requested_provider: Option<PaymentProvider>,
        idempotency_key: &str,
        user_confirmed: bool,
    ) -> Result<(PaymentProvider, String, bool), PolicyError> {
        if !self.enabled {
            return Err(PolicyError::Denied("payments disabled in manifest".into()));
        }
        if gesture_token == 0 {
            return Err(PolicyError::GestureRequired(
                "Payment request requires a user_gesture_token".into(),
            ));
        }
        if product_id.is_empty() || amount_minor <= 0 || idempotency_key.is_empty() {
            return Err(PolicyError::Denied("Invalid purchase parameters".into()));
        }

        let required = match self.platform {
            HostPlatformKind::Ios => PaymentProvider::AppleIap,
            HostPlatformKind::Android => PaymentProvider::GooglePlayBilling,
            HostPlatformKind::Web | HostPlatformKind::Desktop => PaymentProvider::MezonWebCheckout,
        };
        let effective = requested_provider.unwrap_or(required);
        if matches!(self.platform, HostPlatformKind::Ios | HostPlatformKind::Android)
            && matches!(kind, PaymentKind::DigitalGood | PaymentKind::Subscription)
            && effective != required
        {
            return Err(PolicyError::Denied(format!(
                "Store compliance requires '{}' for digital goods/subscriptions",
                required.as_str()
            )));
        }

        if let Some(existing_tx) = self
            .completed_receipts
            .lock()
            .unwrap()
            .get(idempotency_key)
            .cloned()
        {
            return Ok((effective, existing_tx, true));
        }

        if !user_confirmed {
            return Err(PolicyError::Denied(
                "User did not confirm host payment sheet".into(),
            ));
        }

        let tx_id = format!(
            "tx_{}_{}",
            effective.as_str(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        self.completed_receipts
            .lock()
            .unwrap()
            .insert(idempotency_key.to_owned(), tx_id.clone());
        Ok((effective, tx_id, false))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebViewPlacement {
    Inline,
    Stage,
    Modal,
}

#[derive(Default)]
pub struct WebViewStageGuard {
    active_instance_id: Mutex<Option<String>>,
}

impl WebViewStageGuard {
    pub fn open_stage(
        &self,
        manifest: &CappManifest,
        instance_id: &str,
        placement: WebViewPlacement,
    ) -> Result<(), PolicyError> {
        if manifest.ui_mode != mezon_capp_bundle::UiMode::Webview {
            return Err(PolicyError::Denied(
                "WebView stage requires ui_mode == 'webview'".into(),
            ));
        }
        if placement == WebViewPlacement::Inline {
            return Err(PolicyError::Denied(
                "WebView apps cannot be mounted inline in chat; use 'stage' or 'modal'".into(),
            ));
        }
        let mut active = self.active_instance_id.lock().unwrap();
        if let Some(existing) = active.as_ref() {
            return Err(PolicyError::Denied(format!(
                "Single active WebView stage limit reached ({existing})"
            )));
        }
        *active = Some(instance_id.to_owned());
        Ok(())
    }

    pub fn close_stage(&self, instance_id: &str) {
        let mut active = self.active_instance_id.lock().unwrap();
        if active.as_deref() == Some(instance_id) {
            *active = None;
        }
    }
}
