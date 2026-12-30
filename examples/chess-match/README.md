# Mezon Chess Match (Playable Turn-Based Capp + Auto-Login + Private Voice Room)

Full playable Turn-Based Chess Channel App built with `@mezon/capp-sdk` and bundled into a signed `.mza` package:

## Features
- **Complete Chess Rules Engine ([`src/chess-engine.ts`](./src/chess-engine.ts))**:
  - Legal move generation & validation on both client and authoritative server ([`server/chess-server.ts`](./server/chess-server.ts))
  - Pawns (single/double push, captures, **en passant**, back-rank **promotion** selector to `Q/R/B/N`)
  - Knights, Bishops, Rooks, Queens, Kings (**kingside `O-O` and queenside `O-O-O` castling** with check & transit validation)
  - Pin & king-safety enforcement, check detection, **checkmate**, **stalemate**, **50-move rule**, and **insufficient material** draws
  - Standard Algebraic Notation (**SAN**) move history (`1. e4 e5 ...`), captured piece trays, material balance (`+3`), board flip toggle, **Resign**, and **Rematch**
  - Automatic seat assignment: 1st user -> White, 2nd user -> Black, 3rd+ users -> read-only **Spectator**
- **Auto-Login via Host Session (`defineApp({ auth: { autoLogin: true, loginUrl } })`)**:
  - Exchanges Mezon's `/mezon.api.Mezon/GenerateHashChannelApps` assertion (`CapId.AUTH` method `2`) verified with `verifyMezonWebAppData` (`@mezon/capp-sdk/auth`) and automatically refreshes expired tokens on `401`.
- **Private Channel-less SFU Voice/Video Room (`capabilities.sfu_voice_room`)**:
  - Join a private match voice room (`ctx.caps.media.joinVoiceRoom`), toggle mic, camera, and screen share, and view opponent camera/screen streams inside host-direct `<videoTile>` elements (invisible outside the Capp).

## Interactive Local Playable Playground

From the `capp-sdk` workspace root:

```bash
npm run build:ts
npm run dev:play --workspace=@mezon/example-chess-match
```

Then open **http://127.0.0.1:4320/** in your browser to play **Alice (White)** vs **Bob (Black)** side-by-side inside real sandboxed Shadow DOM `.mza` hosts, mount a **Charlie (Spectator)** panel, test the private voice/camera/screen room, test `401` auto-refresh, and post move cards to chat.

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
- Web Shadow DOM integration tests ([`test/chess-match.test.ts`](./test/chess-match.test.ts))
- Headless Chrome `.mza` E2E tests including Scholar's Mate, Spectator, Rematch, 401 refresh, and Private Voice Room ([`test/web-local.test.ts`](./test/web-local.test.ts))
- Native C++ QuickJS-ng & Cross-Platform Chess Conformance tests
