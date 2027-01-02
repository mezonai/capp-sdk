use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::process::Command;

use mezon_capp_cli::commands::dev::{
    generate_mezon_web_app_data, start_dev_server, start_dev_server_with_config, DevServerConfig,
};
use mezon_capp_cli::commands::doctor::run_doctor;
use mezon_capp_cli::commands::init::{init_project, InitLanguage};
use mezon_capp_cli::commands::sign::verify_command;
use mezon_capp_cli::mza::{open_mza, OpenMzaOptions};
use tempfile::tempdir;

fn capp_bin() -> Command {
    Command::new(env!("CARGO_BIN_EXE_capp"))
}

fn encode_uleb(mut n: u32) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let mut b = (n & 0x7f) as u8;
        n >>= 7;
        if n != 0 {
            b |= 0x80;
        }
        out.push(b);
        if n == 0 {
            break;
        }
    }
    out
}

fn encode_name(s: &str) -> Vec<u8> {
    let mut out = encode_uleb(s.len() as u32);
    out.extend_from_slice(s.as_bytes());
    out
}

fn wasm_sec(id: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![id];
    out.extend_from_slice(&encode_uleb(body.len() as u32));
    out.extend_from_slice(body);
    out
}

fn http_get(url: &str) -> (String, String, Vec<u8>) {
    let rest = url.strip_prefix("http://").expect("http url");
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    let mut stream = TcpStream::connect(host_port).expect("connect to dev server");
    let req = format!("GET {path} HTTP/1.1\r\nHost: {host_port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).expect("write request");
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).expect("read response");

    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .expect("header terminator");
    let head = String::from_utf8_lossy(&raw[..split]).to_string();
    let status = head.lines().next().unwrap_or("").to_string();
    let body = raw[split + 4..].to_vec();
    (status, head, body)
}

fn run_ok(cmd: &mut Command) -> String {
    let out = cmd.output().expect("spawn capp binary");
    assert!(
        out.status.success(),
        "command failed ({:?})\nstdout:\n{}\nstderr:\n{}",
        out.status,
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).to_string()
}

#[test]
fn cli_rust_and_c_end_to_end() {
    let tmp = tempdir().unwrap();
    let rust_dir = tmp.path().join("my-rust-app");
    let c_dir = tmp.path().join("my-c-app");
    let dev_key = tmp.path().join("dev.key.json");
    let reg_key = tmp.path().join("reg.key.json");

    // 1. Rust Wasm flow via binary
    run_ok(capp_bin().args([
        "init",
        rust_dir.to_str().unwrap(),
        "--id",
        "ai.mezon.cli-demo",
        "--lang",
        "rust",
    ]));
    assert!(rust_dir.join("Cargo.toml").is_file());
    assert!(rust_dir.join("src/lib.rs").is_file());
    assert!(rust_dir.join(".gitignore").is_file());

    run_ok(capp_bin().args(["build", rust_dir.to_str().unwrap()]));
    let mza_path = rust_dir.join("dist/ai.mezon.cli-demo.mza");
    let wasm_path = rust_dir.join("dist/app.wasm");
    assert!(mza_path.is_file());
    assert!(wasm_path.is_file());

    run_ok(capp_bin().args(["keygen", "--out", dev_key.to_str().unwrap()]));
    run_ok(capp_bin().args(["keygen", "--out", reg_key.to_str().unwrap()]));

    let signed_mza = rust_dir.join("dist/ai.mezon.cli-demo.signed.mza");
    run_ok(capp_bin().args([
        "sign",
        mza_path.to_str().unwrap(),
        "--dev-key",
        dev_key.to_str().unwrap(),
        "--registry-key",
        reg_key.to_str().unwrap(),
        "--out",
        signed_mza.to_str().unwrap(),
    ]));

    let verify_out = run_ok(capp_bin().args([
        "verify",
        signed_mza.to_str().unwrap(),
        "--dev-key",
        dev_key.to_str().unwrap(),
        "--registry-key",
        reg_key.to_str().unwrap(),
    ]));
    assert!(verify_out.contains("ai.mezon.cli-demo"));
    assert!(verify_out.contains("\"developer_verified\": true"));
    assert!(verify_out.contains("\"registry_verified\": true"));

    // Verify public hex string also works
    let dev_json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&dev_key).unwrap()).unwrap();
    let dev_pub_hex = dev_json["publicKeyHex"].as_str().unwrap();
    let report = verify_command(&signed_mza, Some(dev_pub_hex), None, false).unwrap();
    assert!(report.developer_verified);
    assert!(!report.registry_verified);

    // Tampered .mza must fail verify
    let mut tampered = fs::read(&signed_mza).unwrap();
    let last_payload_idx = tampered.len() - 210;
    tampered[last_payload_idx] ^= 0xff;
    let tampered_path = tmp.path().join("tampered.mza");
    fs::write(&tampered_path, tampered).unwrap();
    let bad_verify = capp_bin()
        .args([
            "verify",
            tampered_path.to_str().unwrap(),
            "--dev-key",
            dev_key.to_str().unwrap(),
            "--registry-key",
            reg_key.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(!bad_verify.status.success());

    // Doctor passes
    run_ok(capp_bin().args(["doctor", rust_dir.to_str().unwrap()]));

    // Dual-origin dev server HTTP checks
    let dev = start_dev_server(&rust_dir, 0, 0).unwrap();
    assert_ne!(dev.host_url, dev.sandbox_url);

    let (sb_status, sb_headers, _) = http_get(&dev.sandbox_url);
    assert!(sb_status.contains("200 OK"), "{sb_status}");
    let sb_lower = sb_headers.to_ascii_lowercase();
    assert!(sb_lower.contains("connect-src 'none'"), "{sb_headers}");
    assert!(sb_lower.contains("'wasm-unsafe-eval'"), "{sb_headers}");

    let (sbjs_status, sbjs_headers, sbjs_body) = http_get(&format!("{}/sandbox.js", dev.sandbox_url));
    assert!(sbjs_status.contains("200 OK"), "{sbjs_status}");
    assert!(sbjs_headers.to_ascii_lowercase().contains("application/javascript"));
    let sbjs_text = String::from_utf8_lossy(&sbjs_body);
    assert!(sbjs_text.contains("validateAndClampWasmBinary"));
    assert!(sbjs_text.contains("mezon:sandbox-ready"));

    let (idx_status, idx_headers, idx_body) = http_get(&dev.host_url);
    assert!(idx_status.contains("200 OK"), "{idx_status}");
    assert!(idx_headers.to_ascii_lowercase().contains("text/html"));
    assert!(String::from_utf8_lossy(&idx_body).contains("/emulator.js"));

    let (emu_status, emu_headers, emu_body) = http_get(&format!("{}/emulator.js", dev.host_url));
    assert!(emu_status.contains("200 OK"), "{emu_status}");
    assert!(emu_headers.to_ascii_lowercase().contains("application/javascript"));
    assert!(emu_body.len() > 1000);

    let (man_status, man_headers, man_body) = http_get(&format!("{}/manifest.json", dev.host_url));
    assert!(man_status.contains("200 OK"), "{man_status}");
    assert!(man_headers.to_ascii_lowercase().contains("application/json"));
    assert!(String::from_utf8_lossy(&man_body).contains("ai.mezon.cli-demo"));

    let (icon_status, icon_headers, icon_body) = http_get(&format!("{}/assets/icon.png", dev.host_url));
    assert!(icon_status.contains("200 OK"), "{icon_status}");
    assert!(icon_headers.to_ascii_lowercase().contains("image/png"));
    assert_eq!(&icon_body[..4], b"\x89PNG");

    let (trav1_status, _, _) = http_get(&format!("{}/assets/../mezon.app.json", dev.host_url));
    assert!(
        trav1_status.contains("400") || trav1_status.contains("404"),
        "expected traversal rejection, got {trav1_status}"
    );
    let (trav2_status, _, _) = http_get(&format!("{}/assets/%2e%2e/mezon.app.json", dev.host_url));
    assert!(
        trav2_status.contains("400"),
        "expected encoded traversal 400, got {trav2_status}"
    );

    let (wv_status, _, _) = http_get(&format!("{}/webview", dev.host_url));
    assert!(wv_status.contains("404"), "expected /webview 404 on retained app, got {wv_status}");

    let (mza_status, mza_headers, mza_body) = http_get(&format!("{}/app.mza", dev.host_url));
    assert!(mza_status.contains("200 OK"), "{mza_status}");
    let mza_lower = mza_headers.to_ascii_lowercase();
    assert!(mza_lower.contains("application/vnd.mezon.capp"), "{mza_headers}");
    assert!(mza_lower.contains("access-control-allow-origin: *"), "{mza_headers}");
    assert_eq!(&mza_body[..4], b"MZA1");

    let (wasm_status, wasm_headers, wasm_body) = http_get(&format!("{}/app.wasm", dev.host_url));
    assert!(wasm_status.contains("200 OK"), "{wasm_status}");
    assert!(wasm_headers.to_ascii_lowercase().contains("application/wasm"));
    assert_eq!(&wasm_body[..4], b"\0asm");

    dev.close();

    // Direct .mza emulator launch
    let mza_dev = start_dev_server(&signed_mza, 0, 0).unwrap();
    let (m_idx_status, _, m_idx_body) = http_get(&mza_dev.host_url);
    assert!(m_idx_status.contains("200 OK"), "{m_idx_status}");
    assert!(String::from_utf8_lossy(&m_idx_body).contains("/emulator.js"));
    let (m_wasm_status, _, m_wasm_body) = http_get(&format!("{}/app.wasm", mza_dev.host_url));
    assert!(m_wasm_status.contains("200 OK"), "{m_wasm_status}");
    assert_eq!(&m_wasm_body[..4], b"\0asm");
    let (m_icon_status, m_icon_headers, m_icon_body) =
        http_get(&format!("{}/assets/icon.png", mza_dev.host_url));
    assert!(m_icon_status.contains("200 OK"), "{m_icon_status}");
    assert!(m_icon_headers.to_ascii_lowercase().contains("image/png"));
    assert_eq!(&m_icon_body[..4], b"\x89PNG");
    let (m_trav_status, _, _) = http_get(&format!("{}/assets/%2e%2e/mezon.app.json", mza_dev.host_url));
    assert!(m_trav_status.contains("400"), "{m_trav_status}");
    mza_dev.close();

    // 2. Freestanding C Wasm flow (using embedded mezon_capp.h outside monorepo)
    run_ok(capp_bin().args([
        "init",
        c_dir.to_str().unwrap(),
        "--id",
        "ai.mezon.cli-c-demo",
        "--lang",
        "c",
    ]));
    assert!(c_dir.join("src/app.c").is_file());
    run_ok(capp_bin().args(["build", c_dir.to_str().unwrap()]));
    run_ok(capp_bin().args(["doctor", c_dir.to_str().unwrap()]));
    let c_mza = c_dir.join("dist/ai.mezon.cli-c-demo.mza");
    run_ok(capp_bin().args(["verify", c_mza.to_str().unwrap(), "--allow-unsigned"]));
}

#[test]
fn cli_doctor_and_build_enforce_wasm_rules_compute_webview_video_and_js_rejection() {
    let tmp = tempdir().unwrap();
    let bad_wasm_dir = tmp.path().join("bad-wasm-app");
    let webview_dir = tmp.path().join("webview-stage-app");
    let video_dir = tmp.path().join("video-app");
    let js_dir = tmp.path().join("legacy-js-app");

    // 1. Forbidden non-"mezon" import and missing exports
    init_project(&bad_wasm_dir, "ai.mezon.bad-wasm", InitLanguage::C).unwrap();
    let mut bad_entry = vec![0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    bad_entry.extend_from_slice(&wasm_sec(1, &[1, 0x60, 0, 0]));
    let mut imp_body = vec![1];
    imp_body.extend_from_slice(&encode_name("wasi_snapshot_preview1"));
    imp_body.extend_from_slice(&encode_name("fd_write"));
    imp_body.push(0);
    imp_body.push(0);
    bad_entry.extend_from_slice(&wasm_sec(2, &imp_body));

    fs::create_dir_all(bad_wasm_dir.join("dist")).unwrap();
    fs::write(bad_wasm_dir.join("dist/app.wasm"), &bad_entry).unwrap();
    let report = run_doctor(&bad_wasm_dir);
    assert!(!report.ok);
    assert!(report.findings.iter().any(|f| f.code == "BANNED_WASM_IMPORT"));
    assert!(report.findings.iter().any(|f| f.code == "MISSING_WASM_EXPORT"));

    // 2. Oversized initial Wasm memory (> 512 pages for standard 32 MiB tier)
    let mut big_mem = vec![0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    let mut mem_body = vec![1, 0];
    mem_body.extend_from_slice(&encode_uleb(600));
    big_mem.extend_from_slice(&wasm_sec(5, &mem_body));
    fs::write(bad_wasm_dir.join("dist/app.wasm"), &big_mem).unwrap();
    let big_mem_report = run_doctor(&bad_wasm_dir);
    assert!(big_mem_report
        .findings
        .iter()
        .any(|f| f.code == "OVERSIZED_WASM_MEMORY"));

    // 3. wasm_compute validation (bad magic, non-zero import, valid zero-import)
    let manifest_path = bad_wasm_dir.join("mezon.app.json");
    let mut m_json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&manifest_path).unwrap()).unwrap();
    m_json["integrity"] = serde_json::json!({
        "hash_algorithm": "sha256",
        "wasm_compute": "dist/sim.wasm"
    });
    fs::write(&manifest_path, serde_json::to_string_pretty(&m_json).unwrap()).unwrap();

    fs::write(bad_wasm_dir.join("dist/sim.wasm"), [1, 2, 3, 4]).unwrap();
    assert!(run_doctor(&bad_wasm_dir)
        .findings
        .iter()
        .any(|f| f.code == "INVALID_WASM_MAGIC"));

    fs::write(bad_wasm_dir.join("dist/sim.wasm"), &bad_entry).unwrap();
    assert!(run_doctor(&bad_wasm_dir)
        .findings
        .iter()
        .any(|f| f.code == "BANNED_COMPUTE_WASM_IMPORT"));

    let valid_compute = [0x00u8, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    fs::write(bad_wasm_dir.join("dist/sim.wasm"), valid_compute).unwrap();
    fs::remove_file(bad_wasm_dir.join("dist/app.wasm")).unwrap();
    assert!(run_doctor(&bad_wasm_dir).ok);

    run_ok(capp_bin().args(["build", bad_wasm_dir.to_str().unwrap()]));
    let built_bytes = fs::read(bad_wasm_dir.join("dist/ai.mezon.bad-wasm.mza")).unwrap();
    let reader = open_mza(
        &built_bytes,
        &OpenMzaOptions {
            require_developer_sig: false,
            require_registry_sig: false,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(reader.read_file("dist/sim.wasm").unwrap(), valid_compute);

    // 4. WebView ui_mode and HTML entry are rejected by doctor & build
    fs::create_dir_all(webview_dir.join("dist")).unwrap();
    fs::create_dir_all(webview_dir.join("src")).unwrap();
    fs::write(
        webview_dir.join("mezon.app.json"),
        serde_json::to_string_pretty(&serde_json::json!({
            "id": "ai.mezon.webview-stage-demo",
            "version": "1.0.0",
            "version_code": 1,
            "sdk_api_version": 1,
            "min_host_version": "2.4.0",
            "ui_mode": "webview",
            "entry": "dist/index.html",
            "requested_tier": "standard",
            "capabilities": {
                "kv_local_quota_mb": 4,
                "auth_audiences": [],
                "network_allowlist": [],
                "image_proxy_allowlist": [],
                "chat_card_post": false,
                "sfu_audio_meter": false,
                "payments": false
            },
            "webview": {
                "presentation": "stage",
                "webgl": true,
                "webgpu": false,
                "preferred_aspect_ratio": "16:9"
            }
        }))
        .unwrap(),
    )
    .unwrap();
    fs::write(
        webview_dir.join("dist/index.html"),
        r#"<!doctype html><html><body><canvas id="game"></canvas></body></html>"#,
    )
    .unwrap();
    let wv_report = run_doctor(&webview_dir);
    assert!(!wv_report.ok);
    assert!(wv_report
        .findings
        .iter()
        .any(|f| f.code == "INVALID_MANIFEST"));
    let wv_build = capp_bin()
        .args(["build", webview_dir.to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!wv_build.status.success());

    // 5. Retained .js entry is rejected by doctor & build
    init_project(&js_dir, "ai.mezon.legacy-js", InitLanguage::C).unwrap();
    let js_manifest = js_dir.join("mezon.app.json");
    let mut jm: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&js_manifest).unwrap()).unwrap();
    jm["entry"] = serde_json::json!("dist/logic.bundle.js");
    fs::write(&js_manifest, serde_json::to_string_pretty(&jm).unwrap()).unwrap();
    assert!(!run_doctor(&js_dir).ok);
    assert!(run_doctor(&js_dir)
        .findings
        .iter()
        .any(|f| f.code == "INVALID_MANIFEST"));
    let bad_build = capp_bin()
        .args(["build", Path::new(&js_dir).to_str().unwrap()])
        .output()
        .unwrap();
    assert!(!bad_build.status.success());

    // 6. VideoTile capability check in C source
    init_project(&video_dir, "ai.mezon.video-demo", InitLanguage::C).unwrap();
    fs::write(
        video_dir.join("src/app.c"),
        "#include \"mezon_capp.h\"\nvoid f(MzaCommit *c){ mza_create_node(c, 1, MZA_NODE_VIDEO_TILE, 0, 0); }\n",
    )
    .unwrap();
    let video_report = run_doctor(&video_dir);
    assert!(!video_report.ok);
    assert!(video_report
        .findings
        .iter()
        .any(|f| f.code == "MISSING_SFU_REMOTE_VIDEO_CAP"));

    // 7. Section 8 (start section) flagged by doctor
    let start_dir = tmp.path().join("start-sec-app");
    init_project(&start_dir, "ai.mezon.start-sec", InitLanguage::C).unwrap();
    let mut start_wasm = vec![0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    start_wasm.extend_from_slice(&wasm_sec(1, &[1, 0x60, 0, 0]));
    start_wasm.extend_from_slice(&wasm_sec(3, &[1, 0]));
    start_wasm.extend_from_slice(&wasm_sec(8, &[0]));
    start_wasm.extend_from_slice(&wasm_sec(10, &[1, 2, 0, 0x0b]));
    fs::create_dir_all(start_dir.join("dist")).unwrap();
    fs::write(start_dir.join("dist/app.wasm"), &start_wasm).unwrap();
    let start_report = run_doctor(&start_dir);
    assert!(!start_report.ok);
    assert!(start_report
        .findings
        .iter()
        .any(|f| f.code == "BANNED_WASM_START_SECTION"));
}

#[test]
fn cli_dev_server_host_session_signing_and_override() {
    let tmp = tempdir().unwrap();
    let app_dir = tmp.path().join("auth-emu-app");
    init_project(&app_dir, "ai.mezon.auth-emu", InitLanguage::Rust).unwrap();

    // 1. Deterministic GenerateHashChannelApps vector check
    let sample_wad = generate_mezon_web_app_data(
        "test-secret-token",
        "nguyentran",
        "nguyentran",
        "Nguyen Tran",
        Some(1_700_000_000),
        Some("q_fixed"),
    );
    assert!(sample_wad.starts_with("query_id=q_fixed&user="));
    assert!(sample_wad.contains("&auth_date=1700000000&signature="));
    assert!(sample_wad.contains("&hash="));
    assert!(!sample_wad.contains("test-secret-token"));

    // 2. Server with app_token signs fresh assertions without CORS * or leaking secret
    let srv_signed = start_dev_server_with_config(
        &app_dir,
        0,
        0,
        DevServerConfig {
            app_token: Some("super-secret-app-token".to_owned()),
            web_app_data: None,
            default_user_id: Some("nguyentran".to_owned()),
        },
    )
    .unwrap();
    let (status, head, body) = http_get(&format!(
        "{}/api/host-session?displayName=Nguyen%20Tran",
        srv_signed.host_url
    ));
    assert_eq!(status, "HTTP/1.1 200 OK");
    let head_low = head.to_ascii_lowercase();
    assert!(head_low.contains("cache-control: no-store"));
    assert!(!head_low.contains("access-control-allow-origin"));
    let body_str = String::from_utf8(body).unwrap();
    assert!(!body_str.contains("super-secret-app-token"));
    let val: serde_json::Value = serde_json::from_str(&body_str).unwrap();
    assert_eq!(val["signed"], true);
    assert_eq!(val["mode"], "signed_app_token");
    assert_eq!(val["user"]["id"], "nguyentran");
    assert_eq!(val["user"]["displayName"], "Nguyen Tran");
    assert!(val["webAppData"].as_str().unwrap().contains("&hash="));

    // Reject DNS-rebinding Host header and cross-site Sec-Fetch-Site on /api/host-session
    let send_raw = |host_hdr: &str, extra: &str| -> String {
        let addr = srv_signed.host_url.strip_prefix("http://").unwrap();
        let mut s = TcpStream::connect(addr).unwrap();
        let req = format!(
            "GET /api/host-session HTTP/1.1\r\nHost: {host_hdr}\r\n{extra}Connection: close\r\n\r\n"
        );
        s.write_all(req.as_bytes()).unwrap();
        let mut raw = Vec::new();
        s.read_to_end(&mut raw).unwrap();
        String::from_utf8_lossy(&raw).lines().next().unwrap_or("").to_owned()
    };
    let port_str = srv_signed.host_url.rsplit(':').next().unwrap();
    assert_eq!(
        send_raw(&format!("evil.rebind.example:{port_str}"), ""),
        "HTTP/1.1 403 Forbidden"
    );
    assert_eq!(
        send_raw(&format!("127.0.0.1:{port_str}"), "Sec-Fetch-Site: cross-site\r\n"),
        "HTTP/1.1 403 Forbidden"
    );
    assert_eq!(
        send_raw(&format!("127.0.0.1:{port_str}"), "Origin: https://evil.example\r\n"),
        "HTTP/1.1 403 Forbidden"
    );
    drop(srv_signed);

    // 3. Server with static web_app_data returns exact raw assertion
    let srv_static = start_dev_server_with_config(
        &app_dir,
        0,
        0,
        DevServerConfig {
            app_token: None,
            web_app_data: Some(sample_wad.clone()),
            default_user_id: None,
        },
    )
    .unwrap();
    let (status2, head2, body2) = http_get(&format!("{}/api/host-session", srv_static.host_url));
    assert_eq!(status2, "HTTP/1.1 200 OK");
    assert!(!head2.to_ascii_lowercase().contains("access-control-allow-origin"));
    let val2: serde_json::Value = serde_json::from_slice(&body2).unwrap();
    assert_eq!(val2["signed"], true);
    assert_eq!(val2["mode"], "static_web_app_data");
    assert_eq!(val2["webAppData"], sample_wad);
    assert_eq!(val2["user"]["id"], "nguyentran");
    drop(srv_static);

    // 4. Default server reports unsigned mock
    let srv_mock = start_dev_server(&app_dir, 0, 0).unwrap();
    let (status3, _, body3) = http_get(&format!("{}/api/host-session", srv_mock.host_url));
    assert_eq!(status3, "HTTP/1.1 200 OK");
    let val3: serde_json::Value = serde_json::from_slice(&body3).unwrap();
    assert_eq!(val3["signed"], false);
    assert_eq!(val3["mode"], "mock");
    drop(srv_mock);
}

#[test]
fn cli_standalone_init_embeds_rust_and_c_sdks() {
    let tmp = tempdir().unwrap();
    let rust_dir = tmp.path().join("standalone-rust");
    let c_dir = tmp.path().join("standalone-c");

    // Rust standalone init embeds .mezon/sdk and builds + passes doctor cleanly
    run_ok(capp_bin().args([
        "init",
        rust_dir.to_str().unwrap(),
        "--id",
        "ai.mezon.standalone-rust",
        "--lang",
        "rust",
        "--standalone",
    ]));
    assert!(rust_dir.join(".mezon/sdk/Cargo.toml").is_file());
    assert!(rust_dir.join(".mezon/sdk/src/lib.rs").is_file());
    assert!(rust_dir.join(".mezon/sdk/src/wire.rs").is_file());
    assert!(rust_dir.join(".mezon/sdk/src/caps.rs").is_file());
    let cargo_toml = fs::read_to_string(rust_dir.join("Cargo.toml")).unwrap();
    assert!(cargo_toml.contains(r#"mezon-capp-sdk = { path = ".mezon/sdk" }"#));
    assert!(!cargo_toml.contains("sdks/rust/mezon-capp-sdk"));
    run_ok(capp_bin().args(["build", rust_dir.to_str().unwrap()]));
    run_ok(capp_bin().args(["doctor", rust_dir.to_str().unwrap()]));

    // C standalone init embeds include/mezon_capp.h and builds + passes doctor cleanly
    run_ok(capp_bin().args([
        "init",
        c_dir.to_str().unwrap(),
        "--id",
        "ai.mezon.standalone-c",
        "--lang",
        "c",
        "--standalone",
    ]));
    assert!(c_dir.join("include/mezon_capp.h").is_file());
    run_ok(capp_bin().args(["build", c_dir.to_str().unwrap()]));
    run_ok(capp_bin().args(["doctor", c_dir.to_str().unwrap()]));
}
