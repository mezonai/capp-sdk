use std::collections::HashMap;
use std::env;
use std::fs;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use mezon_capp_layout::LayoutDir;
use mezon_capp_runtime::{
    CappHost, HostLaunchConfig, RemoteVideoTrack, RemoteVideoTrackSource,
    RemoteVideoTracksSnapshot,
};
use mezon_capp_wire::{node_kind, prop_id, TlvValue};
use serde_json::{json, Value};

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() == 3 && args[1] == "--verify-surface2d-b64" {
        let bytes = STANDARD
            .decode(&args[2])
            .expect("Failed to decode base64 surface2d packet");
        let frame = mezon_capp_wire::decode_surface2d_frame(&bytes)
            .expect("decode_surface2d_frame failed");
        let reencoded = mezon_capp_wire::encode_surface2d_frame(&frame)
            .expect("encode_surface2d_frame failed");
        println!(
            "{}",
            json!({
                "node_id": frame.node_id,
                "frame_seq": frame.frame_seq,
                "command_count": frame.commands.len(),
                "reencoded_b64": STANDARD.encode(&reencoded),
            })
        );
        return;
    }

    if args.len() == 3 && args[1] == "--verify-remote-video" {
        let mza_bytes = fs::read(&args[2]).expect("Failed to read remote video .mza bundle");
        let mut host = CappHost::from_mza_bytes(
            &mza_bytes,
            HostLaunchConfig {
                instance_id: "conf-video-1",
                user_id: "user-nguyen",
                display_name: "Nguyen",
                channel_id: "chan-call",
                viewport_width: 480.0,
                viewport_height: 700.0,
                require_developer_sig: false,
                require_registry_sig: false,
                trusted_developer_keys: None,
                trusted_registry_keys: None,
                revocations: None,
                auth_private_key_hex: None,
                auth_public_key_hex: None,
            },
            None,
            None,
        )
        .expect("CappHost failed to load remote video .mza");

        host.set_remote_video_tracks(RemoteVideoTracksSnapshot {
            call_active: true,
            tracks: vec![RemoteVideoTrack {
                track_id: "track-cam-1".into(),
                participant_scoped_id: "peer-1".into(),
                display_name: "Opponent".into(),
                source: RemoteVideoTrackSource::Camera,
                enabled: true,
                muted: false,
                width: Some(1280),
                height: Some(720),
                is_speaking: Some(false),
            }],
        })
        .expect("set_remote_video_tracks active failed");
        let bindings_active = host.active_video_tile_bindings();

        host.set_remote_video_tracks(RemoteVideoTracksSnapshot {
            call_active: true,
            tracks: vec![RemoteVideoTrack {
                track_id: "track-cam-1".into(),
                participant_scoped_id: "peer-1".into(),
                display_name: "Opponent".into(),
                source: RemoteVideoTrackSource::Camera,
                enabled: false,
                muted: false,
                width: None,
                height: None,
                is_speaking: None,
            }],
        })
        .expect("set_remote_video_tracks disabled failed");
        let bindings_disabled = host.active_video_tile_bindings();

        let commits_b64: Vec<String> = host
            .applied_commits
            .iter()
            .map(|c| STANDARD.encode(c))
            .collect();

        println!(
            "{}",
            json!({
                "manifest_id": host.manifest.id,
                "commit_seq": host.view_model.tree.commit_seq(),
                "node_count": host.view_model.tree.node_count(),
                "bindings_active": bindings_active,
                "bindings_disabled": bindings_disabled,
                "commits_b64": commits_b64,
            })
        );
        return;
    }

    if args.len() < 3 {
        eprintln!("Usage: conformance_runner <mza_path> <keys_json_path>");
        std::process::exit(1);
    }

    let mza_bytes = fs::read(&args[1]).expect("Failed to read .mza bundle");
    let keys_val: Value =
        serde_json::from_slice(&fs::read(&args[2]).expect("Failed to read keys.json"))
            .expect("Invalid keys JSON");

    let mut dev_keys = HashMap::new();
    let mut reg_keys = HashMap::new();
    if let Some(d) = keys_val.get("developer").and_then(|v| v.as_object()) {
        for (k, v) in d {
            if let Some(s) = v.as_str() {
                dev_keys.insert(k.clone(), s.to_owned());
            }
        }
    }
    if let Some(r) = keys_val.get("registry").and_then(|v| v.as_object()) {
        for (k, v) in r {
            if let Some(s) = v.as_str() {
                reg_keys.insert(k.clone(), s.to_owned());
            }
        }
    }

    let mut host = CappHost::from_mza_bytes(
        &mza_bytes,
        HostLaunchConfig {
            instance_id: "conf-inst-1",
            user_id: "user-nguyen",
            display_name: "Nguyen",
            channel_id: "chan-general",
            viewport_width: 480.0,
            viewport_height: 700.0,
            require_developer_sig: true,
            require_registry_sig: true,
            trusted_developer_keys: Some(&dev_keys),
            trusted_registry_keys: Some(&reg_keys),
            revocations: None,
            auth_private_key_hex: None,
            auth_public_key_hex: None,
        },
        None,
        None,
    )
    .expect("CappHost failed to load TS-built .mza in QuickJS-ng");

    // Locate first button ("+1 Cleared Blockers"), share button ("Share to Chat"), and input node
    let descriptors = host.view_model.descriptors();
    let inc_btn_id = descriptors
        .iter()
        .find(|d| {
            d.kind == node_kind::BUTTON
                && host
                    .view_model
                    .tree
                    .get_node(d.node_id)
                    .and_then(|n| n.props.get(&prop_id::LABEL))
                    .map_or(false, |p| matches!(&p.value, TlvValue::StringRef { text, .. } if text.contains("Cleared Blockers")))
        })
        .expect("Missing increment button")
        .node_id;

    let share_btn_id = descriptors
        .iter()
        .find(|d| {
            d.kind == node_kind::BUTTON
                && host
                    .view_model
                    .tree
                    .get_node(d.node_id)
                    .and_then(|n| n.props.get(&prop_id::LABEL))
                    .map_or(false, |p| matches!(&p.value, TlvValue::StringRef { text, .. } if text == "Share to Chat"))
        })
        .expect("Missing share button")
        .node_id;

    let input_id = descriptors
        .iter()
        .find(|d| d.kind == node_kind::INPUT)
        .expect("Missing input node")
        .node_id;

    // 1. Press "+1 Cleared Blockers" inside QuickJS-ng
    host.press_button(inc_btn_id).expect("press_button failed");

    // 2. Simulate Vietnamese Telex IME composition -> commit "tiếng Việt"
    host.commit_input_text(input_id, "tiee", true)
        .expect("IME composing failed");
    host.commit_input_text(input_id, "tiếng Việt", false)
        .expect("IME commit failed");

    // 3. Press "Share to Chat" (mints single-use gesture token -> calls ctx.caps.chat.postCard)
    host.press_button(share_btn_id).expect("share press failed");

    // 4. Test RTL layout shift
    host.update_env(480.0, 700.0, LayoutDir::Rtl, 1, "vi-VN")
        .expect("update_env failed");

    let commits_b64: Vec<String> = host
        .applied_commits
        .iter()
        .map(|c| STANDARD.encode(c))
        .collect();

    let output = json!({
        "manifest_id": host.manifest.id,
        "commit_seq": host.view_model.tree.commit_seq(),
        "node_count": host.view_model.tree.node_count(),
        "kv_count": host.kv.get("count").unwrap(),
        "posted_cards": host.posted_cards,
        "layout_descriptors": host.view_model.descriptors(),
        "commits_b64": commits_b64,
    });

    println!("{}", output);
}
