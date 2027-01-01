# Architecture & Platform Runtimes

[Back to README](../README.md)

This document defines the **Option 2 Hybrid WebAssembly (WAMR)** runtime architecture across all four Mezon client targets (**Web**, **Desktop Rust GPUI**, **Android**, and **iOS**), explains the separation between retained UI Capps and WebView games, and addresses security isolation, mobile App Store compliance, Android W^X, storage encryption, and lifecycle guarantees.

---

## 1. Core Architectural Principles and UI Mode Split

Capps fall into two distinct runtime categories separated via the manifest `ui_mode` field:

| Aspect | `"ui_mode": "retained"` | `"ui_mode": "webview"` |
| :--- | :--- | :--- |
| **Entry Format** | Core WebAssembly (`"entry": "dist/app.wasm"`) compiled from Rust, C, or C++. | Sandboxed HTML/JS/WebGL/WebGPU (`"entry": "dist/index.html"` or `index.html`). |
| **Use Cases** | Polls, standup bots, forms, Kanban cards, channel utilities, turn-based games, charts, 2D canvases (`surface2d`), remote call camera tiles (`videoTile`). | Full 3D/physics games, Godot/Unity/Babylon.js/Pixi exports, WebGL/WebGPU scenes. |
| **Placement** | Inline in chat threads, sidebars, popovers, modals. | Dedicated stage/modal container only (never inline in chat). |
| **Rendering** | Native host widgets (`Shadow DOM`, `GPUI`, `Compose`/`Views`, `UIKit`). | Host WebView / Sandboxed `<iframe>` with WebGL/WebGPU. |
| **Cold Start & RAM** | Target `< 50 ms` warm, `< 20 MB` RSS per instance. | Higher startup/memory overhead; strict single-active-stage limit (`maxActive = 1`). |

### Why `surface2d` Replaces Cross-Platform GPU Texture Bridging

Streaming raw 1080p@60Hz RGBA frames across a Wasm binary ring consumes ~500 MB/s of memory bandwidth, burning mobile battery, and Rust GPUI runs on **Metal** (macOS), **Blade/Vulkan** (Linux), and **DirectX** (Windows) without a single portable external GPU texture import API.

**Resolution:** [`surface2d`](wire-protocol.md#7-side-channel-binary-ring-surface2d-and-streams) provides a compact **2D Draw-Command List** (`CLEAR`, `SAVE`/`RESTORE`, `TRANSFORM`, `CLIP_RECT`, `FILL_RECT`, `STROKE_PATH`, `DRAW_TEXT`, `BLIT_ASSET`) sent over a decoupled binary ring (`MZ2D`) and rasterized natively via Canvas2D (Web), GPUI/Skia paths (Desktop), Android Canvas/Skia, and CoreGraphics/Metal (iOS). Full 3D/shader engines use `"ui_mode": "webview"` in a dedicated stage/modal shell.

---

## 2. Option 2 Hybrid Wasm 4-Target Runtime Matrix

All retained Capps run as **Core WebAssembly** implementing the `mezon_capp_v1` (`"mezon"`) ABI — there is **no `QuickJS-ng` engine** in the retained runtime. Native targets embed **WAMR 2.4.6** (`wasm-micro-runtime`) via CMake (`-DMEZON_WAMR_ROOT` override supported), exposing the active mode through `mza_host_wasm_engine_mode()` in [`include/mezon_capp_ffi.h`](../include/mezon_capp_ffi.h).

| Concern | Web | Desktop (Rust GPUI) | Android | iOS |
| :--- | :--- | :--- | :--- | :--- |
| **Retained Wasm Sandbox** | Browser `WebAssembly` via `WasmCappSandbox` in cross-origin sandboxed `<iframe>` (`CSP 'wasm-unsafe-eval'`, `connect-src 'none'`). | **WAMR 2.4.6**: `wamr-fast-jit` on `x86_64`/`AMD_64` (non-Windows); `wamr-fast-interp` on `arm64`/Windows. | **WAMR 2.4.6** via `libmezon_capp_ffi` (JNA; zero JNI shims): `wamr-fast-jit` on `x86_64`; `wamr-fast-interp` on `arm64`/`arm`. | **WAMR 2.4.6** via `libmezon_capp_ffi` (direct Swift C import): **`wamr-fast-interp` only — zero JIT compiled/linked**. |
| **Optional Compute (`integrity.wasm_compute`)** | Browser `WebAssembly` via `CoreWasmComputeRunner` (zero imports, typed-array ABI). | `WasmComputeEngine` on WAMR (strict **zero imports**, including blocking `"mezon"`, fresh instance per `invoke()`). | `WasmComputeEngine` on WAMR (strict zero imports, watchdog timeout mapped from `fuel_limit`). | `WasmComputeEngine` on WAMR Fast-Interpreter (strict zero imports; **no JIT / no downloaded AOT**). |
| **UI Renderer** | Direct keyed DOM applicator inside a **Shadow DOM** root (`<canvas>` for `surface2d`, muted `<video>` for `videoTile`). | GPUI `Entity` holding `HashMap<NodeId, HostNode>` + **Taffy** layout + scoped `FocusHandle`/`KeyContext` + host-direct `videoTile` slot. | Native Android Views / Jetpack Compose (`TextFieldState` / composing-safe `EditText`) + host video slot. | **UIKit** native controls (`UITextField` with `markedTextRange` IME guard) + `UIScrollView` + host video container. |
| **2D Surface (`surface2d`)** | `<canvas>` (Canvas2D) driven by `surface2d` (`MZ2D`) command ring. | GPUI canvas / Skia 2D draw-command replay. | Android `Canvas` / Skia draw-command replay. | CoreGraphics / Metal-backed `CALayer` draw-command replay. |
| **Storage & Auth** | Origin-isolated / host-proxied AES-GCM store + Host Auth Broker. | OS keyring per-app DEK wrapping + AES-256-GCM KV store + Host Auth Broker. | Android Keystore per-app DEK wrapping + AES-256-GCM KV store + Host Auth Broker. | iOS Keychain per-app DEK wrapping + AES-256-GCM KV store + Host Auth Broker. |

---

## 3. Critical Platform Details & Compliance

### A. Web Sandbox Isolation
1. Host the sandbox bootstrapper on a **dedicated, cookie-less cross-origin domain** inside an `<iframe sandbox="allow-scripts">` (never combine with `allow-same-origin` on a shared origin).
2. Enforce strict HTTP CSP on the sandbox document (`SANDBOX_CSP`):
   - `default-src 'none'; script-src 'self' 'unsafe-eval' blob: 'wasm-unsafe-eval'; connect-src 'none'; img-src 'none'; style-src 'none';` (`buildSandboxCsp({ enableWasm: true })` defaults to enabling `'wasm-unsafe-eval'`).
3. `WasmCappSandbox` validates `\0asm` magic, pre-parses section 5 initial memory pages against `maxHeapBytes`, verifies every import belongs to module `"mezon"`, enforces `capp_alloc` bounds and post-call linear memory ceilings, and forwards commits/capability calls over `postMessage`.
4. The host enforces a main-thread heartbeat watchdog to tear down unresponsive iframes.

### B. Compile-Time Option 2 Selection in WAMR 2.4.6
- **iOS (`IOS` or `CMAKE_SYSTEM_NAME STREQUAL "iOS"`) or `-DMEZON_WASM_FORCE_INTERP=ON`:**
  - `WAMR_BUILD_FAST_JIT=0`, `WAMR_BUILD_INTERP=1`, `WAMR_BUILD_FAST_INTERP=1`
  - `MEZON_WASM_ENGINE_MODE="wamr-fast-interp"`
  - Verified in CI by running `nm libmezon_capp_ffi_static.a | grep -i "fast_jit"` and asserting empty output.
- **Non-iOS `X86_64` / `AMD_64` (non-Windows):**
  - `WAMR_BUILD_FAST_JIT=1`, `WAMR_BUILD_INTERP=1`, `WAMR_BUILD_FAST_INTERP=0`
  - `MEZON_WASM_ENGINE_MODE="wamr-fast-jit"` (lazy compilation enabled; `asmjit` fetched automatically by WAMR).
- **Other non-iOS targets (`AARCH64` / `ARM` / Windows):**
  - `WAMR_BUILD_FAST_JIT=0`, `WAMR_BUILD_INTERP=1`, `WAMR_BUILD_FAST_INTERP=1`
  - `MEZON_WASM_ENGINE_MODE="wamr-fast-interp"` (WAMR 2.4.6 has no Fast-JIT backend on those targets).
- **Common Flags Across All Builds:**
  - `WAMR_BUILD_THREAD_MGR=1` (required so both `Mode_Fast_JIT` and `Mode_Fast_Interp` emit loop suspend checks interrupted by `wasm_runtime_terminate()` via `WasmWatchdog`).
  - `WAMR_BUILD_BULK_MEMORY=1`, `WAMR_BUILD_REF_TYPES=1`.
  - AOT, LLVM ORC JIT, SIMD, libc-builtin, WASI, app-framework, and multi-module are all disabled (`0`).

### C. App Store Compliance (iOS) & Android W^X
- **iOS App Store Guidelines 2.5.2 & 4.7:**
  - On iOS, `WAMR` is compiled exclusively in **Fast-Interpreter mode** with zero JIT code generators (`fast_jit` / `asmjit` / LLVM JIT) and zero downloaded AOT native machine code. All `.mza` bundles are signed Core Wasm bytecode interpreted inside a strict capability sandbox (`"mezon"` imports only).
  - If Apple App Review requires WebKit execution for specific third-party interactive experiences, Mezon retains **`WKWebView` (`"ui_mode": "webview"`)** as a fallback container.
- **Android W^X (Write XOR Execute):**
  - Modern Android targets restrict writable+executable pages from untrusted locations. WAMR `wamr-fast-interp` on `arm64`/`arm` avoids runtime code emission completely; on `x86_64` desktop/emulator targets where Fast-JIT runs, WAMR manages dedicated `mmap`/`mprotect` transitions strictly inside the host runtime.

### D. Native Host UI Renderer Rules
- **iOS & Android Shared C-FFI (`mezon_capp_ffi.h`):** Both mobile reference hosts ([MezonCappHost.swift](../hosts/ios/MezonCappHost.swift) and [MezonCappHost.kt](../hosts/android/MezonCappHost.kt)) consume the single C-FFI ABI exported by [`native/`](../native/) (`libmezon_capp_ffi`). Existing C-FFI signatures are preserved; `mza_host_wasm_engine_mode()` is strictly additive.
- **Web (`Shadow DOM` Direct Keyed DOM):** Applies binary opcodes directly to a `Map<NodeId, Element>` table inside a Shadow DOM root with zero virtual DOM double-diffing.
- **Desktop (Rust GPUI):** Retained `HashMap<NodeId, HostNode>` arena + **Taffy** layout + scoped `FocusHandle`/`KeyContext` + IME-safe text inputs.
- **Android (Compose) / iOS (UIKit):** Leaf-scoped state holders, `TextFieldState` / `markedTextRange` IME guards, and native virtualized scrolling (`LazyColumn` / `UIScrollView`).

### E. Storage Encryption Architecture
Never store multi-megabyte KV payloads directly inside iOS Keychain or Android Keystore:
1. Generate a random 256-bit Data Encryption Key (DEK) per `(user_id, app_id)`.
2. Wrap/store **only the 32-byte DEK** inside iOS Keychain / Android Keystore / OS Keyring.
3. Store up-to-16 MB (Standard) / 32 MB (Elevated) KV payloads inside per-app **AES-256-GCM encrypted SQLite** (native) or host-proxied encrypted storage (web), enforcing `kv_local_quota_mb` on write.

---

## 4. Lifecycle, Multi-Instance & Cold Start

- **Multi-Instance Isolation:** Every mount receives a unique `instanceId` with its own isolated Wasm linear memory, node tree, and handler table. Local KV storage is scoped by `(app_id, user_id)`.
- **Lifecycle Hooks (`mezon_capp_v1`):**
  - `capp_mount(cfg_ptr, cfg_len)` — initializes app state and emits initial `MZUI` tree.
  - `capp_on_host_message(msg_ptr, msg_len)` — handles `UI_EVENT`, `HOST_UPDATE`, `ACK_COMMIT`, `SURFACE_FRAME_TICK`, `CAP_RESULT`, `CAP_STREAM_CHUNK`, `CAP_CANCEL`.
  - `capp_on_timer(timer_id)` (optional) — triggered by `schedule_timer` (max 64 timers, repeat >= 50 ms).
  - `capp_unmount()` (optional) — best-effort cleanup before Wasm instance destruction.
- **Cold-Start Optimizations:** Prefetch manifest/signature metadata on hover, decode `asset://` directly from the indexed `.mza` archive (zero copy into Wasm linear memory), and load `integrity.wasm_compute` lazily on first `CapId.COMPUTE` invocation.
