import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Valid 1x1 transparent PNG bytes
const SAMPLE_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
  "hex"
);

function findRepoRoot(): string | null {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, "sdks/rust/mezon-capp-sdk/Cargo.toml"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export type InitLanguage = "rust" | "c";

export function initProject(
  targetDir: string,
  appId = "ai.mezon.sample-app",
  lang: InitLanguage = "rust"
): void {
  fs.mkdirSync(path.join(targetDir, "src"), { recursive: true });
  fs.mkdirSync(path.join(targetDir, "assets"), { recursive: true });

  const manifest = {
    id: appId,
    version: "0.1.0",
    version_code: 1,
    sdk_api_version: 1,
    min_host_version: "2.4.0",
    ui_mode: "retained",
    entry: "dist/app.wasm",
    requested_tier: "standard",
    capabilities: {
      kv_local_quota_mb: 4,
      auth_audiences: [],
      network_allowlist: [],
      image_proxy_allowlist: [],
      chat_card_post: true,
      sfu_audio_meter: false,
      sfu_remote_video: false,
      payments: false,
    },
    assets: {
      icon: "assets/icon.png",
    },
    integrity: {
      hash_algorithm: "sha256",
      wasm_compute: null,
    },
  };

  fs.writeFileSync(
    path.join(targetDir, "mezon.app.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8"
  );
  fs.writeFileSync(path.join(targetDir, "assets/icon.png"), SAMPLE_PNG);

  if (lang === "c") {
    const appC = `#include "mezon_capp.h"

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
    buf[p] = '\\0';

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
`;
    fs.writeFileSync(path.join(targetDir, "src/app.c"), appC, "utf8");
    fs.writeFileSync(path.join(targetDir, ".gitignore"), "dist/\n*.key.json\n", "utf8");
    return;
  }

  const crateName =
    appId
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "mezon-channel-app";
  const repoRoot = findRepoRoot();
  const sdkDep = repoRoot
    ? `mezon-capp-sdk = { path = ${JSON.stringify(path.join(repoRoot, "sdks/rust/mezon-capp-sdk"))} }`
    : `mezon-capp-sdk = "0.1.0"`;

  const cargoToml = `[package]
name = "${crateName}"
version = "0.1.0"
edition = "2021"

[lib]
crate-type = ["cdylib"]

[dependencies]
${sdkDep}

[profile.release]
opt-level = "z"
lto = true
codegen-units = 1
`;
  fs.writeFileSync(path.join(targetDir, "Cargo.toml"), cargoToml, "utf8");

  const libRs = `use mezon_capp_sdk::{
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
`;
  fs.writeFileSync(path.join(targetDir, "src/lib.rs"), libRs, "utf8");
  fs.writeFileSync(path.join(targetDir, ".gitignore"), "target/\ndist/\n*.key.json\n", "utf8");
}
