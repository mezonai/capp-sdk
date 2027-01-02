use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use clap::ValueEnum;
use serde_json::json;

// Valid 1x1 transparent PNG bytes matching packages/cli/src/commands/init.ts
const SAMPLE_PNG_HEX: &str = "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082";

const EMBEDDED_MEZON_CAPP_H: &str = include_str!("../../../sdks/c/mezon_capp.h");
const EMBEDDED_RUST_SDK_FILES: &[(&str, &str)] = &[
    (
        "Cargo.toml",
        include_str!("../../../sdks/rust/mezon-capp-sdk/Cargo.toml"),
    ),
    (
        "src/abi.rs",
        include_str!("../../../sdks/rust/mezon-capp-sdk/src/abi.rs"),
    ),
    (
        "src/app.rs",
        include_str!("../../../sdks/rust/mezon-capp-sdk/src/app.rs"),
    ),
    (
        "src/caps.rs",
        include_str!("../../../sdks/rust/mezon-capp-sdk/src/caps.rs"),
    ),
    (
        "src/json.rs",
        include_str!("../../../sdks/rust/mezon-capp-sdk/src/json.rs"),
    ),
    (
        "src/lib.rs",
        include_str!("../../../sdks/rust/mezon-capp-sdk/src/lib.rs"),
    ),
    (
        "src/wire.rs",
        include_str!("../../../sdks/rust/mezon-capp-sdk/src/wire.rs"),
    ),
];

/// Strips Windows `\\?\` verbatim prefixes returned by `fs::canonicalize` so
/// external compilers, linkers, and Cargo manifests receive normal paths.
pub fn strip_windows_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(s) = path.to_str() {
            if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
                return PathBuf::from(format!(r"\\{rest}"));
            }
            if let Some(rest) = s.strip_prefix(r"\\?\") {
                return PathBuf::from(rest);
            }
        }
    }
    path
}

fn write_embedded_rust_sdk(sdk_root: &Path) -> Result<()> {
    for (rel, contents) in EMBEDDED_RUST_SDK_FILES {
        let dest = sdk_root.join(rel);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&dest, contents)
            .with_context(|| format!("Failed to write embedded SDK file {}", dest.display()))?;
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum InitLanguage {
    Rust,
    C,
}

pub fn find_monorepo_root(start_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(d) = start_dir {
        candidates.push(d.to_path_buf());
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.to_path_buf());
        }
    }

    for start in candidates {
        let mut dir = start.as_path();
        for _ in 0..10 {
            if dir.join("sdks/rust/mezon-capp-sdk/Cargo.toml").is_file()
                && dir.join("sdks/c/mezon_capp.h").is_file()
            {
                return Some(dir.to_path_buf());
            }
            match dir.parent() {
                Some(parent) if parent != dir => dir = parent,
                _ => break,
            }
        }
    }
    None
}

fn sanitize_crate_name(app_id: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in app_id.chars() {
        let c = ch.to_ascii_lowercase();
        if c.is_ascii_alphanumeric() || c == '-' {
            if c == '-' {
                if !out.is_empty() && !last_dash {
                    out.push('-');
                    last_dash = true;
                }
            } else {
                out.push(c);
                last_dash = false;
            }
        } else if !out.is_empty() && !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "mezon-channel-app".to_owned()
    } else {
        out
    }
}

pub fn init_project(target_dir: &Path, app_id: &str, lang: InitLanguage) -> Result<()> {
    init_project_with_options(target_dir, app_id, lang, false)
}

pub fn init_project_with_options(
    target_dir: &Path,
    app_id: &str,
    lang: InitLanguage,
    standalone: bool,
) -> Result<()> {
    fs::create_dir_all(target_dir.join("src"))
        .with_context(|| format!("Failed to create {}", target_dir.join("src").display()))?;
    fs::create_dir_all(target_dir.join("assets"))
        .with_context(|| format!("Failed to create {}", target_dir.join("assets").display()))?;

    let manifest = json!({
        "id": app_id,
        "version": "0.1.0",
        "version_code": 1,
        "sdk_api_version": 1,
        "min_host_version": "2.4.0",
        "ui_mode": "retained",
        "entry": "dist/app.wasm",
        "requested_tier": "standard",
        "capabilities": {
            "kv_local_quota_mb": 4,
            "auth_audiences": [],
            "network_allowlist": [],
            "image_proxy_allowlist": [],
            "chat_card_post": true,
            "sfu_audio_meter": false,
            "sfu_remote_video": false,
            "payments": false
        },
        "assets": {
            "icon": "assets/icon.png"
        },
        "integrity": {
            "hash_algorithm": "sha256",
            "wasm_compute": null
        }
    });

    let mut manifest_text = serde_json::to_string_pretty(&manifest)?;
    manifest_text.push('\n');
    fs::write(target_dir.join("mezon.app.json"), manifest_text)?;

    let png_bytes = hex::decode(SAMPLE_PNG_HEX)?;
    fs::write(target_dir.join("assets/icon.png"), png_bytes)?;

    if lang == InitLanguage::C {
        let app_c = r#"#include "mezon_capp.h"

static uint32_t g_commit_seq = 1;
static int32_t g_count = 0;
static char g_user[64] = "User";
static MzaCommit g_commit;

static void render_count(void) {
    char buf[96];
    uint32_t p = 0;
    uint32_t ulen = mza_cstr_len(g_user);
    for (uint32_t i = 0; i < ulen && p < 60; ++i) buf[p++] = g_user[i];
    buf[p++] = ':';
    buf[p++] = ' ';
    p += mza_i32_to_str(g_count, buf + p);
    buf[p] = '\0';

    mza_commit_init(&g_commit, g_commit_seq++, 0);
    mza_set_text(&g_commit, 2, buf, 0);
    mza_commit_send(&g_commit);
}

__attribute__((export_name("capp_mount")))
void capp_mount(int32_t cfg_ptr, int32_t cfg_len) {
    if (cfg_ptr != 0 && cfg_len > 0) {
        mza_json_extract_string(
            (const char *)(uintptr_t)cfg_ptr, (uint32_t)cfg_len,
            "displayName", g_user, (uint32_t)sizeof(g_user));
    }

    mza_commit_init(&g_commit, g_commit_seq++, 0);
    mza_create_node(&g_commit, 1, MZA_NODE_COLUMN, 0, 0);
    mza_patch_begin(&g_commit, 1);
    mza_prop_token(&g_commit, MZA_PROP_GAP, MZA_TOKEN_SPACE_MD);
    mza_prop_token(&g_commit, MZA_PROP_PADDING, MZA_TOKEN_SPACE_MD);
    mza_prop_token(&g_commit, MZA_PROP_SURFACE, MZA_TOKEN_SURFACE_CARD);
    mza_prop_token(&g_commit, MZA_PROP_RADIUS, MZA_TOKEN_RADIUS_LG);
    mza_prop_size_fill(&g_commit, MZA_PROP_WIDTH);
    mza_patch_end(&g_commit);

    mza_create_node(&g_commit, 2, MZA_NODE_TEXT, 1, 0);
    mza_patch_begin(&g_commit, 2);
    mza_prop_token(&g_commit, MZA_PROP_VARIANT, MZA_TOKEN_TYPE_TITLE);
    mza_prop_token(&g_commit, MZA_PROP_TONE, MZA_TOKEN_TEXT_PRIMARY);
    mza_patch_end(&g_commit);

    mza_create_node(&g_commit, 3, MZA_NODE_BUTTON, 1, 1);
    mza_patch_begin(&g_commit, 3);
    mza_prop_str(&g_commit, MZA_PROP_LABEL, "Increment");
    mza_prop_str(&g_commit, MZA_PROP_VARIANT, "primary");
    mza_patch_end(&g_commit);
    mza_bind_handler(&g_commit, 3, MZA_EVENT_PRESS, 1);
    mza_commit_send(&g_commit);

    render_count();
}

__attribute__((export_name("capp_on_host_message")))
void capp_on_host_message(int32_t msg_ptr, int32_t msg_len) {
    MzaHostMsg msg;
    if (mza_parse_host_msg((const uint8_t *)(uintptr_t)msg_ptr, (uint32_t)msg_len, &msg) != 0) {
        return;
    }
    if (msg.type == MZA_MSG_UI_EVENT && msg.handler_id == 1) {
        g_count += 1;
        render_count();
    }
}
"#;
        fs::write(target_dir.join("src/app.c"), app_c)?;
        if standalone || find_monorepo_root(Some(target_dir)).is_none() {
            let inc_dir = target_dir.join("include");
            fs::create_dir_all(&inc_dir)?;
            fs::write(inc_dir.join("mezon_capp.h"), EMBEDDED_MEZON_CAPP_H)?;
        }
        fs::write(target_dir.join(".gitignore"), "dist/\n*.key.json\n")?;
        return Ok(());
    }

    let crate_name = sanitize_crate_name(app_id);
    let monorepo_root = if standalone {
        None
    } else {
        find_monorepo_root(Some(target_dir))
    };
    let sdk_dep = match monorepo_root {
        Some(root) => {
            let sdk_path = strip_windows_verbatim_prefix(root.join("sdks/rust/mezon-capp-sdk"));
            format!(
                "mezon-capp-sdk = {{ path = {} }}",
                serde_json::to_string(&sdk_path.to_string_lossy())?
            )
        }
        None => {
            write_embedded_rust_sdk(&target_dir.join(".mezon/sdk"))?;
            r#"mezon-capp-sdk = { path = ".mezon/sdk" }"#.to_owned()
        }
    };

    let cargo_toml = format!(
        r#"[package]
name = "{crate_name}"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["cdylib"]

[dependencies]
{sdk_dep}

[profile.release]
opt-level = "z"
lto = true
codegen-units = 1
"#
    );
    fs::write(target_dir.join("Cargo.toml"), cargo_toml)?;

    let lib_rs = r#"use mezon_capp_sdk::{
    export_capp, Capp, CommitBuilder, EventKind, HostMessage, MountConfig, NodeKind, PropId,
    PropList, TokenId,
};

#[derive(Default)]
struct SampleApp {
    commit_seq: u32,
    ack_event_seq: u32,
    count: i32,
    display_name: String,
}

impl SampleApp {
    fn next_commit(&mut self) -> CommitBuilder {
        self.commit_seq += 1;
        CommitBuilder::new(self.commit_seq, self.ack_event_seq)
    }
}

impl Capp for SampleApp {
    fn mount(&mut self, cfg: &MountConfig) {
        self.display_name = if cfg.display_name.is_empty() {
            "User".to_owned()
        } else {
            cfg.display_name.clone()
        };

        let label = format!("{}: {}", self.display_name, self.count);
        let mut c = self.next_commit();
        c.create_node(1, NodeKind::Column, 0, 0)
            .patch_props(
                1,
                PropList::new()
                    .gap(TokenId::SpaceMd)
                    .padding(TokenId::SpaceMd)
                    .surface(TokenId::SurfaceCard)
                    .radius(TokenId::RadiusLg)
                    .width_fill(),
            )
            .create_node(2, NodeKind::Text, 1, 0)
            .patch_props(
                2,
                PropList::new()
                    .token(PropId::Variant, TokenId::TypeTitle)
                    .tone(TokenId::TextPrimary),
            )
            .set_text(2, &label, 0)
            .create_node(3, NodeKind::Button, 1, 1)
            .patch_props(3, PropList::new().label("Increment").variant("primary"))
            .bind_handler(3, EventKind::Press, 1);
        c.send();
    }

    fn on_message(&mut self, msg: HostMessage) {
        if let HostMessage::UiEvent(ev) = msg {
            self.ack_event_seq = ev.event_seq;
            if ev.handler_id == 1 {
                self.count += 1;
                let label = format!("{}: {}", self.display_name, self.count);
                let mut c = self.next_commit();
                c.set_text(2, &label, 0);
                c.send();
            }
        }
    }
}

export_capp!(SampleApp);
"#;
    fs::write(target_dir.join("src/lib.rs"), lib_rs)?;
    fs::write(
        target_dir.join(".gitignore"),
        "target/\ndist/\n*.key.json\n",
    )?;
    Ok(())
}
