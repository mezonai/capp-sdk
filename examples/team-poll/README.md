# Team Poll Example (`ai.mezon.team-poll`)

Interactive team voting Capp built with `@mezon/capp-sdk`.

## Features Demonstrated
- **Retained Reactive UI:** `createSignal`, `createMemo`, `batch`, `<For>`, `<Show>`, `<scrollList>`, `<switch>`, `<modal>`, `<image src="asset://...">`, `<icon>`, `<spacer>`, `<divider>`.
- **Host-Owned IME Input:** `<input>` with `inputRef` imperative reset guarded by monotonic `revision`.
- **Capabilities (`ctx.caps`):**
  - `ctx.caps.kv` for serialized local poll persistence
  - `ctx.caps.chat.postCard` gated by `user_gesture_token`
  - `ctx.caps.auth.getToken` + `ctx.caps.net.fetch` for backend sync with signed EdDSA JWT

## Commands (from repo root)

```bash
node packages/cli/dist/src/cli.js doctor examples/team-poll
node packages/cli/dist/src/cli.js build examples/team-poll
node packages/cli/dist/src/cli.js dev examples/team-poll --port 4310
npm test
```
