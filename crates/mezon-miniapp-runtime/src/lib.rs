pub mod kv;
pub mod policy;
pub mod sandbox;
pub mod host;

pub use host::*;
pub use kv::*;
pub use policy::*;
pub use sandbox::*;

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    use mezon_miniapp_bundle::{
        generate_keypair, ManifestCapabilities, MiniAppManifest, ResourceTier, UiMode,
    };

    #[test]
    fn quickjs_interrupt_handler_and_memory_limit() {
        let sb = QuickJsSandbox::new(4 * 1024 * 1024, 30).unwrap();
        let err = sb.eval_script("while (true) {}").unwrap_err();
        assert!(matches!(err, SandboxError::Timeout(30)));

        // Memory limit stops allocation bomb
        let sb2 = QuickJsSandbox::new(2 * 1024 * 1024, 200).unwrap();
        let mem_err = sb2.eval_script("const a = []; for (let i = 0; i < 1000000; i++) a.push(new Uint8Array(4096));");
        assert!(mem_err.is_err());

        // Banned globals do not exist
        let sb3 = QuickJsSandbox::new(4 * 1024 * 1024, 200).unwrap();
        sb3.eval_script(
            "if (typeof window !== 'undefined' || typeof document !== 'undefined' || typeof fetch !== 'undefined') throw new Error('leaked');",
        )
        .unwrap();
    }

    #[test]
    fn encrypted_kv_sqlite_and_quota() {
        let kr = InMemoryKeyring::default();
        let kv = EncryptedKvStore::open_in_memory(&kr, "ai.mezon.test", "u1", 256).unwrap();
        kv.set("count", "42").unwrap();
        assert_eq!(kv.get("count").unwrap().as_deref(), Some("42"));
        assert!(kv.usage_bytes().unwrap() > 0);
        assert!(matches!(
            kv.set("huge", &"x".repeat(512)),
            Err(KvError::QuotaExceeded { .. })
        ));
    }

    #[test]
    fn ssrf_auth_jwt_and_gesture_guard() {
        let checker = NetPolicyChecker::new(vec!["https://api.example.com".into()]);
        assert!(checker
            .validate_target("https://api.example.com/v1", &[IpAddr::V4(Ipv4Addr::new(93, 184, 216, 34))])
            .is_ok());
        assert!(checker
            .validate_target("https://api.example.com/v1", &[IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))])
            .is_err());
        assert!(checker
            .validate_target("https://api.example.com/v1", &[IpAddr::V4(Ipv4Addr::new(169, 254, 169, 254))])
            .is_err());
        assert!(checker
            .validate_target("https://api.example.com/v1", &[IpAddr::V6(Ipv6Addr::LOCALHOST)])
            .is_err());
        assert!(checker
            .validate_target("https://evil.example.org/v1", &[IpAddr::V4(Ipv4Addr::new(93, 184, 216, 34))])
            .is_err());

        let kp = generate_keypair();
        let manifest = MiniAppManifest {
            id: "ai.mezon.auth-test".into(),
            version: "1.0.0".into(),
            version_code: 1,
            sdk_api_version: 1,
            min_host_version: "2.4.0".into(),
            ui_mode: UiMode::Retained,
            entry: "dist/logic.bundle.js".into(),
            requested_tier: ResourceTier::Standard,
            capabilities: ManifestCapabilities {
                kv_local_quota_mb: 1.0,
                auth_audiences: vec!["https://api.example.com".into()],
                network_allowlist: vec!["https://api.example.com".into()],
                image_proxy_allowlist: vec![],
                chat_card_post: true,
                sfu_audio_meter: false,
                payments: false,
            },
            assets: None,
            integrity: None,
        };
        let auth = AuthTokenBroker::new(&manifest, "user-1".into(), "chan-1".into(), kp.private_key_hex);
        let jwt = auth.mint_jwt("https://api.example.com").unwrap();
        let claims = verify_jwt_ed25519(&jwt, &kp.public_key_hex, "https://api.example.com").unwrap();
        assert_ne!(claims["sub"], "user-1");

        let chat = ChatGestureGuard::new(true);
        assert!(chat.consume_and_check(0).is_err());
        let tok = chat.mint_token();
        assert!(chat.consume_and_check(tok).is_ok());
        // Replay rejected
        assert!(chat.consume_and_check(tok).is_err());
    }
}
