# Mezon Chess Match (Rust Wasm Capp + Auto-Login + Private Voice Room)

Full playable Turn-Based Chess Channel App authored in Rust ([`src/lib.rs`](./src/lib.rs)) with [`mezon-capp-sdk`](../../sdks/rust/mezon-capp-sdk), compiled to Core WebAssembly (`dist/app.wasm`), and packaged into a signed `.mza` bundle.

## Features
- **Standalone Rust Chess Client ([`src/lib.rs`](./src/lib.rs))**:
  - Legal move generation & validation in Rust (castling, en passant, promotion defaulting to `Q`, check/checkmate/stalemate/draw banners, selected-square highlight `[♙]`, legal-move dots `•`, illegal move rejection)
  - Authoritative game backend in [`server/chess-server.ts`](./server/chess-server.ts) reusing [`src/chess-engine.ts`](./src/chess-engine.ts) and `@mezon/capp-sdk/auth` (`verifyMezonWebAppData`)
  - Automatic seat assignment: 1st user -> White, 2nd user -> Black, 3rd+ users -> read-only **Spectator**
  - Repeating 1500 ms poll timer (`schedule_timer(1, 1500, true)`)
- **Auto-Login via Host Session (`CapId.AUTH` method `2`)**:
  - Exchanges Mezon's host session assertion against `POST <CHESS_API_ORIGIN>/v1/auth/mezon` and automatically refreshes expired tokens on HTTP `401`.
- **Private Channel-less SFU Voice/Video Room (`capabilities.sfu_voice_room`)**:
  - Join/leave a private match voice room, toggle mic, camera, and screen share, and view active opponent camera/screen streams inside host-direct `<videoTile>` elements.

## Interactive Local Playable Playground

From the `capp-sdk` workspace root:

```bash
npm run build:ts
npm run dev:play --workspace=@mezon/example-chess-match
```

Then open **http://127.0.0.1:4320/** in your browser to play **Alice (White)** vs **Bob (Black)** side-by-side inside sandboxed Wasm `<iframe>` + Shadow DOM hosts (`'wasm-unsafe-eval'`), mount a **Charlie (Spectator)** panel, test private voice/camera/screen sharing, simulate `401` auto-refresh, and post move cards to chat.

Pass `--port <port>` or `PORT=<port>` to use a custom port.

## Build & Sign Distributable `.mza` Bundle

```bash
npm run build:mza --workspace=@mezon/example-chess-match
```

Outputs `dist/ai.mezon.chess-match.mza` and `dist/ai.mezon.chess-match.signed.mza`.

## Automated Verification Tests

From the `capp-sdk` workspace root:

```bash
npm run build && npm test
```

Runs:
- Rules engine unit tests ([`test/chess-engine.test.ts`](./test/chess-engine.test.ts))
- Web `WasmCappSandbox` + Shadow DOM integration tests ([`test/chess-match.test.ts`](./test/chess-match.test.ts))
- Headless Chrome `.mza` E2E tests including Scholar's Mate, Spectator, Rematch, 401 refresh, and Private Voice Room ([`test/web-local.test.ts`](./test/web-local.test.ts))
- Native C/C++17 WAMR & Cross-Platform Chess Conformance tests (`--verify-chess-turns`)
