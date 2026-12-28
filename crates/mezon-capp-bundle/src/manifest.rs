use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ManifestError {
    #[error("{0}")]
    Invalid(String),
}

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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManifestCapabilities {
    pub kv_local_quota_mb: f64,
    pub auth_audiences: Vec<String>,
    pub network_allowlist: Vec<String>,
    pub image_proxy_allowlist: Vec<String>,
    pub chat_card_post: bool,
    pub sfu_audio_meter: bool,
    #[serde(default)]
    pub sfu_remote_video: bool,
    pub payments: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManifestAssets {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preload: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManifestWebView {
    pub presentation: WebViewPresentation,
    #[serde(default)]
    pub webgl: bool,
    #[serde(default)]
    pub webgpu: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preferred_aspect_ratio: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CappManifest {
    pub id: String,
    pub version: String,
    pub version_code: u64,
    pub sdk_api_version: u32,
    pub min_host_version: String,
    pub ui_mode: UiMode,
    pub entry: String,
    pub requested_tier: ResourceTier,
    pub capabilities: ManifestCapabilities,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assets: Option<ManifestAssets>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integrity: Option<ManifestIntegrity>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub webview: Option<ManifestWebView>,
}

#[derive(Debug, Clone, Copy)]
pub struct TierCeilings {
    pub max_heap_mb: usize,
    pub frame_patch_ms: u64,
    pub tick_timeout_ms: u64,
    pub max_nodes: usize,
    pub max_tree_depth: usize,
    pub max_kv_mb: usize,
    pub max_bundle_uncompressed_mb: usize,
    pub max_asset_bytes: usize,
    pub max_video_tiles: usize,
}

pub const STANDARD_CEILINGS: TierCeilings = TierCeilings {
    max_heap_mb: 32,
    frame_patch_ms: 4,
    tick_timeout_ms: 50,
    max_nodes: 3_000,
    max_tree_depth: 64,
    max_kv_mb: 16,
    max_bundle_uncompressed_mb: 20,
    max_asset_bytes: 4 * 1024 * 1024,
    max_video_tiles: 4,
};

pub const ELEVATED_CEILINGS: TierCeilings = TierCeilings {
    max_heap_mb: 64,
    frame_patch_ms: 6,
    tick_timeout_ms: 100,
    max_nodes: 8_000,
    max_tree_depth: 96,
    max_kv_mb: 32,
    max_bundle_uncompressed_mb: 40,
    max_asset_bytes: 4 * 1024 * 1024,
    max_video_tiles: 9,
};

#[derive(Debug, Clone, Copy)]
pub struct EffectiveHostBudgets {
    pub ceilings: TierCeilings,
    pub effective_kv_quota_bytes: usize,
}

pub fn canonicalize_bundle_path(raw: &str) -> Result<String, ManifestError> {
    if raw.is_empty() {
        return Err(ManifestError::Invalid("Empty bundle path".into()));
    }
    if raw.bytes().any(|b| b == 0 || b < 0x20 || b == 0x7f) {
        return Err(ManifestError::Invalid("Control/NUL character in path".into()));
    }
    if raw.starts_with('/') || raw.contains('\\') || raw.contains("//") {
        return Err(ManifestError::Invalid(format!("Illegal path format: {raw}")));
    }
    let parts: Vec<&str> = raw.split('/').collect();
    for p in &parts {
        if p.is_empty() || *p == "." || *p == ".." {
            return Err(ManifestError::Invalid(format!("Illegal segment '{p}' in {raw}")));
        }
    }
    Ok(parts.join("/"))
}

pub fn validate_manifest(m: &mut CappManifest) -> Result<(), ManifestError> {
    if m.id.split('.').count() < 2 || m.id.split('.').any(|s| s.is_empty()) {
        return Err(ManifestError::Invalid(format!("Invalid reverse-DNS id: {}", m.id)));
    }
    if m.version_code < 1 {
        return Err(ManifestError::Invalid("version_code must be >= 1".into()));
    }
    if m.sdk_api_version < 1 {
        return Err(ManifestError::Invalid("sdk_api_version must be >= 1".into()));
    }
    m.entry = canonicalize_bundle_path(&m.entry)?;
    if !m.capabilities.kv_local_quota_mb.is_finite() || m.capabilities.kv_local_quota_mb < 0.0 {
        return Err(ManifestError::Invalid("kv_local_quota_mb must be >= 0".into()));
    }
    for origin in &m.capabilities.network_allowlist {
        if !(origin.starts_with("https://") || origin.starts_with("wss://")) {
            return Err(ManifestError::Invalid(format!("Invalid network_allowlist origin: {origin}")));
        }
    }
    for origin in &m.capabilities.image_proxy_allowlist {
        if !origin.starts_with("https://") {
            return Err(ManifestError::Invalid(format!("Invalid image_proxy_allowlist origin: {origin}")));
        }
    }
    if let Some(assets) = &mut m.assets {
        if let Some(icon) = &assets.icon {
            assets.icon = Some(canonicalize_bundle_path(icon)?);
        }
        if let Some(preload) = &assets.preload {
            let mut out = Vec::with_capacity(preload.len());
            for p in preload {
                out.push(canonicalize_bundle_path(p)?);
            }
            assets.preload = Some(out);
        }
    }
    if let Some(int) = &mut m.integrity {
        if int.hash_algorithm != "sha256" {
            return Err(ManifestError::Invalid("integrity.hash_algorithm must be sha256".into()));
        }
        if let Some(w) = &int.wasm_compute {
            int.wasm_compute = Some(canonicalize_bundle_path(w)?);
        }
    }
    Ok(())
}

pub fn clamp_host_budgets(m: &CappManifest) -> EffectiveHostBudgets {
    let ceilings = match m.requested_tier {
        ResourceTier::Standard => STANDARD_CEILINGS,
        ResourceTier::Elevated => ELEVATED_CEILINGS,
    };
    let clamped_mb = m.capabilities.kv_local_quota_mb.min(ceilings.max_kv_mb as f64).max(0.0);
    EffectiveHostBudgets {
        ceilings,
        effective_kv_quota_bytes: (clamped_mb * 1024.0 * 1024.0) as usize,
    }
}
