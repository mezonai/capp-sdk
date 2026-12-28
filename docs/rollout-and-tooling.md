# Verification, Tooling & Design Traceability

[Back to README](../README.md) · [Architecture](architecture.md) · [Bundle & Security](bundle-and-security.md)

This document defines platform verification criteria, runtime capability profiles, developer CLI tooling (`mezon-sdk`), the cross-platform conformance suite, production telemetry/quarantine controls, and design traceability.

---

## 1. Platform Verification Gates

### App Store Review Compliance (Guideline 4.7 & 2.5.2)
- Signed `.mza` bundles execute inside isolated JS workers (`JavaScriptCore` / `QuickJS-ng`) with zero JIT and pure-interpreter Core Wasm (`WasmComputeEngine`) compute.
- Digital goods and in-app subscriptions route exclusively through Apple StoreKit In-App Purchase (`apple_iap`) on iOS and Google Play Billing (`google_play_billing`) on Android.

### Cross-Renderer Parity & IME Input Verification
- Async input buffers remain **host-owned** (`expected_revision` + active IME composition guards) so Vietnamese Telex/VNI and CJK compositions never drop keystrokes or jump cursors across worker commits.
- Layout geometry and retained DOM/node trees match across Shadow DOM (Web), GPUI + Taffy (Desktop), Android, and iOS.

---

## 2. Capabilities & Runtime Profiles

| Profile | Deliverables & Runtime Guarantees | Verification Criteria |
| :--- | :--- | :--- |
| **Retained UI Core** | Indexed `.mza` packer + Ed25519 two-layer signing + revocation list; Wire Protocol v1 (`MZUI`/`MZMS`, TLV properties, atomic commits, credit backpressure, structural DoS limits); cross-origin Web `<iframe>` + `QuickJS-ng`/`JSC`; `@mezon/capp-sdk` Signals + TSX + 16 primitives. | Golden patch-stream replay & layout snapshot suites pass across hosts; cold start `< 50 ms` warm on Desktop/Web. |
| **2D Graphics, Audio & Core Wasm** | Side-channel `surface2d` (`MZ2D`) binary draw-command ring (`SURFACE_FRAME_TICK`) + Canvas2D / native surface replay; lazy Core Wasm (MVP) runtime (`CoreWasmComputeRunner` on Web, fuel-metered `WasmComputeEngine` on native C-FFI hosts); `ctx.caps.media` (`sfu_audio_meter` stream, host-direct `sfu_remote_video` + `<videoTile>`, and gesture-gated `pickMedia`). | 60 Hz `surface2d` frames never stall button `ACK_COMMIT`; Wasm infinite loops halt cleanly when fuel is exhausted; remote call cameras render natively in `<videoTile>` without JS pixel readback. |
| **WebView Stage & Commerce** | Dedicated `"ui_mode": "webview"` Stage/Modal shell (`WebViewStageManager` / `WebViewStageGuard`) for WebGL/WebGPU games with single-active-stage ceiling and inline ban; `ctx.caps.payments` with StoreKit IAP, Play Billing, idempotency, and confirmation sheets. | Game bundles run strictly isolated in `stage`/`modal` containers; mobile digital purchase checks enforce `apple_iap` / `google_play_billing`. |

---

## 3. CLI (`mezon-sdk`) & Developer Experience

| Command | Purpose & Key Features |
| :--- | :--- |
| `mezon-sdk init` | Scaffolds a runnable TypeScript/TSX capp template (`mezon.app.json`, `package.json`, `tsconfig.json`, `src/app.tsx`, `assets/icon.png`, `.gitignore`). |
| `mezon-sdk dev` | Launches a local dual-origin **Host Simulator** with viewport/theme/RTL toggles and live `/app.mza`, `/bundle.js`, and `/manifest.json` endpoints. |
| `mezon-sdk build` | Bundles TS/TSX via esbuild (or HTML entry for `"ui_mode": "webview"`), packs optional `wasm_compute` (`\0asm`), and emits an indexed `.mza` archive with per-chunk SHA-256 hashes. |
| `mezon-sdk sign` | Signs the `.mza` header/manifest/TOC with developer and registry Ed25519 private keys. |
| `mezon-sdk doctor` | Static + bundle audit flagging banned globals (`window`, `document`, `fetch`, `eval`, `RTCPeerConnection`, `getUserMedia` in retained apps), ambient `caps` imports, invalid `mezon.app.json` / `wasm_compute` / undeclared `sfu_remote_video` `<videoTile>`, hardcoded hex colors, missing `<For>` `key`s, and oversized assets. |

---

## 4. Cross-Platform Conformance Suite

Because Mezon runs distinct native UI renderers across Web, Desktop, Android, and iOS, correctness is enforced continuously:

1. **Golden Binary Patch-Stream Replay:** Runs canonical TS bundles through `mezon-sdk build` -> Native C/C++ `QuickJS-ng` (`conformance_runner`) -> Web `ShadowDomRenderer`, verifying identical retained trees, posted cards, and encrypted KV state.
2. **`surface2d` Binary Parity:** Encodes multi-command `MZ2D` frames in TypeScript and decodes/validates them in C++ (`native/src/wire.cpp`) and `CappHost`.
3. **Wire-Protocol & Wasm Fuzzing:** Rejects malformed headers, unknown ops, `NaN` floats, stack overflows/underflows, `MOVE_NODE` cycles, `max_nodes` violations, revoked versions, and exhausted Wasm fuel budgets without crashes or partial mutations.

---

## 5. Production Telemetry & Automated Quarantine

All Mezon clients report lightweight, privacy-safe runtime metrics keyed by `(app_id, version_code, platform, host_version)`:

| Metric | Description | Quarantine Trigger Threshold (Example) |
| :--- | :--- | :--- |
| `cold_start_ms` | Time from user launch intent to first committed host paint. | Alert if p95 > `250 ms`. |
| `patch_apply_us` | Host-side wire decode + tree mutation + layout commit microseconds. | Alert if p99 > `4,000 us` (`4 ms`). |
| `dropped_frames` | UI frames missed during capp commits or `surface2d` playback. | Alert if > `5%` active frames dropped. |
| `sandbox_timeouts` | Count of `JS_SetInterruptHandler` / Wasm fuel / Web watchdog terminations. | Auto-quarantine if timeout rate > `2%` of sessions. |
| `invalid_patch_rejections` | Atomic commit validation failures (bounds, DAG cycle, NaN, oversized commit). | Immediate alert & auto-quarantine spike investigation. |
| `host_node_count_p99` | Peak active retained nodes per instance. | Alert approaching `3,000` ceiling (signals missing `scrollList`). |

Threshold breaches feed directly into the **Mezon Registry Revocation & Quarantine List**, allowing immediate remote disablement of faulty `(app_id, version_code)` releases.

---

## 6. Design Traceability Matrix

| Design Challenge | Risk / Failure Mode | Architectural Solution | Reference |
| :--- | :--- | :--- | :--- |
| Same-origin Web Worker | Shared origin with `app.mezon.ai` lets malicious code read Mezon IndexedDB/cookies. | Execute Web logic inside a **cross-origin sandboxed `<iframe>`** (`sandbox="allow-scripts"`) with strict CSP `connect-src 'none'` + watchdog. | [Architecture](architecture.md#a-web-sandbox-isolation-why-a-same-origin-worker-fails) |
| Raw GPU texture streaming vs 3D engines | ~500 MB/s RGBA uploads; Metal/Vulkan/DX12 fragmentation; game engines need WebGL/WebGPU. | Provide **`surface2d`** (`MZ2D`) vector/sprite ring for 2D UI graphics and dedicated **`"ui_mode": "webview"`** Stage/Modal shell for 3D game engines. | [Architecture](architecture.md#1-core-architectural-principles-and-ui-mode-split) |
| Mobile JIT / IAP restrictions | iOS blocks `MAP_JIT` & downloaded AOT (2.5.2); digital goods must use StoreKit IAP / Play Billing. | Pure-interpreter C++ Core Wasm (`WasmComputeEngine`); JSC/QuickJS worker; mandatory `apple_iap` / `google_play_billing` enforcement for mobile digital purchases. | [Architecture](architecture.md#c-core-wasm-and-mobile-realities) |
| Keychain/Keystore size misuse | Storing 16 MB `caps.kv` inside OS Keychain/Keystore causes slowdowns and transaction errors. | Store only a **32-byte wrapping DEK** in Keychain/Keystore/OS keyring; store encrypted payloads in SQLite/IndexedDB. | [Architecture](architecture.md#e-storage-encryption-architecture-fixing-keychainkeystore-misuse) |
| Backend auth & object capability | Client-supplied `ctx.user` is spoofable; ambient imports leak capabilities to `node_modules`. | Inject **`ctx.caps`** only via `setup(ctx)`; verify identity server-side with signed JWTs from **`ctx.caps.auth.getToken`**. | [SDK & UI Spec](sdk-and-ui-spec.md#ctxcapsauth-signed-identity-tokens) |
| Async bridge IME glitches & list bloat | Async worker edits break Vietnamese Telex/VNI & CJK IME; 10k-node lists breach node budgets. | **Host-owned `input`** (`expected_revision` check) + windowed **`scrollList`** with `onVisibleRangeChange`. | [SDK & UI Spec](sdk-and-ui-spec.md#host-owned-input-specification-fixing-ime-and-bridge-lag) |
| Fixed bitmasks & VDOM double diffing | Bitmasks break forward compatibility; React over binary patch wastes CPU. | **TLV binary command buffer** (`MZUI`/`MZMS`) + direct keyed **Shadow DOM** / native host adapters + atomic commits. | [Wire Protocol](wire-protocol.md#1-design-rationale) |
| Bundle extraction, SSRF & spam | Linear tar stalls cold start; 3xx redirects & tracking pixels bypass origin allowlists; card spam in `onMount`. | **Indexed Zstd `.mza`** + two-layer Ed25519 + kill-switch; per-hop redirect & post-DNS SSRF blocking; `user_gesture_token` gating for `chat`, `media`, and `payments`. | [Bundle & Security](bundle-and-security.md#1-indexed-mza-bundle-format-replacing-linear-zstd-tar) |
