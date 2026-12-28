# Architecture & Platform Runtimes

[Back to README](../README.md)

This document defines the runtime architecture across all four Mezon client targets (**Web**, **Desktop Rust GPUI**, **Android**, and **iOS**), explains the separation between retained UI capps and WebView games, and addresses security isolation, mobile App Store compliance, storage encryption, and lifecycle guarantees.

---

## 1. Core Architectural Principles and UI Mode Split

Capps fall into two fundamentally incompatible runtime categories. Trying to force full 3D game engines through a retained UI patch stream—or forcing simple chat utilities into per-panel WebViews—breaks performance, ergonomics, and security. Mezon cleanly splits them via the manifest `ui_mode` field:

| Aspect | `"ui_mode": "retained"` | `"ui_mode": "webview"` |
| :--- | :--- | :--- |
| **Use Cases** | Polls, standup bots, forms, Kanban cards, channel utilities, charts, 2D canvases (`surface2d`), remote call camera tiles (`videoTile`). | Full 3D/physics games, Godot/Unity/Babylon.js/Pixi exports, WebGL/WebGPU scenes. |
| **Placement** | Inline in chat threads, sidebars, popovers, modals. | Dedicated stage/modal container only (never inline in chat). |
| **Rendering** | Native host widgets (`Shadow DOM`, `GPUI`, `Compose`/`Views`, `UIKit`). | Host WebView / Sandboxed `<iframe>` with WebGL/WebGPU. |
| **Cold Start & RAM** | Target `< 50 ms` warm, `< 20 MB` RSS per instance. | Higher startup/memory overhead; strict single-active-stage limit (`maxActive = 1`). |

### Why `surface2d` Replaces Cross-Platform GPU Texture Bridging

A unified raw GPU surface across Web, Desktop, and Mobile fails for two concrete reasons:
1. **Pixel Ring Bandwidth:** Streaming raw 1080p@60Hz RGBA frames across a JS/Wasm binary ring consumes ~500 MB/s of memory bandwidth, burning mobile battery and saturating worker bridges.
2. **GPUI Graphics Backend Fragmentation:** Rust GPUI runs on **Metal** (macOS), **Blade/Vulkan** (Linux), and **DirectX** (Windows) without a single portable external GPU texture import API. Supporting zero-copy external GPU textures in Desktop alone would require three distinct native graphics bridges, plus WebGPU/Metal/Vulkan parity across mobile.

**Resolution:** [`surface2d`](wire-protocol.md#7-side-channel-binary-ring-surface2d-and-streams) provides a compact, retained/immediate **2D Draw-Command List** (`CLEAR`, `SAVE`/`RESTORE`, `TRANSFORM`, `CLIP_RECT`, `FILL_RECT`, `STROKE_PATH`, `DRAW_TEXT`, `BLIT_ASSET`) sent over a decoupled binary ring (`MZ2D`) and rasterized natively via Canvas2D (Web), GPUI/Skia paths (Desktop), Android Canvas/Skia, and CoreGraphics/Metal (iOS). Full 3D/shader engines use `"ui_mode": "webview"` in a dedicated stage/modal shell.

---

## 2. 4-Target Runtime Matrix

| Concern | Web | Desktop (Rust GPUI) | Android | iOS |
| :--- | :--- | :--- | :--- | :--- |
| **Logic Sandbox** | Cross-origin sandboxed `<iframe>` + strict CSP (`connect-src 'none'`) + main-thread watchdog. | `QuickJS-ng` on dedicated worker thread with `JS_SetMemoryLimit` and `JS_SetInterruptHandler`. | `QuickJS-ng` via shared C-FFI (`libmezon_capp_ffi` / `mezon_capp_ffi.h`, JNA in Kotlin; no JNI shims) with memory/interrupt limits. | `QuickJS-ng` (or `JavaScriptCore` fallback) via shared C-FFI (`libmezon_capp_ffi` / `mezon_capp_ffi.h`, direct Swift C import; App Store 4.7/2.5.2 compliant). |
| **Optional Compute** | Core Wasm (MVP) via `CoreWasmComputeRunner` (zero imports, typed-array ABI). | Core Wasm (MVP) via pure-interpreter `WasmComputeEngine` (`libmezon_capp_ffi`) with fuel metering. | Core Wasm (MVP) via C/C++ `WasmComputeEngine` interpreter (fuel-metered). | Core Wasm (MVP) via pure interpreter (`WasmComputeEngine`, fuel-metered; **no JIT / no downloaded AOT**). |
| **UI Renderer** | Direct keyed DOM applicator inside a **Shadow DOM** root (`<canvas>` for `surface2d`, muted `<video>` for `videoTile`). | GPUI `Entity` holding `HashMap<NodeId, HostNode>` + **Taffy** layout + scoped `FocusHandle`/`KeyContext` + host-direct `videoTile` slot. | Native Android Views / Jetpack Compose (`TextFieldState` / composing-safe `EditText`) + host video slot. | **UIKit** native controls (`UITextField` with `markedTextRange` IME guard) + `UIScrollView` + host video container. |
| **2D Surface (`surface2d`)** | `<canvas>` (Canvas2D) driven by `surface2d` (`MZ2D`) command ring. | GPUI canvas / Skia 2D draw-command replay. | Android `Canvas` / Skia draw-command replay. | CoreGraphics / Metal-backed `CALayer` draw-command replay. |
| **Storage & Auth** | Origin-isolated / host-proxied AES-GCM store + Host Auth Broker (`ctx.caps.auth`). | OS keyring per-app DEK wrapping + AES-256-GCM KV store + Host Auth Broker. | Android Keystore per-app DEK wrapping + AES-256-GCM KV store + Host Auth Broker. | iOS Keychain per-app DEK wrapping + AES-256-GCM KV store + Host Auth Broker. |

---

## 3. Critical Platform Details & Fixes

### A. Web Sandbox Isolation (Why a Same-Origin Worker Fails)
A standard `Worker` spawned from Mezon's main web origin (`https://app.mezon.ai`) **shares the parent origin** even though it lacks `window` and `document`. Malicious JS inside a same-origin Worker can still access Mezon's `IndexedDB`, `CacheStorage`, `BroadcastChannel`, and execute `fetch()` carrying Mezon's session cookies or CSRF tokens.

**Required Web Architecture:**
1. Host the sandbox bootstrapper on a **dedicated, cookie-less cross-origin domain** (e.g., `https://<app-hash>.sandbox.mezon-apps.net`) inside an `<iframe sandbox="allow-scripts">` (never add `allow-same-origin` if using a shared sandbox origin; if per-app origins are used, ensure zero cookies/credentials exist on that domain).
2. Enforce strict HTTP CSP on the sandbox document:
   - `default-src 'none'; script-src 'self' 'unsafe-eval' blob:; connect-src 'none'; img-src 'none'; style-src 'none';` (with `'wasm-unsafe-eval'` added only when `integrity.wasm_compute` or `ui_mode: "webview"` is enabled).
3. All capability calls (`kv`, `auth`, `net`, `chat`) and UI patches cross `MessageChannel` / `postMessage` to the Mezon host shell.
4. Because browsers do not expose per-worker heap enforcement APIs (`JS_SetMemoryLimit`), the host runs a **main-thread heartbeat watchdog**: if a sandbox fails to respond within `tick_timeout_ms`, the host tears down the `<iframe>` and marks the instance crashed.

### B. `QuickJS-ng` Across Desktop, Android & iOS
Using `QuickJS-ng` across all native targets provides deterministic ES2023+ semantics, tiny binary footprint (~600 KB), exact heap caps (`JS_SetMemoryLimit`), and preemptive execution termination (`JS_SetInterruptHandler`) without JIT memory pages.

**Tradeoffs & Constraints:**
- **`Intl` / ICU Footprint:** Bundling full ICU into QuickJS-ng adds 15–30 MB per binary. Do **not** ship full ICU in the sandbox. Expose compact host-resolved formatting primitives (`ctx.host.locale`, host date/number formatting helpers) and keep the sandbox JS footprint minimal.
- **Missing Browser Globals:** Provide explicit, minimal shims only for `TextEncoder`, `TextDecoder`, `console` (routed to host telemetry/dev tools), `setTimeout`/`clearTimeout` (metered), `queueMicrotask`, and `crypto.getRandomValues` (backed by host CSPRNG). Ban `eval`, `Function` constructor in production bundles, `fetch`, `XMLHttpRequest`, and `WebSocket` globals.
- **iOS App Store Guidelines 4.7 & 2.5.2:**
  - Validate early with a minimal App Store review prototype (see [Spike A](rollout-and-tooling.md#1-pre-implementation-de-risking-spikes)) whether shipping `QuickJS-ng` to run signed third-party `.mza` bundles passes Apple Review under Guideline 4.7 (HTML5/Capp software) and 2.5.2.
  - Keep a **JavaScriptCore (`JSContext`) adapter fallback** scoped cleanly behind the host JS runtime trait in case App Review requires WebKit/JSC on iOS.

### C. Core Wasm and Mobile Realities
- **Core Wasm (MVP) with Typed-Array ABI:** `integrity.wasm_compute` uses a Core Wasm (MVP) module with zero ambient imports and a narrow typed-array memory ABI (`alloc`, `dealloc`, `<fn>(in_ptr, in_len, out_ptr, out_cap) -> i32`) so it runs identically across browser `WebAssembly` and the native C/C++ pure interpreter (`WasmComputeEngine`).
- **iOS & Mobile Execution Constraints:** `MAP_JIT` is unavailable to third-party iOS apps, and Apple Guideline 2.5.2 prohibits downloading compiled native machine code. Consequently, mobile/native Core Wasm is strictly **interpreter-bound** (`WasmComputeEngine` with fuel metering) and **cannot fall back to downloaded native binaries**. Document clearly to developers that Wasm compute is intended for bounded deterministic kernels (e.g., chess engines, CRDT merges, physics steps), not unbounded heavy compute.

### D. Native Host UI Renderer Rules
- **iOS & Android Shared C-FFI (`mezon_capp_ffi.h`):** Both mobile reference hosts ([MezonCappHost.swift](../hosts/ios/MezonCappHost.swift) on iOS via Swift direct C import, and [MezonCappHost.kt](../hosts/android/MezonCappHost.kt) on Android via Kotlin/JNA) consume the exact same C-FFI ABI exported by [`native/`](../native/) ([`mezon_capp_ffi.h`](../include/mezon_capp_ffi.h) / `libmezon_capp_ffi`) with zero JNI `Java_*` shims.
- **Web (`Shadow DOM` Direct Keyed DOM):** Do **not** place React behind the binary patch stream; reconciling a virtual DOM over an already-diffed patch stream wastes CPU and causes double state drift. Render a thin `<CappHost>` wrapper that attaches a closed/open **Shadow DOM** root (for strict CSS encapsulation) and applies binary opcodes directly to a `Map<NodeId, Element>` table.
- **Desktop (Rust GPUI):**
  - Maintain a retained `HashMap<NodeId, HostNode>` arena inside a dedicated GPUI `Entity`, calling `cx.notify()` once per valid `END_COMMIT` / atomic frame commit.
  - Use GPUI's **Taffy** layout engine constrained to the [Portable Layout Subset](sdk-and-ui-spec.md#5-strict-portable-layout-subset).
  - Reuse Mezon Desktop's existing IME-safe text input component and virtualized `ListState` rather than reinventing text shaping.
  - Wrap the capp view in a scoped `FocusHandle` and `KeyContext` so capps cannot intercept global Mezon shortcuts (`Cmd/Ctrl+K`, `Esc` outside modal, navigation hotkeys).
- **Android (Jetpack Compose):**
  - Model retained nodes with `@Stable` snapshot-backed state holders so updates only recompose mutated leaf nodes.
  - Use `BasicTextField` backed by `TextFieldState` (Compose 1.7+) to preserve IME composition state without asynchronous cursor jumps.
  - Map `scrollList` directly to `LazyColumn`.
- **iOS (UIKit + Taffy/Yoga vs. SwiftUI):**
  - SwiftUI's type-erased `AnyView` trees, `TextField` first-responder/focus glitches, and non-deterministic dynamic list diffing can degrade rapidly under arbitrary runtime-mutated trees.
  - Benchmark **UIKit + Taffy/Yoga** against **SwiftUI (`@Observable` per-node)** during [Spike B](rollout-and-tooling.md#1-pre-implementation-de-risking-spikes) before committing the iOS renderer implementation.

### E. Storage Encryption Architecture (Fixing Keychain/Keystore Misuse)
iOS Keychain and Android Keystore are secure hardware-backed vaults designed for small cryptographic keys (< few KB)—**never** store a 16 MB general-purpose KV store directly inside Keychain or Keystore, which causes severe latency spikes, transaction size errors, and backup/migration issues.

**Correct Key-Wrapping Pattern (Desktop, Android, iOS):**
1. Generate a random 256-bit Data Encryption Key (DEK) per `(user_id, app_id)` on first write.
2. Wrap/store **only the 32-byte DEK** inside iOS Keychain / Android Keystore / OS Keyring (with app-scoped access control).
3. Store the actual up-to-16 MB `caps.kv` payload inside a per-app **SQLCipher / encrypted local SQLite or LMDB database** keyed by the unwrapped DEK, enforcing `kv_local_quota_mb` at write time.
4. On **Web**, store KV inside sandbox-origin `IndexedDB` (or host-proxied AES-GCM encrypted `IndexedDB` entries keyed per app when using opaque `sandbox="allow-scripts"` origins).

---

## 4. Lifecycle, Multi-Instance & Cold Start

### Multi-Instance Isolation
The same capp (`app_id`) may be mounted simultaneously in two different channels or side-by-side panels.
- Every mount receives a unique **`ctx.instanceId`** and its own isolated runtime instance (own JS heap/worker, own `NodeId` tree, own handler table).
- `ctx.caps.kv` (local) is scoped by `(app_id, user_id)` so persisted user preferences are shared across mounts of the same app, while in-memory UI state stays isolated per `ctx.instanceId`.
- Writes to `caps.kv` from concurrent instances are serialized through the host storage broker to avoid SQLite/IndexedDB lock races.

### Strict Lifecycle & Mobile Backgrounding Deadlines
On mobile OSes (especially iOS), background suspension happens within milliseconds.

| Lifecycle Hook | Trigger | Host Deadline & Behavior |
| :--- | :--- | :--- |
| `onMount` | Sandbox initialized & root tree ready | Asynchronous setup; initial UI should commit within cold-start budget. |
| `onHostUpdate` | Viewport, safe area, theme, locale, or visibility changes | Delivered via `HOST_UPDATE`; apps should avoid heavy synchronous work. |
| `onSuspend` | App backgrounded, tab hidden, or panel collapsed | **Hard `<= 200 ms` flush budget** on Mobile; sandbox interrupt fires if exceeded. |
| `onResume` | App returns to foreground / panel focused | Resumes event & `ACK_COMMIT` flow; re-emits `HOST_UPDATE` if environment changed. |
| `onUnmount` | Panel closed or user leaves channel | **Best-effort** cleanup (`<= 100 ms` grace) before sandbox teardown; never rely on `onUnmount` for critical saves. |

### Cold-Start Optimization Pipeline
1. **Prefetch on Intent:** Pre-fetch `mezon.app.json` and check signature/revocation metadata on channel open or capp card hover.
2. **Content-Hash Artifact Caching:** Cache extracted `.mza` chunks and pre-compiled `QuickJS-ng` bytecode (keyed by `(sha256_bundle, engine_bytecode_version)`) so repeat launches skip JS parsing.
3. **Host-Direct Asset Decoding:** UI icons and images referenced via `asset://` are decoded directly by the native host from the indexed `.mza` archive without copying bytes into the sandbox JS heap.
4. **Lazy Compute:** `wasm_compute` modules load, validate `\0asm` magic, and instantiate lazily on first `ctx.compute.invoke(...)` rather than blocking initial UI mount.
