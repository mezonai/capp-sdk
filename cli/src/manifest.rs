use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UiMode {
    Retained,
    Webview,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResourceTier {
    Standard,
    Elevated,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ManifestCapabilities {
    pub kv_local_quota_mb: f64,
    pub auth_audiences: Vec<String>,
    pub network_allowlist: Vec<String>,
    pub image_proxy_allowlist: Vec<String>,
    pub chat_card_post: bool,
    pub sfu_audio_meter: bool,
    #[serde(default)]
    pub sfu_remote_video: bool,
    #[serde(default)]
    pub sfu_voice_room: bool,
    pub payments: bool,
    #[serde(default)]
    pub camera: bool,
    #[serde(default)]
    pub audio: bool,
    #[serde(default)]
    pub wallet_send_token: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestAssets {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preload: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestIntegrity {
    pub hash_algorithm: String,
    pub wasm_compute: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WebViewPresentation {
    Stage,
    Modal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManifestWebView {
    pub presentation: WebViewPresentation,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub webgl: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub webgpu: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preferred_aspect_ratio: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CappManifest {
    pub id: String,
    pub version: String,
    pub version_code: u64,
    pub sdk_api_version: u64,
    pub min_host_version: String,
    pub ui_mode: UiMode,
    pub entry: String,
    pub requested_tier: ResourceTier,
    pub capabilities: ManifestCapabilities,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assets: Option<ManifestAssets>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integrity: Option<ManifestIntegrity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub webview: Option<ManifestWebView>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TierCeilings {
    pub max_heap_mb: usize,
    pub frame_patch_ms: usize,
    pub tick_timeout_ms: usize,
    pub max_nodes: usize,
    pub max_tree_depth: usize,
    pub max_kv_mb: usize,
    pub max_bundle_uncompressed_mb: usize,
    pub max_asset_bytes: usize,
    pub max_video_tiles: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EffectiveHostBudgets {
    pub ceilings: TierCeilings,
    pub effective_kv_quota_bytes: usize,
}

pub fn tier_ceilings(tier: ResourceTier) -> TierCeilings {
    match tier {
        ResourceTier::Standard => TierCeilings {
            max_heap_mb: 32,
            frame_patch_ms: 4,
            tick_timeout_ms: 50,
            max_nodes: 3_000,
            max_tree_depth: 64,
            max_kv_mb: 16,
            max_bundle_uncompressed_mb: 20,
            max_asset_bytes: 4 * 1024 * 1024,
            max_video_tiles: 4,
        },
        ResourceTier::Elevated => TierCeilings {
            max_heap_mb: 64,
            frame_patch_ms: 6,
            tick_timeout_ms: 100,
            max_nodes: 8_000,
            max_tree_depth: 96,
            max_kv_mb: 32,
            max_bundle_uncompressed_mb: 40,
            max_asset_bytes: 4 * 1024 * 1024,
            max_video_tiles: 9,
        },
    }
}

pub fn clamp_host_budgets(manifest: &CappManifest) -> EffectiveHostBudgets {
    let ceilings = tier_ceilings(manifest.requested_tier);
    let clamped_kv_mb = manifest
        .capabilities
        .kv_local_quota_mb
        .min(ceilings.max_kv_mb as f64);
    EffectiveHostBudgets {
        ceilings,
        effective_kv_quota_bytes: (clamped_kv_mb * 1024.0 * 1024.0).floor() as usize,
    }
}

pub fn canonicalize_bundle_path(raw_path: &str) -> Result<String> {
    if raw_path.is_empty() {
        bail!("Bundle path must be a non-empty string");
    }
    if raw_path.contains('\0') {
        bail!("Bundle path contains NUL byte");
    }
    if raw_path.bytes().any(|b| b < 0x20 || b == 0x7f) {
        bail!("Bundle path contains control characters");
    }
    if raw_path.starts_with('/') || raw_path.contains('\\') {
        bail!("Illegal absolute or backslash path: {raw_path}");
    }
    if raw_path.contains("//") {
        bail!("Duplicate slashes in path: {raw_path}");
    }
    let parts: Vec<&str> = raw_path.split('/').collect();
    for part in &parts {
        if *part == "" || *part == "." || *part == ".." {
            bail!("Illegal path segment '{part}' in {raw_path}");
        }
    }
    Ok(parts.join("/"))
}

fn is_valid_app_id(id: &str) -> bool {
    let parts: Vec<&str> = id.split('.').collect();
    if parts.len() < 2 {
        return false;
    }
    parts.iter().all(|part| {
        !part.is_empty()
            && part
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

fn is_valid_semver(version: &str) -> bool {
    let (core, pre) = match version.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (version, None),
    };
    let nums: Vec<&str> = core.split('.').collect();
    if nums.len() != 3 || !nums.iter().all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    {
        return false;
    }
    if let Some(p) = pre {
        if p.is_empty()
            || !p
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        {
            return false;
        }
    }
    true
}

fn assert_origin_url(raw: &str, field_name: &str) -> Result<()> {
    let parsed = Url::parse(raw).with_context(|| format!("Invalid URL in {field_name}: {raw}"))?;
    if parsed.scheme() != "https" && parsed.scheme() != "wss" {
        bail!("{field_name} requires https:// or wss:// origin: {raw}");
    }
    Ok(())
}

fn require_string_array(val: Option<&Value>, field_name: &str) -> Result<Vec<String>> {
    let arr = val
        .and_then(Value::as_array)
        .with_context(|| format!("{field_name} must be an array of strings"))?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item
            .as_str()
            .with_context(|| format!("{field_name} must be an array of strings"))?;
        out.push(s.to_owned());
    }
    Ok(out)
}

fn require_bool(val: Option<&Value>, field_name: &str) -> Result<bool> {
    val.and_then(Value::as_bool)
        .with_context(|| format!("{field_name} must be a boolean"))
}

fn require_positive_int(val: Option<&Value>, field_name: &str) -> Result<u64> {
    let v = val.with_context(|| format!("{field_name} must be an integer >= 1"))?;
    if let Some(u) = v.as_u64() {
        if u >= 1 {
            return Ok(u);
        }
    } else if let Some(f) = v.as_f64() {
        if f.is_finite() && f.fract() == 0.0 && f >= 1.0 && f <= (u64::MAX as f64) {
            return Ok(f as u64);
        }
    }
    bail!("{field_name} must be a positive integer: {v}");
}

pub fn validate_manifest(input: &Value) -> Result<CappManifest> {
    let m = input
        .as_object()
        .context("Manifest must be a JSON object")?;

    let id = m
        .get("id")
        .and_then(Value::as_str)
        .context("Invalid reverse-DNS app id")?;
    if !is_valid_app_id(id) {
        bail!("Invalid reverse-DNS app id: {id}");
    }

    let version = m
        .get("version")
        .and_then(Value::as_str)
        .context("Invalid SemVer version")?;
    if !is_valid_semver(version) {
        bail!("Invalid SemVer version: {version}");
    }

    let version_code = require_positive_int(m.get("version_code"), "version_code")?;
    let sdk_api_version = require_positive_int(m.get("sdk_api_version"), "sdk_api_version")?;

    let min_host_version = m
        .get("min_host_version")
        .and_then(Value::as_str)
        .context("Invalid min_host_version")?;
    if !is_valid_semver(min_host_version) {
        bail!("Invalid min_host_version: {min_host_version}");
    }

    let ui_mode = match m.get("ui_mode").and_then(Value::as_str) {
        Some("retained") => UiMode::Retained,
        Some("webview") => UiMode::Webview,
        other => bail!("Invalid ui_mode: {other:?}"),
    };

    let raw_entry = m
        .get("entry")
        .and_then(Value::as_str)
        .context("Manifest entry must be a string path")?;
    let entry = canonicalize_bundle_path(raw_entry)?;
    if ui_mode == UiMode::Retained && !entry.ends_with(".wasm") {
        bail!("Retained ui_mode requires a .wasm entry: {entry}");
    }

    let requested_tier = match m.get("requested_tier").and_then(Value::as_str) {
        Some("standard") => ResourceTier::Standard,
        Some("elevated") => ResourceTier::Elevated,
        other => bail!("Invalid requested_tier: {other:?}"),
    };

    let caps = m
        .get("capabilities")
        .and_then(Value::as_object)
        .context("Manifest capabilities must be an object")?;

    let kv_local_quota_mb = caps
        .get("kv_local_quota_mb")
        .and_then(Value::as_f64)
        .context("capabilities.kv_local_quota_mb must be >= 0")?;
    if !kv_local_quota_mb.is_finite() || kv_local_quota_mb < 0.0 {
        bail!("capabilities.kv_local_quota_mb must be >= 0");
    }

    let auth_audiences =
        require_string_array(caps.get("auth_audiences"), "capabilities.auth_audiences")?;
    let network_allowlist = require_string_array(
        caps.get("network_allowlist"),
        "capabilities.network_allowlist",
    )?;
    for item in &network_allowlist {
        assert_origin_url(item, "capabilities.network_allowlist")?;
    }
    let image_proxy_allowlist = require_string_array(
        caps.get("image_proxy_allowlist"),
        "capabilities.image_proxy_allowlist",
    )?;
    for item in &image_proxy_allowlist {
        assert_origin_url(item, "capabilities.image_proxy_allowlist")?;
    }

    let chat_card_post = require_bool(caps.get("chat_card_post"), "capabilities.chat_card_post")?;
    let sfu_audio_meter =
        require_bool(caps.get("sfu_audio_meter"), "capabilities.sfu_audio_meter")?;
    let payments = require_bool(caps.get("payments"), "capabilities.payments")?;
    let sfu_remote_video = match caps.get("sfu_remote_video") {
        None => false,
        Some(v) => v
            .as_bool()
            .context("capabilities.sfu_remote_video must be a boolean")?,
    };
    let sfu_voice_room = match caps.get("sfu_voice_room") {
        None => false,
        Some(v) => v
            .as_bool()
            .context("capabilities.sfu_voice_room must be a boolean")?,
    };
    let camera = match caps.get("camera") {
        None => false,
        Some(v) => v
            .as_bool()
            .context("capabilities.camera must be a boolean")?,
    };
    let audio = match caps.get("audio") {
        None => false,
        Some(v) => v
            .as_bool()
            .context("capabilities.audio must be a boolean")?,
    };
    let wallet_send_token = match caps.get("wallet_send_token") {
        None => false,
        Some(v) => v
            .as_bool()
            .context("capabilities.wallet_send_token must be a boolean")?,
    };

    let assets = match m.get("assets") {
        None => None,
        Some(val) => {
            let a = val.as_object().context("assets must be an object")?;
            let icon = match a.get("icon") {
                None => None,
                Some(v) => {
                    let s = v.as_str().context("assets.icon must be string")?;
                    Some(canonicalize_bundle_path(s)?)
                }
            };
            let preload = match a.get("preload") {
                None => None,
                Some(v) => {
                    let list = require_string_array(Some(v), "assets.preload")?;
                    let mut canon = Vec::with_capacity(list.len());
                    for item in list {
                        canon.push(canonicalize_bundle_path(&item)?);
                    }
                    Some(canon)
                }
            };
            Some(ManifestAssets { icon, preload })
        }
    };

    let integrity = match m.get("integrity") {
        None => None,
        Some(val) => {
            let i = val.as_object().context("integrity must be an object")?;
            let hash_algorithm = i
                .get("hash_algorithm")
                .and_then(Value::as_str)
                .context("integrity.hash_algorithm must be sha256")?;
            if hash_algorithm != "sha256" {
                bail!("integrity.hash_algorithm must be sha256");
            }
            let wasm_compute = match i.get("wasm_compute") {
                None | Some(Value::Null) => None,
                Some(v) => {
                    let s = v
                        .as_str()
                        .context("integrity.wasm_compute must be string or null")?;
                    Some(canonicalize_bundle_path(s)?)
                }
            };
            Some(ManifestIntegrity {
                hash_algorithm: "sha256".to_owned(),
                wasm_compute,
            })
        }
    };

    let webview = match m.get("webview") {
        None => None,
        Some(val) => {
            let w = val.as_object().context("webview must be an object")?;
            let presentation = match w.get("presentation").and_then(Value::as_str) {
                Some("stage") => WebViewPresentation::Stage,
                Some("modal") => WebViewPresentation::Modal,
                other => bail!(
                    "webview.presentation must be 'stage' or 'modal' (inline placement is forbidden): {other:?}"
                ),
            };
            let webgl = match w.get("webgl") {
                None => None,
                Some(v) => Some(v.as_bool().context("webview.webgl must be boolean")?),
            };
            let webgpu = match w.get("webgpu") {
                None => None,
                Some(v) => Some(v.as_bool().context("webview.webgpu must be boolean")?),
            };
            let preferred_aspect_ratio = match w.get("preferred_aspect_ratio") {
                None => None,
                Some(v) => Some(
                    v.as_str()
                        .context("webview.preferred_aspect_ratio must be string")?
                        .to_owned(),
                ),
            };
            Some(ManifestWebView {
                presentation,
                webgl,
                webgpu,
                preferred_aspect_ratio,
            })
        }
    };

    Ok(CappManifest {
        id: id.to_owned(),
        version: version.to_owned(),
        version_code,
        sdk_api_version,
        min_host_version: min_host_version.to_owned(),
        ui_mode,
        entry,
        requested_tier,
        capabilities: ManifestCapabilities {
            kv_local_quota_mb,
            auth_audiences,
            network_allowlist,
            image_proxy_allowlist,
            chat_card_post,
            sfu_audio_meter,
            sfu_remote_video,
            sfu_voice_room,
            payments,
            camera,
            audio,
            wallet_send_token,
        },
        assets,
        integrity,
        webview,
    })
}
