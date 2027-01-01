# Team Poll Example (`ai.mezon.team-poll`)

Interactive team voting Capp authored in Rust with [`mezon-capp-sdk`](../../sdks/rust/mezon-capp-sdk) and compiled to Core WebAssembly (`dist/app.wasm`).

## Features Demonstrated
- **Retained UI via Wire v1 (`MZUI`):** `<scrollList>` with dynamic child creation and `REORDER_CHILDREN`, `<switch>`, `<modal>`, `<image src="asset://assets/icon.png">`, and `<icon>`.
- **Host-Owned IME Input:** Vietnamese `<input>` tracking `UiEvent.revision` and clearing safely via `SET_TEXT` with `expected_revision`.
- **Capabilities (`CapClient`):**
  - `kv_get` / `kv_set` (`poll_state` JSON persistence)
  - `chat_post_card` gated by `user_gesture_token`
  - `auth_get_token` + `net_fetch` for backend sync with signed EdDSA JWT

## Commands (from repo root)

```bash
node packages/cli/dist/src/cli.js build examples/team-poll
node packages/cli/dist/src/cli.js doctor examples/team-poll
node packages/cli/dist/src/cli.js dev examples/team-poll --port 4310
npm test
```
