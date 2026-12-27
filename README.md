# Mezon Capp SDK (`@mezon/capp-sdk`)

> **Golden Rule:** Share 1 UI contract, 1 SDK, and 1 bundle format — never share 1 renderer.

`@mezon/capp-sdk` enables developers to build interactive, capability-scoped capps once in TypeScript/TSX (with optional Phase 2 Core Wasm compute) and run them natively inside Mezon across **Web**, **Desktop (Rust GPUI)**, **Android (Jetpack Compose)**, and **iOS (UIKit / SwiftUI)** without embedding heavyweight per-panel WebViews.

---

## High-Level Architecture

```text
+------------------------------------------------------------------------------+
| Authoring Layer: @mezon/capp-sdk                                             |
|  - Layer 1: Fine-grained reactive TSX + Signals (closure-bound handler IDs)  |
|  - Layer 0: Retained tree & binary patch emitter (@mezon/capp-runtime)       |
|  - Phase 2: Optional Core Wasm compute module (narrow typed-array ABI)       |
+------------------------------------------------------------------------------+
                                      |
              Signed Indexed .mza Bundle (Zstd Chunks + TOC)
      (Developer Ed25519 + Mezon Registry Countersignature + SHA-256)
                                      v
+------------------------------------------------------------------------------+
| Isolated Sandbox Runtime (Zero DOM, Capability-Scoped via ctx.caps, Metered) |
|  - Web: Cross-Origin Sandboxed <iframe> (CSP connect-src 'none' + Watchdog)  |
|  - Desktop / Android / iOS: QuickJS-ng Worker (Memory Limit + Interrupts)    |
+------------------------------------------------------------------------------+
          |                                                       |
   Bi-Directional TLV Binary Wire Protocol            Phase 2 Side-Channel Ring
   (UI Patch Stream <-> Host Events / Cap RPC)        (surface2d Draw Commands)
   + Credit-Based Backpressure (No Idle Vsync)
          v                                                       v
+---------------------------------------------+   +----------------------------+
| Retained Native UI Host Adapters            |   | 2D Surface Escape Hatch    |
|  - Web: Direct Keyed DOM inside Shadow DOM  |   |  - Web: Canvas2D           |
|  - Desktop: Rust GPUI Entity + Taffy        |   |  - Desktop: GPUI / Skia    |
|  - Android: Jetpack Compose (@Stable Tree)  |   |  - Android: Canvas / Skia  |
|  - iOS: UIKit+Taffy or SwiftUI (Benchmarked)|   |  - iOS: CoreGraphics/Metal |
+---------------------------------------------+   +----------------------------+

+------------------------------------------------------------------------------+
| Phase 3 Separate Profile: "ui_mode": "webview" (Stage/Modal Only)            |
|  - Dedicated sandboxed HTML5/WebGL/WebGPU container for full 3D game engines |
|  - Explicitly isolated from chat-inline retained UI and QuickJS-ng            |
+------------------------------------------------------------------------------+
```

---

## Documentation Index

| Document | Description |
| :--- | :--- |
| [Architecture & Platform Runtimes](docs/architecture.md) | Explains the `retained` vs `webview` `ui_mode` split, the 4-target runtime matrix (Web, GPUI, Android, iOS), sandbox isolation, storage encryption, and cold-start/lifecycle rules. |
| [TypeScript SDK & UI Specification](docs/sdk-and-ui-spec.md) | Specifies the two-layer fine-grained TSX/Signals API, `ctx.caps` object-capability security, `caps.auth`, host-owned IME-safe `input`, virtualized `scrollList`, layout subset, design tokens, and a11y/RTL. |
| [Binary Wire Protocol & Backpressure](docs/wire-protocol.md) | Defines the versioned little-endian binary command buffer with TLV properties, atomic commits, reverse RPC/events, credit-based backpressure, host structural DoS limits, and Phase 2 `surface2d` ring commands. |
| [Bundle Format, Manifest & Security](docs/bundle-and-security.md) | Details the indexed `.mza` bundle format, revised `mezon.app.json` schema, host-enforced resource tiers, two-layer Ed25519 trust + kill-switch, and threat mitigations. |
| [Rollout, Tooling & Traceability](docs/rollout-and-tooling.md) | Covers pre-implementation de-risking spikes, phased roadmap, `mezon-sdk` CLI, cross-platform conformance suite, telemetry/quarantine, and traceability against the original draft. |

---

## Phased Delivery Summary

| Phase | Scope | Key Deliverables |
| :--- | :--- | :--- |
| **Phase 1: Retained UI Core** | Native chat apps, forms, polls, dashboards, workflows | Indexed `.mza` + two-layer Ed25519 signing + kill-switch; cross-origin sandboxed Web `<iframe>` + `QuickJS-ng` (Desktop/Mobile); TLV binary Wire Protocol + credit backpressure; fine-grained TSX SDK (`ctx.caps`, `caps.kv`, `caps.auth`, `caps.net`, `caps.chat`); 15 native UI primitives with host-owned `input`, virtualized `scrollList`, `Shadow DOM`, and `Taffy` parity. |
| **Phase 2: 2D Surface & Core Wasm** | Charts, audio meters, whiteboards, casual 2D games, heavy math | Side-channel `surface2d` vector/sprite draw-command ring (Canvas2D / Skia / CoreGraphics / GPUI paths); optional Core Wasm (MVP) compute module with narrow typed-array ABI (`wasmi` interpreter-bounded on iOS); `caps.media` (`sfu_audio_meter`). |
| **Phase 3: WebView Games & Payments** | Full 3D/engine HTML5 games & digital commerce | Separate `"ui_mode": "webview"` modal/stage runtime for Godot/Unity/WebGL/WebGPU games; `caps.payments` routed through Apple StoreKit IAP / Google Play Billing for digital goods. |

---

## Examples

| Example | Description |
| :--- | :--- |
| [Standup Bot](examples/standup-bot/src/app.tsx) | Minimal counter & standup note Capp demonstrating `createSignal`, `<For>`, `ctx.caps.kv`, and gesture-gated `ctx.caps.chat.postCard` (used by cross-platform conformance tests). |
| [Team Poll & Voting](examples/team-poll/README.md) | Full-featured Capp exercising `<scrollList>`, `<switch>`, `<modal>`, `<image src="asset://...">`, `<icon>`, `<divider>`, `<spacer>`, `inputRef`, `ctx.caps.kv`, `ctx.caps.auth`, `ctx.caps.net`, and `ctx.caps.chat`. |
