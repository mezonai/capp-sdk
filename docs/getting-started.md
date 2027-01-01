# Getting Started: Build Your First Mezon Channel App (Capp)

A **Mezon Channel App (Capp)** compiles **Rust**, **C**, or **C++** into a compact Core WebAssembly binary (`dist/app.wasm`), packaged in a signed `.mza` archive that renders natively across **Mezon Web**, **Desktop (GPUI)**, **Android**, and **iOS** via the Option 2 Hybrid WAMR runtime.

---

## 1. Prerequisites

- **For app developers (zero Node.js / `npx` required):**
  - The native **`capp` CLI** (`cargo install --path cli` or `cargo build --manifest-path cli/Cargo.toml --release`, producing `./cli/target/release/capp`)
  - **Rust** with the `wasm32-unknown-unknown` target (for Rust Capps):
    ```bash
    rustup target add wasm32-unknown-unknown
    ```
  - **Clang** and **LLD** (`wasm-ld`, or `rust-lld` bundled with Rust) (for freestanding C/C++ Capps — `mezon_capp.h` is embedded inside `capp`)
- **For developing `capp-sdk` itself (hosts, native runtime, Studio & conformance suite):**
  - **Node.js >= 20.0.0** and **npm**
  - **CMake >= 3.18**, a **C11/C++17 compiler**, **OpenSSL (`libssl-dev`)**, and **Zstd (`libzstd-dev`)** (for building `native/` with `WAMR-2.4.6` and running conformance tests)

---

## 2. Scaffold a New Capp (`--lang rust` or `--lang c`)

With the native `capp` binary installed (or using `./cli/target/release/capp`):

```bash
# Rust (default)
capp init my-poll-app --id ai.mezon.my-poll --lang rust

# Or freestanding C11
capp init my-counter --id ai.mezon.my-counter --lang c
```

Rust scaffold contents:
- `mezon.app.json` — Declarative capability manifest (`"ui_mode": "retained"`, `"entry": "dist/app.wasm"`)
- `Cargo.toml` — `cdylib` crate depending on `mezon-capp-sdk` with `opt-level = "z"`, `lto = true`, `codegen-units = 1`
- `src/lib.rs` — Guest app implementing `Capp` and exported via `export_capp!(...)`
- `assets/icon.png` — App icon referenced via `asset://assets/icon.png`

C scaffold contents:
- `mezon.app.json` — Declarative capability manifest (`"entry": "dist/app.wasm"`)
- `src/app.c` — Freestanding C11 guest app including `mezon_capp.h` with a static `MzaCommit g_commit;` buffer
- `assets/icon.png` — App icon

---

## 3. Build, Doctor, Sign, Verify & Dev Server

```bash
# 1. Build dist/app.wasm and pack dist/<id>.mza
capp build my-poll-app

# 2. Validate manifest, Wasm magic, imports (only "mezon"), exports, and memory limits
capp doctor my-poll-app

# 3. Launch local dual-origin Wasm simulator (/app.wasm, /app.mza, /manifest.json)
capp dev my-poll-app --port 4310

# 4. Generate Ed25519 keys, sign, and verify the .mza archive
capp keygen --out dev.key.json
capp sign \
  my-poll-app/dist/ai.mezon.my-poll.mza \
  --dev-key dev.key.json \
  --out my-poll-app/dist/ai.mezon.my-poll.signed.mza
capp verify \
  my-poll-app/dist/ai.mezon.my-poll.signed.mza \
  --dev-key dev.key.json
```

> **Note on `build`:** Rust projects automatically compile via `cargo build --target wasm32-unknown-unknown --release` (reusing `<repoRoot>/target` unless `CARGO_TARGET_DIR` is set). C/C++ projects compile via `clang --target=wasm32 -nostdlib -O2 -mbulk-memory` and link with `wasm-ld` (falling back to `rust-lld -flavor wasm`) with `-z stack-size=262144`.

---

## 4. Minimal Rust Guest Example (`mezon-capp-sdk`)

```rust
use mezon_capp_sdk::{
    export_capp, Capp, CommitBuilder, EventKind, HostMessage, MountConfig, NodeKind, PropId,
    PropList, TokenId,
};

#[derive(Default)]
struct CounterApp {
    commit_seq: u32,
    ack_event_seq: u32,
    count: i32,
}

impl CounterApp {
    fn next_commit(&mut self) -> CommitBuilder {
        self.commit_seq += 1;
        CommitBuilder::new(self.commit_seq, self.ack_event_seq)
    }
}

impl Capp for CounterApp {
    fn mount(&mut self, _cfg: &MountConfig) {
        let mut c = self.next_commit();
        c.create_node(1, NodeKind::Column, 0, 0)
            .patch_props(1, PropList::new().gap(TokenId::SpaceMd).padding(TokenId::SpaceMd).width_fill())
            .create_node(2, NodeKind::Text, 1, 0)
            .patch_props(2, PropList::new().token(PropId::Variant, TokenId::TypeTitle))
            .set_text(2, "Count: 0", 0)
            .create_node(3, NodeKind::Button, 1, 1)
            .patch_props(3, PropList::new().label("+1").variant("primary"))
            .bind_handler(3, EventKind::Press, 1);
        c.send();
    }

    fn on_message(&mut self, msg: HostMessage) {
        if let HostMessage::UiEvent(ev) = msg {
            self.ack_event_seq = ev.event_seq;
            if ev.handler_id == 1 {
                self.count += 1;
                let mut c = self.next_commit();
                c.set_text(2, &format!("Count: {}", self.count), 0);
                c.send();
            }
        }
    }
}

export_capp!(CounterApp);
```

See [`examples/standup-bot/src/lib.rs`](../examples/standup-bot/src/lib.rs), [`examples/counter-c/src/app.c`](../examples/counter-c/src/app.c), [`examples/team-poll/src/lib.rs`](../examples/team-poll/src/lib.rs), and [`examples/chess-match/src/lib.rs`](../examples/chess-match/src/lib.rs) for full working apps.

---

## 5. Manifest & Permissions (`mezon.app.json`)

Every capability must be declared explicitly in `mezon.app.json`:

```json
{
  "id": "ai.mezon.my-poll",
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
    "network_allowlist": ["https://api.example.com"],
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
}
```

- For `"ui_mode": "retained"`, `entry` **must** end with `.wasm`.
- For `"ui_mode": "webview"`, `entry` continues to accept `.html` web game bundles unchanged.

---

## 6. Build & Test From Source

```bash
npm install
npm run build
npm test
```

> **Tip:** To verify the zero-JIT iOS-parity interpreter mode locally on Linux, see [CONTRIBUTING.md](../CONTRIBUTING.md#build--test-everything).

For protocol and SDK details, continue to [Architecture](architecture.md), [Guest SDKs & UI Spec](sdk-and-ui-spec.md), [Wire Protocol](wire-protocol.md), and [Bundle & Security](bundle-and-security.md).
