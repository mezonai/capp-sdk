# Mezon Clan Chess (`ai.mezon.chess-match`)

Full **Mezon Clan Chess** Channel App ported from [`nccasia/clan-chess`](https://github.com/nccasia/clan-chess) into a retained-mode **Rust Core WebAssembly** Capp (`dist/app.wasm`, zero external crates, [`mezon-capp-sdk`](../../sdks/rust/mezon-capp-sdk)).

## Features

### On-Device Wasm Gameplay (Offline in `capp emu`)
- **Full FIDE Rules (`src/rules.rs`)**: Castling (including King-onto-own-Rook gesture), en passant, **4-piece Pawn Promotion modal (`Q / R / B / N`)**, checkmate, stalemate, threefold repetition, 50-move rule, FIDE Article 6.9 insufficient mating material, FEN/PGN, board flip, anti-slip move confirmation (`Confirm Move`), and premove queue (`Premove`).
- **4 AI Bot Personas (`src/ai.rs`)**: *Fluffy Chick (250)*, *Little Fox (600)*, *Prof. Owl (1500)*, and *Cosmic Dragon (2100)* using opening book + PST evaluation + time-bounded iterative-deepening Negamax/Alpha-Beta/Quiescence (`<= 12 ms` per Wasm callback), plus **Local 2P Pass-and-Play**, **Live Hint**, and **Undo/Takeback**.
- **59 ECO Openings (`src/openings.rs`), Post-Game Review & `Surface2d` Evaluation Bar**: Real-time ECO detection, live `MZ2D` White/Black evaluation bar, and chunked move-by-move accuracy analysis (`BOOK`/`BEST`/`GOOD`/`INACCURACY`/`MISTAKE`/`BLUNDER`).
- **40 Curated Tactical Puzzles (`src/puzzles.rs`)**: Tiered (`Starter`, `Tactics`, `Master`) + **Daily Puzzle**, multi-move forced opponent replies, lessons, star tracking persisted in encrypted device-local `CapId::Kv`, and Chat badge card sharing.
- **15-Question Adaptive Glicko-2 ELO Placement Test (`src/elo_test.rs`)**: 108 CC0 Lichess tactical & real-game decision positions (`548..2663` rating) with continuous centipawn-loss grading on Q4/Q8/Q12/Q15, `±RD` margin, Chess.com/Lichess/FIDE equivalents, and recommended AI tier.
- **Hall of Fame, Bilingual `EN / VI` & Quick Support Modal (`src/i18n.rs`)**: Kid Rank progression (`🌱..🐉`), 8 collectible Achievement Badges, instant `EN/VI` toggle, and in-app coach help modal.

### Companion Clan Chess HTTP Backend & Multi-Player Playground (`server/`)
- **Multi-Tenant Clan Lobby (`server/chess-server.ts`)**: `CapId::Auth` (`verifyMezonWebAppData` + 64-bit Snowflake-safe IDs + `401` auto-refresh), **Same Voice Room** peer spotlight, IME-safe member search, **1v1 & Open Challenges** across 8 Fischer time controls (`1+1`, `3+0`, `3+2`, `5+0`, `5+3`, `10+0`, `15+10`, `unlimited`) with atomic single-winner accept locks.
- **Server-Authoritative Fischer Clocks & ELO**: White clock paused before Move 1, Black starts on Move 1, Fischer increments, `180s` first-move auto-abort (`0` ELO change), FIDE 6.9 timeout draw adjudication, draw offer/accept/decline, spectator floating emoji/cheer reactions, Clan PvP ELO (`DEFAULT_ELO = 800`, `K=32`/`24`), and Test ELO Leaderboards.
- **Private Channel-less SFU Voice/Video (`capabilities.sfu_voice_room`)**: Join/leave match voice room, toggle mic/cam/screen share, and render opponent streams inside host-direct `<videoTile>` elements.

## Commands (from repo root)

```bash
# Offline standalone emulator (AI Bots, 40 Puzzles, ELO Test, Post-Game Analysis, KV persistence)
./cli/target/release/capp build examples/chess-match
./cli/target/release/capp doctor examples/chess-match
./cli/target/release/capp emu examples/chess-match --port 4310

# Interactive multi-player playground (Alice vs Bob + Charlie spectator + Clan Lobby + Voice/Video)
npm run build:ts
npm run dev:play --workspace=@mezon/example-chess-match

# Native Desktop GPUI preview
npm run dev:desktop --workspace=@mezon/example-chess-match

# Build & sign distributable .mza bundle
npm run build:mza --workspace=@mezon/example-chess-match

# Full verification suite (TS + Native WAMR + CLI + Cross-Platform Conformance + Headless Chrome E2E)
npm run build && npm test
```
