pub mod kv;
pub mod policy;
pub mod sandbox;
pub mod host;
pub mod wasm;

pub use host::*;
pub use kv::*;
pub use policy::*;
pub use sandbox::*;
pub use wasm::*;

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    use mezon_capp_bundle::{
        generate_keypair, ManifestCapabilities, CappManifest, ResourceTier, UiMode,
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
        let manifest = CappManifest {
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
            webview: None,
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

    fn tiny_wasm_module() -> Vec<u8> {
        let mut out = vec![0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
        let push_leb = |buf: &mut Vec<u8>, mut n: usize| loop {
            let mut b = (n & 0x7f) as u8;
            n >>= 7;
            if n > 0 {
                b |= 0x80;
            }
            buf.push(b);
            if n == 0 {
                break;
            }
        };
        let sec = |buf: &mut Vec<u8>, id: u8, body: &[u8]| {
            buf.push(id);
            push_leb(buf, body.len());
            buf.extend_from_slice(body);
        };
        let str_bytes = |s: &str| {
            let mut v = vec![s.len() as u8];
            v.extend_from_slice(s.as_bytes());
            v
        };

        // Type 0: (i32)->(i32), Type 1: (i32,i32,i32,i32)->(i32)
        sec(
            &mut out,
            1,
            &[2, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f],
        );
        // Functions: alloc(0), transform_xor(1), spin(1)
        sec(&mut out, 3, &[3, 0, 1, 1]);
        // Memory: 1 page
        sec(&mut out, 5, &[1, 0, 1]);
        // Global 0: mutable i32 = 1024
        sec(&mut out, 6, &[1, 0x7f, 1, 0x41, 0x80, 0x08, 0x0b]);
        // Exports
        let mut exp = vec![4u8];
        exp.extend(str_bytes("memory"));
        exp.extend([0x02, 0]);
        exp.extend(str_bytes("alloc"));
        exp.extend([0x00, 0]);
        exp.extend(str_bytes("transform_xor"));
        exp.extend([0x00, 1]);
        exp.extend(str_bytes("spin"));
        exp.extend([0x00, 2]);
        sec(&mut out, 7, &exp);

        let alloc_body = [0x00, 0x23, 0x00, 0x23, 0x00, 0x20, 0x00, 0x6a, 0x24, 0x00, 0x0b];
        let xor_body = [
            0x01, 0x01, 0x7f, 0x02, 0x40, 0x03, 0x40, 0x20, 0x04, 0x20, 0x01, 0x4f, 0x0d, 0x01,
            0x20, 0x02, 0x20, 0x04, 0x6a, 0x20, 0x00, 0x20, 0x04, 0x6a, 0x2d, 0x00, 0x00, 0x41,
            0x2a, 0x73, 0x3a, 0x00, 0x00, 0x20, 0x04, 0x41, 0x01, 0x6a, 0x21, 0x04, 0x0c, 0x00,
            0x0b, 0x0b, 0x20, 0x01, 0x0b,
        ];
        let spin_body = [0x00, 0x03, 0x40, 0x0c, 0x00, 0x0b, 0x41, 0x00, 0x0b];
        let mut code = vec![3u8];
        for body in [&alloc_body[..], &xor_body[..], &spin_body[..]] {
            push_leb(&mut code, body.len());
            code.extend_from_slice(body);
        }
        sec(&mut out, 10, &code);
        out
    }

    #[test]
    fn wasmi_compute_fuel_and_policy_guards() {
        let engine = WasmComputeEngine::new_lazy(tiny_wasm_module(), 1024 * 1024, 50_000);
        assert!(!engine.is_loaded());
        let out = engine.invoke("transform_xor", &[5, 6, 7]).unwrap();
        assert!(engine.is_loaded());
        assert_eq!(out, vec![5 ^ 0x2a, 6 ^ 0x2a, 7 ^ 0x2a]);

        // Infinite Wasm loop halts cleanly with FuelExhausted
        let err = engine.invoke("spin", &[]).unwrap_err();
        assert!(matches!(err, WasmError::FuelExhausted));

        // Payments store compliance (Android/iOS) + idempotency
        let pay_guard = PaymentsPolicyGuard::new(true, HostPlatformKind::Android);
        assert!(pay_guard
            .authorize_purchase(
                1,
                "pro",
                499,
                PaymentKind::DigitalGood,
                Some(PaymentProvider::MezonWebCheckout),
                "k1",
                true,
            )
            .is_err());
        let (prov, tx1, cached1) = pay_guard
            .authorize_purchase(
                1,
                "pro",
                499,
                PaymentKind::DigitalGood,
                None,
                "k1",
                true,
            )
            .unwrap();
        assert_eq!(prov, PaymentProvider::GooglePlayBilling);
        assert!(!cached1);
        let (_, tx2, cached2) = pay_guard
            .authorize_purchase(1, "pro", 499, PaymentKind::DigitalGood, None, "k1", true)
            .unwrap();
        assert!(cached2);
        assert_eq!(tx1, tx2);

        // WebView stage inline ban & single-active limit
        let game_manifest = CappManifest {
            id: "ai.mezon.stage-game".into(),
            version: "1.0.0".into(),
            version_code: 1,
            sdk_api_version: 1,
            min_host_version: "2.4.0".into(),
            ui_mode: UiMode::Webview,
            entry: "index.html".into(),
            requested_tier: ResourceTier::Standard,
            capabilities: ManifestCapabilities {
                kv_local_quota_mb: 1.0,
                auth_audiences: vec![],
                network_allowlist: vec![],
                image_proxy_allowlist: vec![],
                chat_card_post: false,
                sfu_audio_meter: true,
                payments: true,
            },
            assets: None,
            integrity: None,
            webview: Some(mezon_capp_bundle::ManifestWebView {
                presentation: mezon_capp_bundle::WebViewPresentation::Stage,
                webgl: true,
                webgpu: false,
                preferred_aspect_ratio: None,
            }),
        };
        let stage_guard = WebViewStageGuard::default();
        assert!(stage_guard
            .open_stage(&game_manifest, "i1", WebViewPlacement::Inline)
            .is_err());
        assert!(stage_guard
            .open_stage(&game_manifest, "i1", WebViewPlacement::Stage)
            .is_ok());
        assert!(stage_guard
            .open_stage(&game_manifest, "i2", WebViewPlacement::Modal)
            .is_err());
        stage_guard.close_stage("i1");
        assert!(stage_guard
            .open_stage(&game_manifest, "i2", WebViewPlacement::Modal)
            .is_ok());
    }
}
