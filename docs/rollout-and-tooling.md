# Verification, Tooling & Design Traceability

[Back to README](../README.md) · [Architecture](architecture.md) · [Bundle & Security](bundle-and-security.md)

This document defines platform verification criteria, the native developer CLI (`capp` in [`cli/`](../cli)), the cross-platform WAMR conformance suite, CI gates, telemetry/quarantine controls, and design traceability.

---

## 1. Platform Verification Gates

### Option 2 Hybrid WAMR & App Store Compliance (Guidelines 2.5.2 & 4.7)
- **Desktop & Android (`x86_64`/`AMD_64`, non-Windows):** Native suite verifies `wamr-fast-jit` (`20 / 20 native tests passed.`, including `WasmWatchdog` loop interruption, memory ceiling enforcement, bulk-memory, `f32`, and zero-import `WasmComputeEngine`).
- **iOS-Parity Fast-Interpreter Build (`-DMEZON_WASM_FORCE_INTERP=ON`):** CI compiles the entire native library in `wamr-fast-interp` mode, runs `20 / 20 native tests passed.`, and verifies `nm libmezon_capp_ffi_static.a | grep -i "fast_jit"` outputs **nothing** (zero JIT symbols linked into iOS binaries).
- **Commerce:** Digital goods and subscriptions require `apple_iap` on iOS and `google_play_billing` on Android.

### Cross-Renderer Parity & IME Input Verification
- Async input buffers remain **host-owned** (`expected_revision` + active IME composition guards) so Vietnamese Telex/VNI and CJK compositions never drop keystrokes or jump cursors.
- Identical binary commit streams (`MZUI`) replay cleanly across native WAMR (`CappHost`) and Web `ShadowDomRenderer`, matching `WasmCappSandbox` execution.

---

## 2. Native CLI (`capp`) & Studio (`@mezon/capp-studio`)

| Command / Tool | Purpose & Key Features |
| :--- | :--- |
| `capp init [dir] --id <id> --lang rust\|c` | Scaffolds a Rust (`Cargo.toml` + `src/lib.rs`, default) or freestanding C11 (`src/app.c`) Wasm Capp with `"entry": "dist/app.wasm"`. |
| `capp build [dir] [--out file]` | Compiles Rust (`cargo build --target wasm32-unknown-unknown --release`), C/C++ (`clang --target=wasm32 -nostdlib -O2 -mbulk-memory` + `wasm-ld` or `rust-lld -flavor wasm` with `-z stack-size=262144`, embedding `mezon_capp.h`), or `.html` WebView bundles, validates `\0asm` magic, and packs `.mza`. |
| `capp doctor [dir]` | Parses `.wasm` via `wasmparser`, checks `\0asm` magic, enforces only `"mezon"` imports (zero imports for `integrity.wasm_compute`), checks required exports (`memory`, `capp_alloc`, `capp_mount`, `capp_on_host_message`), checks initial memory ceilings, and verifies `NodeKind::VideoTile` / `MZA_NODE_VIDEO_TILE` / `<videoTile` capability declarations. |
| `capp emu <dir-or-mza> [--port N]` (`dev`, `emulate`) | Interactive offline Mezon Host Emulator with Wire v1 Shadow DOM rendering, capability emulation (`KV`, `AUTH`, `NET`, `CHAT`, `MEDIA`, `PAYMENTS`), cross-origin hardened sandbox iframe (`SANDBOX_CSP`), inspector tabs (Logs/RPC, UI Tree/Wire, KV, Manifest), `/assets/*`, and `/webview` preview. |
| `capp keygen` / `sign` / `verify` | Ed25519 key generation (compatible `keyIdHex`/`publicKeyHex`/`privateKeyHex` JSON), two-layer `.mza` signing, and full digest + signature + per-file SHA-256 verification. |
| `@mezon/capp-studio` (`npm run dev:studio`) | Local web UI to clone templates (skipping `target/`, rewriting relative `mezon-capp-sdk` paths and `.rs/.c/.cpp/.h` API origins), build & dual-sign `.mza` bundles, generate install QR codes, and register apps with Mezon. |

> **Note:** `@mezon/capp-cli` (`packages/cli`) is retained solely as an internal TypeScript library consumed by `@mezon/capp-studio` and the TS conformance harness.

---

## 3. Cross-Platform Conformance Suite (`conformance/test/conformance.test.ts`)

1. **Rust `standup-bot` End-to-End:** `examples/standup-bot` -> `.signed.mza` -> Native WAMR (`conformance_runner`) -> asserts `wasm_engine_mode`, KV `"1"`, Vietnamese chat card -> replays exact binary commit stream onto Web `ShadowDomRenderer` -> confirms parity with `WasmCappSandbox`.
2. **C `counter-c` End-to-End:** `examples/counter-c` -> `.signed.mza` -> Native WAMR (`--verify-counter-c`) -> asserts `kv_count === "2"` & card -> Web replay + `WasmCappSandbox` parity.
3. **Adversarial Matrix:** Revocation kill-switch on `.wasm` `.mza`, `max_nodes` wire fuzzing, and forbidden `"wasi_snapshot_preview1"` Wasm import rejection on `WasmCappSandbox`.
4. **Surface2D `MZ2D` Parity:** Multi-command binary round-trip (`--verify-surface2d-b64`) between TypeScript and C++.
5. **C Wasm Remote Video:** Dynamic C Capp built via `initProject(..., "c")` subscribing to `MZA_CAP_MEDIA` method `4` and toggling `MZA_NODE_VIDEO_TILE` -> Native WAMR (`--verify-remote-video`) -> Web `ShadowDomRenderer` replay.
6. **Rust `chess-match` Turn-Based Conformance:** 2× Native WAMR instances (`--verify-chess-turns`) exercising host-session auth, async `NET` calls, 1500 ms timer polling, remote video tile binding, and gesture-gated chat cards -> Web `ShadowDomRenderer` replay.

---

## 4. Production Telemetry & Automated Quarantine

All Mezon clients report privacy-safe runtime metrics keyed by `(app_id, version_code, platform, host_version)`:
- `cold_start_ms` (alert p95 > `250 ms`)
- `patch_apply_us` (alert p99 > `4,000 us`)
- `dropped_frames` (alert > `5%`)
- `sandbox_timeouts` (WAMR `WasmWatchdog` / Web watchdog terminations; auto-quarantine > `2%`)
- `invalid_patch_rejections` (atomic commit validation failures)
- `host_node_count_p99` (approaching `3,000` node ceiling)

Threshold breaches feed the **Mezon Registry Revocation & Quarantine List**.

---

## 5. Design Traceability Matrix

| Design Challenge | Architectural Solution | Reference |
| :--- | :--- | :--- |
| Native performance without JIT on iOS | **Option 2 Hybrid WAMR 2.4.6:** `wamr-fast-jit` on non-iOS `x86_64`, `wamr-fast-interp` (zero JIT symbols) on iOS / `arm64` / Windows, native `WebAssembly` on Web. | [Architecture](architecture.md#2-option-2-hybrid-wasm-4-target-runtime-matrix) |
| Language flexibility without JS runtime bloat | Removed `QuickJS-ng` completely; unified Rust (`mezon-capp-sdk`) and freestanding C/C++ (`mezon_capp.h`) on `mezon_capp_v1` (`"mezon"`). | [Guest SDKs & UI Spec](sdk-and-ui-spec.md#1-the-mezon_capp_v1-webassembly-abi) |
| Same-origin Web Worker escape | Cross-origin cookie-less `<iframe sandbox="allow-scripts">` running `WasmCappSandbox` with CSP `connect-src 'none'` and `'wasm-unsafe-eval'`. | [Architecture](architecture.md#a-web-sandbox-isolation) |
| Infinite loops & memory bombs in guest Wasm | `WAMR_BUILD_THREAD_MGR=1` + `WasmWatchdog` (`wasm_runtime_terminate()`) + section-5 memory pre-validation + linear memory ceiling checks. | [Bundle & Security](bundle-and-security.md#1-indexed-mza-bundle-format-mza1) |
| Mobile App Store 2.5.2 / 4.7 & IAP | Zero JIT / zero downloaded AOT on iOS (verified via `nm`), `WKWebView` fallback option, mandatory `apple_iap` / `google_play_billing`. | [Bundle & Security](bundle-and-security.md#5-comprehensive-threat-model--mitigations) |
| IME glitches & list bloat | Host-owned `input` (`expected_revision`) + virtualized `scrollList`. | [Guest SDKs & UI Spec](sdk-and-ui-spec.md#host-owned-input-ime-safe-vietnamese-telexvni--cjk) |
| Keychain/Keystore size misuse | Wrap only 32-byte DEK in Keychain/Keystore; store encrypted KV payload in SQLite/IndexedDB. | [Architecture](architecture.md#e-storage-encryption-architecture) |
