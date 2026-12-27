# Rollout, Tooling & Traceability

[Back to README](../README.md) · [Architecture](architecture.md) · [Bundle & Security](bundle-and-security.md)

This document defines the pre-implementation validation spikes, phased engineering roadmap, developer CLI (`mezon-sdk`), conformance testing suite, production telemetry/quarantine loop, and a full traceability matrix linking every design fix back to the original specification.

---

## 1. Pre-Implementation De-Risking Spikes

Do **not** build all four host renderers or full tooling before validating the two highest-risk platform unknowns:

### Spike A: iOS App Store Review Gate (Guideline 4.7 & 2.5.2)
- **Goal:** Verify early with Apple App Review that embedding `QuickJS-ng` to execute Registry-signed third-party `.mza` mini-app bundles passes Guideline 4.7 (Mini-Apps / HTML5 software) and Guideline 2.5.2.
- **Deliverable:** Minimal iOS TestFlight / App Review build executing a signed `.mza` standup counter with zero JIT and Registry metadata.
- **Contingency:** Keep the native JS engine behind a thin host interface (`SandboxEngine` trait/protocol) so iOS can switch to Apple's `JavaScriptCore` (`JSContext`) if Review mandates WebKit/JSC.

### Spike B: 4-Platform Vertical Slice & IME / Layout Benchmark
- **Goal:** Prove cross-renderer layout parity and asynchronous `input` correctness across **Web (Shadow DOM)**, **Desktop (Rust GPUI + Taffy)**, **Android (Jetpack Compose)**, and **iOS (UIKit+Taffy vs. SwiftUI benchmark)**.
- **Test Criteria:**
  - Simulate a **100 ms worker bridge latency** and type continuous **Vietnamese Telex/VNI** and **CJK IME** compositions into `<input>` while background patches update sibling nodes—assert zero cursor jumps, zero dropped keystrokes, and zero composition cancellation.
  - Benchmark iOS dynamic tree churn (`500` nodes updated at 60 Hz) to select between **UIKit + Taffy/Yoga** and **SwiftUI (`@Observable`)**.

---

## 2. Phased Engineering Roadmap

| Phase | Deliverables | Exit Criteria |
| :--- | :--- | :--- |
| **Phase 1: Retained UI Core** | 1. `.mza` indexed packer + Ed25519 two-layer signing + revocation list.<br>2. Binary Wire Protocol v1 (`TLV`, atomic commits, credit backpressure, structural limits).<br>3. Cross-origin sandboxed Web `<iframe>` + `QuickJS-ng` host adapters.<br>4. `@mezon/miniapp-sdk` (Signals + TSX + `ctx.caps`, `kv`, `auth`, `net`, `chat`).<br>5. 15 core UI primitives across Web, GPUI, Compose, and iOS.<br>6. `mezon-sdk` CLI (`init`, `dev`, `build`, `sign`, `doctor`) + Conformance Suite. | Conformance golden-stream & layout snapshot suites pass 100% across all 4 targets; cold start `< 50 ms` warm on Desktop/Web; Spike A & B signed off. |
| **Phase 2: `surface2d` & Core Wasm** | 1. Side-channel `surface2d` draw-command ring + native renderers (Canvas2D, GPUI/Skia, Android Canvas, CoreGraphics).<br>2. Optional Core Wasm (MVP) runtime (`WebAssembly`, `wasmtime` metered, `wasmi` interpreter on mobile) with narrow typed-array ABI.<br>3. `ctx.caps.media` (`sfu_audio_meter`). | 60 Hz `surface2d` whiteboard/audio-meter runs smoothly without delaying UI button `ACK_COMMIT`; Wasm fuel limits halt infinite loops cleanly. |
| **Phase 3: WebView Games & Payments** | 1. Opt-in `"ui_mode": "webview"` dedicated stage/modal shell for full HTML5/WebGL/WebGPU game engines.<br>2. `ctx.caps.payments` with Apple StoreKit IAP / Google Play Billing for digital goods and host confirmation sheets. | Game bundles run strictly isolated in modal/stage containers; StoreKit & Play Billing passes mobile store compliance review. |

---

## 3. CLI (`mezon-sdk`) & Developer Experience

| Command | Purpose & Key Features |
| :--- | :--- |
| `mezon-sdk init` | Scaffolds a TypeScript/TSX mini-app template with valid `mezon.app.json`, ESLint rules banning ambient globals, and example conformance tests. |
| `mezon-sdk dev` | Launches a local **Multi-Target Host Simulator** supporting:<br>- Viewport presets (`compact` mobile, `regular` desktop, RTL toggle, `safeArea` insets, dark/light/high-contrast theme switching).<br>- Configurable bridge latency injection & simulated IME input testing.<br>- Hot Module Replacement (HMR) + source-map stack trace remapping.<br>- Live **Retained Tree & Wire Patch Inspector** showing commit sizes, node counts, `patch_apply_us`, and TLV opcodes. |
| `mezon-sdk build` | Runs deterministic TypeScript/TSX bundling, checks `sdk_api_version` & asset constraints, and emits an unsigned indexed `.mza` archive with per-chunk SHA-256 hashes. |
| `mezon-sdk sign` | Signs the `.mza` header/manifest/TOC with the developer's Ed25519 private key and optionally submits to the Mezon Registry for countersignature. |
| `mezon-sdk doctor` | Static + dynamic audit flagging:<br>- Banned browser/Node globals (`window`, `document`, `fetch`, `eval`).<br>- Unscoped capability access or missing `ctx.caps` usage.<br>- Missing `min_host_version` or invalid `mezon.app.json`.<br>- Oversized bundles/assets (`> 20 MB` total or `> 4 MB` asset).<br>- Large un-virtualized lists (recommending `<scrollList>`), hardcoded hex colors instead of semantic tokens, or commits exceeding `4 ms` / `256 KB`. |

---

## 4. Cross-Platform Conformance Suite

Because Mezon runs **4 distinct native UI renderers**, correctness requires automated parity verification:

1. **Golden Binary Patch-Stream Replay:**
   - A canonical sequence of binary commits + simulated `UI_EVENT`s runs against **Web (Shadow DOM)**, **Desktop (GPUI)**, **Android (Compose)**, and **iOS (UIKit/SwiftUI)** test hosts, asserting identical retained node trees, bound handlers, and final text/prop states.
2. **Wire-Protocol Fuzzing Suite:**
   - Feeds malformed packets (truncated headers, unknown `prop_id` TLV entries, `NaN` floats, `MOVE_NODE` cycles, `node_count > 3,000`, `depth > 64`, `commit_seq` gaps) into every host decoder—asserting zero panics, zero memory corruption, and clean atomic rollback.
3. **Cross-Renderer Layout & Geometry Snapshot Tests:**
   - Renders canonical fixture screens (forms, cards, nested `weight` rows, RTL layouts, safe-area insets) across all 4 engines and compares computed node bounding boxes (`x, y, w, h`) within bounded sub-pixel tolerance (`<= 2 dp`), catching Compose/SwiftUI/Taffy divergence early.
4. **IME & Async Concurrency Tests:**
   - Automated scenarios injecting out-of-order `SET_TEXT` patches during simulated Vietnamese/CJK IME composition and verifying `expected_revision` protects user input.

---

## 5. Production Telemetry & Automated Quarantine

All Mezon clients report lightweight, privacy-safe runtime metrics keyed by `(app_id, version_code, platform, host_version)`:

| Metric | Description | Quarantine Trigger Threshold (Example) |
| :--- | :--- | :--- |
| `cold_start_ms` | Time from user launch intent to first committed host paint. | Alert if p95 > `250 ms`. |
| `patch_apply_us` | Host-side wire decode + tree mutation + layout commit microseconds. | Alert if p99 > `4,000 us` (`4 ms`). |
| `dropped_frames` | UI frames missed during mini-app commits or Phase 2 `surface2d` playback. | Alert if > `5%` active frames dropped. |
| `sandbox_timeouts` | Count of `JS_SetInterruptHandler` fires or Web watchdog terminations. | Auto-quarantine if timeout rate > `2%` of sessions. |
| `invalid_patch_rejections` | Atomic commit validation failures (bounds, DAG cycle, NaN, oversized commit). | Immediate alert & auto-quarantine spike investigation. |
| `host_node_count_p99` | Peak active retained nodes per instance. | Alert approaching `3,000` ceiling (signals missing `scrollList`). |

Threshold breaches feed directly into the **Mezon Registry Revocation & Quarantine List**, allowing immediate remote disablement of faulty `(app_id, version_code)` releases.

---

## 6. Fixes vs. Original Design (Traceability Matrix)

| Original Draft Issue | Risk / Failure Mode | Revised Fix | Reference |
| :--- | :--- | :--- | :--- |
| Web sandbox used a same-origin Web Worker + origin IndexedDB | Shared origin with `app.mezon.ai` lets malicious code read Mezon's IndexedDB, CacheStorage, and cookies via `fetch()`. | Run Web logic inside a **cross-origin sandboxed `<iframe>`** (`sandbox="allow-scripts"`) on a cookie-less domain + strict CSP `connect-src 'none'` + watchdog `terminate()`. | [Architecture](architecture.md#a-web-sandbox-isolation-why-a-same-origin-worker-fails) |
| `ui.surface` assumed portable GPU textures / WebGPU + engine exports inside a DOM-less runtime | ~500 MB/s RGBA uploads; GPUI uses Metal/Vulkan/DX12 with no unified external texture API; game engines require DOM/WebGL. | Split `ui_mode`: Phase 2 **`surface2d`** vector/sprite command ring for 2D graphics; Phase 3 **`"ui_mode": "webview"`** modal/stage profile for full game engines. | [Architecture](architecture.md#1-core-architectural-principles-and-ui-mode-split) |
| Mobile assumed JIT/native Wasm fallback & generic `caps.payments` | iOS blocks `MAP_JIT` & downloaded AOT (Guideline 2.5.2); Guideline 4.7 governs dynamic JS; digital goods must use StoreKit IAP / Play Billing. | Add early **Spike A** iOS Review gate (`QuickJS-ng` + JSC fallback); mobile Wasm is strictly interpreter-bound (`wasmi`, Phase 2); payments route via IAP/Play Billing. | [Architecture](architecture.md#c-phase-2-core-wasm-and-mobile-realities) |
| Keychain/Keystore backed 16 MB `caps.kv` on Mobile | Keychain and Keystore are small secret vaults, not 16 MB databases; causes severe slowdowns and OS errors. | Store only a **32-byte wrapping DEK** in Keychain/Keystore/OS keyring; store the 16 MB KV in encrypted local SQLite/LMDB. Clarify `local` vs backend sync. | [Architecture](architecture.md#e-storage-encryption-architecture-fixing-keychainkeystore-misuse) |
| Missing backend authentication (`ctx.user` only) | Client-supplied `ctx.user` cannot be trusted by mini-app servers. | Add **`ctx.caps.auth.getToken({ audience })`** issuing short-lived Mezon-signed JWTs with pairwise `sub`. | [SDK & UI Spec](sdk-and-ui-spec.md#ctxcapsauth-signed-identity-tokens) |
| `import { caps }` ambient singleton + manual `ctx.render()` + string event IDs + I/O render stall | Violated zero-ambient-authority; full-tree diffing breaks 4 ms QuickJS budget; string handlers break closures; `await kv.set` stalled render. | Inject **`ctx.caps`** only via `setup(ctx)` (object-capability); adopt **Signals + TSX** (Layer 1 over Layer 0); typed closure handlers; optimistic state + serialized KV writes. | [SDK & UI Spec](sdk-and-ui-spec.md#1-two-layer-sdk-design) |
| Controlled `ui.input` & unbounded `scrollList` | Async bridge breaks Vietnamese Telex/VNI & CJK IME composition; 10k-node lists breach node budgets. | **Host-owned `input`** with monotonic `revision` (`SET_TEXT` `expected_revision` check); windowed **`scrollList`** with `onVisibleRangeChange`. | [SDK & UI Spec](sdk-and-ui-spec.md#host-owned-input-specification-fixing-ime-and-bridge-lag) |
| FlatBuffers + fixed bitmask `PATCH_PROPS` + wire string `keys[]` in `REORDER_CHILDREN` | High QuickJS allocation overhead; bitmasks break forward compatibility; string keys leaked onto wire. | Versioned **little-endian binary command buffer** + **`TLV` properties** (skip unknown `prop_id`s); keep reconciler `key`s in JS and send numeric `node_id: u32` only. | [Wire Protocol](wire-protocol.md#1-design-rationale) |
| Global `vsync` ticks + React behind Web patch stream + missing structural limits | Idle workers drain battery; React double-reconciles patch streams; malformed ops can crash/OOM host UI thread. | **Credit-based backpressure** (0 vsync when idle); direct keyed DOM in **Shadow DOM** on Web; atomic commit validation + hard host limits (`max_nodes`, DAG cycle check, `NaN` rejection). | [Wire Protocol](wire-protocol.md#5-demand-driven-credit-based-backpressure) |
| Linear Zstd tar `.mza`, self-declared `budgets`, missing SSRF/redirect/IP/gesture/pinning guards | Tar prevents random-access asset decoding; untrusted apps cannot set own limits; 3xx redirects/SSRF/tracking pixels/card spam/brittle 3P pinning left open. | **Indexed Zstd chunk `.mza`** + TOC + two-layer Ed25519 signing + kill-switch; **`requested_tier`** clamped by host ceilings; per-hop redirect & post-DNS private-IP SSRF checks; image proxy; `user_gesture_token` for `chat`; WebPKI TLS 1.3. | [Bundle & Security](bundle-and-security.md#1-indexed-mza-bundle-format-replacing-linear-zstd-tar) |
