# Counter C Example (`ai.mezon.counter-c`)

Minimal freestanding C11 Channel App built with the single-header [`mezon_capp.h`](../../sdks/c/mezon_capp.h) SDK and compiled directly to Core WebAssembly (`dist/app.wasm`).

## Features Demonstrated
- **Freestanding C11 Wasm (`-nostdlib -O2 -mbulk-memory`):** Zero libc/WASI imports; exports `memory`, `capp_alloc`, `capp_dealloc`, `capp_mount`, and `capp_on_host_message`.
- **Static Commit Buffer (`g_commit`):** Emits `MZUI` Wire v1 commits using `mza_commit_init`, `mza_create_node`, `mza_patch_begin`/`end`, `mza_set_text`, and `mza_bind_handler`.
- **Capabilities:**
  - `MZA_CAP_KV` (`count` persistence across mounts)
  - `MZA_CAP_CHAT` (`Share Count` button gated by `user_gesture_token`)

## Commands (from repo root)

```bash
node packages/cli/dist/src/cli.js build examples/counter-c
node packages/cli/dist/src/cli.js doctor examples/counter-c
node packages/cli/dist/src/cli.js dev examples/counter-c --port 4310
npm run test:conformance
```
