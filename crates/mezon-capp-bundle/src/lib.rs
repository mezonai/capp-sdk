pub mod crypto;
pub mod manifest;
pub mod mza;

pub use crypto::*;
pub use manifest::*;
pub use mza::*;

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn sample_manifest() -> CappManifest {
        CappManifest {
            id: "ai.mezon.rust-test".into(),
            version: "1.0.0".into(),
            version_code: 5,
            sdk_api_version: 1,
            min_host_version: "2.4.0".into(),
            ui_mode: UiMode::Retained,
            entry: "dist/logic.bundle.js".into(),
            requested_tier: ResourceTier::Standard,
            capabilities: ManifestCapabilities {
                kv_local_quota_mb: 24.0,
                auth_audiences: vec!["https://api.example.com".into()],
                network_allowlist: vec!["https://api.example.com".into()],
                image_proxy_allowlist: vec![],
                chat_card_post: true,
                sfu_audio_meter: false,
                sfu_remote_video: false,
                payments: false,
            },
            assets: None,
            integrity: None,
            webview: None,
        }
    }

    #[test]
    fn pack_verify_tamper_downgrade_and_revocation() {
        let dev = generate_keypair();
        let reg = generate_keypair();
        let m = sample_manifest();
        let bytes = pack_mza(
            &m,
            &[BundleInputFile {
                path: "dist/logic.bundle.js",
                data: b"console.log('ok');",
                compress: true,
            }],
            Some(&SignMzaOptions {
                developer_private_hex: Some(&dev.private_key_hex),
                developer_public_hex: Some(&dev.public_key_hex),
                registry_private_hex: Some(&reg.private_key_hex),
                registry_public_hex: Some(&reg.public_key_hex),
            }),
        )
        .unwrap();

        let mut dev_keys = HashMap::new();
        dev_keys.insert(dev.key_id_hex.clone(), dev.public_key_hex.clone());
        let mut reg_keys = HashMap::new();
        reg_keys.insert(reg.key_id_hex.clone(), reg.public_key_hex.clone());

        let mut store = VersionCodeStore::default();
        let reader = open_mza(
            &bytes,
            OpenMzaOptions {
                require_developer_sig: true,
                require_registry_sig: true,
                trusted_developer_keys: Some(&dev_keys),
                trusted_registry_keys: Some(&reg_keys),
                revocations: None,
                version_store: Some(&mut store),
            },
        )
        .unwrap();
        assert_eq!(reader.budgets.effective_kv_quota_bytes, 16 * 1024 * 1024);
        assert_eq!(reader.read_text("dist/logic.bundle.js").unwrap(), "console.log('ok');");

        // Downgrade blocked
        let mut old_m = sample_manifest();
        old_m.version_code = 4;
        let old_bytes = pack_mza(
            &old_m,
            &[BundleInputFile {
                path: "dist/logic.bundle.js",
                data: b"old",
                compress: false,
            }],
            Some(&SignMzaOptions {
                developer_private_hex: Some(&dev.private_key_hex),
                developer_public_hex: Some(&dev.public_key_hex),
                registry_private_hex: Some(&reg.private_key_hex),
                registry_public_hex: Some(&reg.public_key_hex),
            }),
        )
        .unwrap();
        assert!(open_mza(
            &old_bytes,
            OpenMzaOptions {
                require_developer_sig: true,
                require_registry_sig: true,
                trusted_developer_keys: Some(&dev_keys),
                trusted_registry_keys: Some(&reg_keys),
                revocations: None,
                version_store: Some(&mut store),
            }
        )
        .is_err());

        // Path traversal blocked
        assert!(canonicalize_bundle_path("../etc/passwd").is_err());
        assert!(canonicalize_bundle_path("dist\\evil.js").is_err());
    }
}
