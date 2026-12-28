# Mezon Capp SDK (`@mezon/capp-sdk`)

> **Golden Rule:** Share 1 UI contract, 1 SDK, and 1 bundle format — never share 1 renderer.

`@mezon/capp-sdk` lets developers build interactive, capability-scoped **Mezon Channel Apps (Capps)** once in TypeScript/TSX and run them natively inside Mezon across **Web**, **Desktop (Rust GPUI)**, **Android**, and **iOS** without embedding per-panel WebViews.

---

## Quick Start

```bash
# 1. Scaffold a new Channel App
npx @mezon/capp-cli init my-poll-app --id ai.mezon.my-poll
cd my-poll-app && npm install

# 2. Validate & run locally
npx mezon-sdk doctor .
npx mezon-sdk dev . --port 4310

# 3. Build & sign a distributable .mza bundle
npx mezon-sdk build .
npx mezon-sdk keygen --out dev.key.json
npx mezon-sdk sign dist/ai.mezon.my-poll.mza --dev-key dev.key.json --out dist/ai.mezon.my-poll.signed.mza
```

Read the full walkthrough in **[Getting Started Guide](docs/getting-started.md)**.

---

## Packages

| Package | Description |
| :--- | :--- |
| [`@mezon/capp-sdk`](packages/sdk) | TypeScript/TSX authoring API (`defineApp`, `createSignal`, `<For>`, `ctx.caps`) |
| [`@mezon/capp-cli`](packages/cli) | Developer CLI (`mezon-sdk init`, `dev`, `build`, `sign`, `keygen`, `doctor`) |
| [`@mezon/capp-runtime`](packages/runtime) | Retained UI tree reconciler, patch coalescing, and handler dispatch |
| [`@mezon/capp-wire`](packages/wire) | Versioned little-endian binary TLV Wire v1 (`MZUI`/`MZMS`) codec |
| [`@mezon/capp-bundle`](packages/bundle) | Signed indexed `.mza` (`MZA1`/`MZAS`) archive packer, reader, and manifest validator |
| [`@mezon/capp-host-web`](packages/host-web) | Web Shadow DOM renderer, capability broker, and browser-pure host export |

Native host runtime modules live under [`native/`](native/) (pure C/C++17 + vendored `QuickJS-ng`, C++ Flexbox layout, Core Wasm MVP fuel-metered interpreter, `.mza` reader, and AES-256-GCM KV), and mobile reference adapters under [`hosts/`](hosts/) (Swift direct C import on iOS and Kotlin/JNA on Android) both consume the single C-FFI ABI in [`mezon_capp_ffi.h`](include/mezon_capp_ffi.h) with zero JNI shims.

---

## High-Level Architecture

```text
+------------------------------------------------------------------------------+
| Authoring Layer: @mezon/capp-sdk                                             |
|  - Layer 1: Fine-grained reactive TSX + Signals (closure-bound handler IDs)  |
|  - Layer 0: Retained tree & binary patch emitter (@mezon/capp-runtime)       |
|  - Compute: Optional Core Wasm compute module (narrow typed-array ABI)       |
+------------------------------------------------------------------------------+
                                      |
              Signed Indexed .mza Bundle (Zstd Chunks + TOC)
      (Developer Ed25519 + Mezon Registry Countersignature + SHA-256)
                                      v
+------------------------------------------------------------------------------+
| Isolated Sandbox Runtime (Zero DOM, Capability-Scoped via ctx.caps, Metered) |
|  - Web: Cross-Origin Sandboxed <iframe> (CSP connect-src 'none' + Watchdog)  |
|  - Desktop / Android / iOS: QuickJS-ng / JSC Worker (Metered + Watchdog)     |
+------------------------------------------------------------------------------+
          |                                                       |
   Bi-Directional TLV Binary Wire Protocol            Side-Channel Binary Ring
   (UI Patch Stream <-> Host Events / Cap RPC)        (surface2d Draw Commands)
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
| **[Getting Started Guide](docs/getting-started.md)** | **Start here:** install, scaffold, write TSX, check with `doctor`, run `dev`, build `.mza`, sign, and launch in Mezon clients. |
| [Architecture & Platform Runtimes](docs/architecture.md) | `retained` vs `webview` `ui_mode`, 4-target runtime matrix, sandbox isolation, storage encryption, and lifecycle rules. |
| [TypeScript SDK & UI Specification](docs/sdk-and-ui-spec.md) | Reactive TSX/Signals API, `ctx.caps` object-capability security, IME-safe `input`, virtualized `scrollList`, tokens, and a11y/RTL. |
| [Binary Wire Protocol & Backpressure](docs/wire-protocol.md) | Versioned little-endian binary command buffer (`MZUI`/`MZMS`), TLV props, atomic commits, credits, and DoS limits. |
| [Bundle Format, Manifest & Security](docs/bundle-and-security.md) | Indexed `.mza` format (`MZA1`/`MZAS`), `mezon.app.json` schema, tier limits, two-layer Ed25519 trust + kill-switch. |
| [Rollout, Tooling & Traceability](docs/rollout-and-tooling.md) | Verification tooling, `mezon-sdk` CLI, cross-platform conformance suite, telemetry, and design traceability. |

---

## Examples

| Example | Description |
| :--- | :--- |
| [Standup Bot](examples/standup-bot/src/app.tsx) | Minimal counter & standup note Capp demonstrating `createSignal`, `<For>`, `ctx.caps.kv`, and gesture-gated `ctx.caps.chat.postCard`. |
| [Team Poll & Voting](examples/team-poll/README.md) | Full-featured Capp exercising `<scrollList>`, `<switch>`, `<modal>`, `<image src="asset://...">`, `<icon>`, `<divider>`, `<spacer>`, `inputRef`, `ctx.caps.kv`, `ctx.caps.auth`, `ctx.caps.net`, and `ctx.caps.chat`. |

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
