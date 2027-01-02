# Mezon Capp SDK (WebAssembly Hybrid Runtime)

> **Golden Rule:** Share 1 UI contract, 1 Wasm ABI (`mezon_capp_v1`), and 1 bundle format — never share 1 renderer.

Mezon Channel Apps (Capps) compile **Rust**, **C**, or **C++** to compact **Core WebAssembly** (`dist/app.wasm`) packaged in signed `.mza` bundles, and run natively across **Web**, **Desktop (Rust GPUI)**, **Android**, and **iOS** without embedding per-panel WebViews.

---

## Native Execution Model

| Platform / Arch | Engine | Engine Mode (`mza_host_wasm_engine_mode()`) | Notes |
| :--- | :--- | :--- | :--- |
| **Desktop & Android (`x86_64` / `AMD_64`, non-Windows)** | **WAMR 2.4.6** | `wamr-fast-jit` | Fast-JIT enabled with lazy compilation + `WAMR_BUILD_THREAD_MGR=1` watchdog suspend checks. |
| **iOS (all arches) & `-DMEZON_WASM_FORCE_INTERP=ON`** | **WAMR 2.4.6** | `wamr-fast-interp` | **Zero JIT sources or symbols compiled or linked** (App Store 2.5.2 & 4.7 aligned). |
| **Desktop & Android (`arm64` / `arm` / Windows)** | **WAMR 2.4.6** | `wamr-fast-interp` | WAMR 2.4.6 has no Fast-JIT backend on these targets; uses Fast-Interpreter with zero JIT. |
| **Web (Browser)** | **Browser `WebAssembly`** | Native browser Wasm | Runs inside a cookie-less cross-origin sandboxed `<iframe>` (`CSP 'wasm-unsafe-eval'`). |

Full-featured 3D/WebGL/WebGPU games continue to use `"ui_mode": "webview"` with `.html` entries in a dedicated single-active stage/modal container.

---

## Quick Start

Install the standalone Rust binary from this repo (or use prebuilt release binaries once published):

```bash
cargo install --path cli
# or build locally at ./cli/target/release/capp:
cargo build --manifest-path cli/Cargo.toml --release
```

```bash
# 1. Scaffold a new Channel App (Rust by default, or --lang c)
capp init my-poll-app --id ai.mezon.my-poll --lang rust
# or C/C++:
capp init my-counter --id ai.mezon.my-counter --lang c

# 2. Build & validate locally (requires Rust wasm32-unknown-unknown or clang + lld/rust-lld)
capp build my-poll-app
capp doctor my-poll-app
# Launch interactive Mezon Host Emulator (also accepts a built .mza file; alias of `capp dev`)
capp emu my-poll-app --port 4310

# 3. Generate Ed25519 keys, sign, and verify a distributable .mza bundle
capp keygen --out dev.key.json
capp sign my-poll-app/dist/ai.mezon.my-poll.mza --dev-key dev.key.json --out my-poll-app/dist/ai.mezon.my-poll.signed.mza
capp verify my-poll-app/dist/ai.mezon.my-poll.signed.mza --dev-key dev.key.json
```

Read the full walkthrough in **[Getting Started Guide](docs/getting-started.md)**.

---

## Guest SDKs & Packages

### Guest Wasm SDKs (Authoring Retained Capps)
| SDK | Language | Location |
| :--- | :--- | :--- |
| **`mezon-capp-sdk`** | Rust (`wasm32-unknown-unknown`, zero deps) | [`sdks/rust/mezon-capp-sdk/`](sdks/rust/mezon-capp-sdk) |
| **`mezon_capp.h`** | Freestanding C11 / C++17 single header | [`sdks/c/mezon_capp.h`](sdks/c/mezon_capp.h) |

### Developer CLI
| Tool | Language | Location |
| :--- | :--- | :--- |
| **`capp`** (`mezon-capp-cli`) | Rust (`cli/target/release/capp`) | [`cli/`](cli) |

### TypeScript Host & Tooling Packages
| Package | Description |
| :--- | :--- |
| [`@mezon/capp-cli`](packages/cli) | Internal TS helper library consumed by `@mezon/capp-studio` and the TS conformance harness (end-user CLI moved to [`cli/`](cli)) |
| [`@mezon/capp-host-web`](packages/host-web) | Web `WasmCappSandbox`, Shadow DOM renderer, capability broker, and browser-pure host export |
| [`@mezon/capp-bundle`](packages/bundle) | Signed indexed `.mza` (`MZA1`/`MZAS`) archive packer, reader, and manifest validator (enforces `.wasm` in retained mode) |
| [`@mezon/capp-wire`](packages/wire) | Versioned little-endian binary TLV Wire v1 (`MZUI`/`MZMS`/`MZ2D`) codec |
| [`@mezon/capp-studio`](packages/studio) | Local build, dual-signing, QR packaging, and Mezon registry helper UI |
| [`@mezon/capp-sdk`](packages/sdk) | Server auth helpers (`@mezon/capp-sdk/auth`: `verifyMezonWebAppData`, `generateMezonWebAppData`) and legacy TS types |
| [`@mezon/capp-runtime`](packages/runtime) | Retained UI tree helper package kept for compatibility and unit tests |

Native host runtime modules live under [`native/`](native/) (pure C/C++17 + `WAMR-2.4.6` fetched via CMake, C++ Flexbox layout, zero-import `WasmComputeEngine`, `.mza` reader, and AES-256-GCM KV), and mobile reference adapters under [`hosts/`](hosts/) (Swift direct C import on iOS and Kotlin/JNA on Android) consume the single C-FFI ABI in [`mezon_capp_ffi.h`](include/mezon_capp_ffi.h) (including additive `mza_host_wasm_engine_mode()`).

---

## High-Level Architecture

```text
+------------------------------------------------------------------------------+
| Guest Authoring: Rust (mezon-capp-sdk) | C/C++ (mezon_capp.h)                |
|  - Compiles to Core Wasm (dist/app.wasm) using mezon_capp_v1 ("mezon") ABI   |
|  - Compute: Optional zero-import Core Wasm module (integrity.wasm_compute)   |
+------------------------------------------------------------------------------+
                                      |
              Signed Indexed .mza Bundle (Zstd Chunks + TOC)
      (Developer Ed25519 + Mezon Registry Countersignature + SHA-256)
                                      v
+------------------------------------------------------------------------------+
| Isolated Wasm Sandbox (Zero DOM, Only "mezon" Imports, Memory + Watchdog)    |
|  - Web: Cross-Origin Sandboxed <iframe> (CSP 'wasm-unsafe-eval', connect 'none')
|  - Desktop & Android (x86_64): WAMR 2.4.6 Fast-JIT (wamr-fast-jit)           |
|  - iOS / ARM64 / Windows: WAMR 2.4.6 Fast-Interpreter (wamr-fast-interp)     |
+------------------------------------------------------------------------------+
          |                                                       |
   Bi-Directional TLV Binary Wire Protocol            Side-Channel Binary Ring
   (MZUI Patch Stream <-> MZMS Events / Cap RPC)      (MZ2D Draw Commands)
   + Credit-Based Backpressure (No Idle Vsync)
          v                                                       v
+---------------------------------------------+   +----------------------------+
| Retained Native UI Host Adapters            |   | 2D Surface Escape Hatch    |
|  - Web: Direct Keyed DOM inside Shadow DOM  |   |  - Web: Canvas2D           |
|  - Desktop: Rust GPUI Entity + Taffy        |   |  - Desktop: GPUI / Skia    |
|  - Android: Native Views / Compose          |   |  - Android: Canvas / Skia  |
|  - iOS: Native UIKit + Taffy                |   |  - iOS: CoreGraphics/Metal |
+---------------------------------------------+   +----------------------------+

+------------------------------------------------------------------------------+
| Stage / Modal Profile: "ui_mode": "webview"                                  |
|  - Dedicated sandboxed HTML5/WebGL/WebGPU container for 3D game engines      |
|  - Explicitly isolated from chat-inline retained UI and single-active capped |
+------------------------------------------------------------------------------+
```

---

## Documentation Index

| Document | Description |
| :--- | :--- |
| **[Getting Started Guide](docs/getting-started.md)** | **Start here:** install toolchains, scaffold Rust or C Capps, validate with `doctor`, build `.mza`, sign, and run locally. |
| [Architecture & Platform Runtimes](docs/architecture.md) | Hybrid WAMR execution modes, App Store 2.5.2/4.7 compliance, Android W^X, `retained` vs `webview`, sandbox isolation, and storage encryption. |
| [Guest SDKs & UI Specification](docs/sdk-and-ui-spec.md) | Rust `mezon-capp-sdk`, C/C++ `mezon_capp.h`, `mezon_capp_v1` Wasm ABI, capabilities, IME-safe `input`, virtualized `scrollList`, tokens, and a11y/RTL. |
| [Binary Wire Protocol & Backpressure](docs/wire-protocol.md) | Versioned little-endian binary command buffer (`MZUI`/`MZMS`/`MZ2D`), TLV props, atomic commits, credits, and DoS limits. |
| [Bundle Format, Manifest & Security](docs/bundle-and-security.md) | Indexed `.mza` format (`MZA1`/`MZAS`), `mezon.app.json` schema, tier limits, Wasm import/memory validation, two-layer Ed25519 trust + kill-switch. |
| [Rollout, Tooling & Traceability](docs/rollout-and-tooling.md) | Verification tooling, `capp-cli`, cross-platform WAMR conformance suite, telemetry, and design traceability. |

---

## Examples

| Example | Language | Description |
| :--- | :--- | :--- |
| [Standup Bot](examples/standup-bot/src/lib.rs) | Rust | Minimal counter & Vietnamese standup note Capp with `CapClient::kv_*` and gesture-gated `chat_post_card`. |
| [Counter C](examples/counter-c/README.md) | C | Freestanding single-header `mezon_capp.h` counter with KV persistence and gesture-gated chat card posting. |
| [Team Poll & Voting](examples/team-poll/README.md) | Rust | `<scrollList>`, `<switch>`, `<modal>`, `<image src="asset://...">`, `<icon>`, IME-safe `<input>`, KV, EdDSA JWT auth + HTTPS sync, and chat cards. |
| [Chess Match](examples/chess-match/README.md) | Rust | Full turn-based chess rules, host-session auto-login + 401 refresh, 1500 ms timer polling, remote `<videoTile>`, and private SFU voice room controls. |
| [WebGL 3D Stage](examples/webgl-stage/README.md) | WebGL (HTML) | Self-contained `"ui_mode": "webview"` (`presentation: "stage"`) 3D scene with custom GLSL shaders, orbit/zoom controls, and Canvas2D fallback. |
| [IMS Face Check-in](examples/ims-checkin/README.md) | Rust | Retained-mode NCC IMS Face-ID check-in (`ims-api.nccsoft.vn`) with gesture-gated camera capture (`media://`), auto-login/401 refresh, low-confidence modal, and chat cards. |
| [Token Tip & Permissions](examples/token-tip/README.md) | Rust | Demonstrates `CapId::Permissions` (`camera`, `audio`, `wallet.send_token`) host approval dialogs and `CapId::Wallet` token transfers with mandatory per-tx confirmation. |

---

## Standalone `capp` Binary (Linux / macOS / Windows)

Prebuilt zero-dependency `capp` CLI binaries are produced by [`.github/workflows/publish.yml`](.github/workflows/publish.yml) on release tags (`v*`) and `workflow_dispatch`:

- `capp-linux-x86_64.tar.gz` (`x86_64-unknown-linux-musl`, fully statically linked — no glibc or `libzstd` required)
- `capp-linux-aarch64.tar.gz` (`aarch64-unknown-linux-musl`, fully statically linked)
- `capp-macos-arm64.tar.gz` (`aarch64-apple-darwin`, links only `/usr/lib/libSystem.B.dylib`, macOS 11+)
- `capp-macos-x86_64.tar.gz` (`x86_64-apple-darwin`, links only `/usr/lib/libSystem.B.dylib`, macOS 11+)
- `capp-windows-x86_64.zip` (`x86_64-pc-windows-msvc`, static CRT — no VC++ Redistributable required)
- `SHA256SUMS.txt`

Both the Rust SDK (`mezon-capp-sdk`) and C/C++ header (`mezon_capp.h`) are embedded directly inside the binary, so `capp init` works offline outside the monorepo (pass `--standalone` to force local `.mezon/sdk` / `include/mezon_capp.h` embedding inside a monorepo checkout). Compiling guest `.wasm` modules still requires the guest toolchain (`cargo` + `wasm32-unknown-unknown` for Rust, or `clang` + `lld` for C/C++).

---

## Build & Test From Source

```bash
npm install
npm run build
npm test
```

## Contributing & Security

- Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.
- Report security issues privately per [SECURITY.md](SECURITY.md).

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option.
