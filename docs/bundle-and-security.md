# Bundle Format, Manifest & Security Architecture

[Back to README](../README.md) · [Architecture](architecture.md) · [Rollout & Tooling](rollout-and-tooling.md)

Every Mezon Capp is packaged as a signed, indexed `.mza` archive containing Core WebAssembly bytecode (`dist/app.wasm` for `"ui_mode": "retained"`), declarative permissions, and host-enforced resource ceilings.

---

## 1. Indexed `.mza` Bundle Format (`MZA1`)

```text
+-------------------------------------------------------------------+
| 1. Fixed Magic Header (24 bytes)                                  |
|    - magic: "MZA1" (4B) | format_version: u16 | flags: u16        |
|    - manifest_offset: u64 | toc_offset: u64                       |
+-------------------------------------------------------------------+
| 2. Manifest Block                                                 |
|    - Canonical UTF-8 mezon.app.json                               |
+-------------------------------------------------------------------+
| 3. File Table of Contents (TOC)                                   |
|    - entry_count: u32                                             |
|    - Per entry: canonical_path, chunk_offset, compressed_size,    |
|      uncompressed_size, sha256[32], compression_codec (0=raw,1=zstd)
+-------------------------------------------------------------------+
| 4. Individually Compressed Data Chunks                            |
|    - dist/app.wasm (Core Wasm retained entry, Zstd frame)         |
|    - assets/icon.png (raw or Zstd)                                |
|    - dist/sim.wasm (optional zero-import compute module)          |
+-------------------------------------------------------------------+
| 5. Signature Trailer                                              |
|    - developer_key_id[16] | developer_sig: Ed25519 (64B)          |
|    - registry_key_id[16]  | registry_sig:  Ed25519 (64B)          |
|    - signed_digest: SHA-256 over Header + Manifest + TOC          |
+-------------------------------------------------------------------+
```

### Extraction & Wasm Validation Rules
Before instantiating any `.wasm` module:
1. **Header & Signature Verification First:** Verify `developer_sig` and `registry_sig` against `signed_digest` before reading TOC chunks.
2. **Strict Path Canonicalization:** Reject `..`, leading `/`, `\`, control characters, NUL bytes, symlinks, and duplicate paths.
3. **Anti-Zip-Bomb Caps:** Enforce exact declared `uncompressed_size`, `4 MB` per asset, and tier bundle ceilings (`20 MB` standard / `40 MB` elevated).
4. **Per-Chunk SHA-256 Verification:** Verify SHA-256 before passing bytes to WAMR or browser `WebAssembly.compile`.
5. **Retained Entry `.wasm` & Import Policy:**
   - Reject `"ui_mode": "retained"` unless `entry` ends with `.wasm` (enforced in `packages/bundle/src/manifest.ts`, `native/src/bundle.cpp`, and `packages/host-web/src/browser.ts`).
   - Verify Core Wasm magic `\0asm` version `1`.
   - Pre-parse Wasm section 5 (Memory) and reject `init_pages > max_heap_pages` **before** compilation (preventing WAMR/browser over-allocation before load).
   - Retained `entry` modules may import **only** from module `"mezon"` (8 ABI functions).
   - `integrity.wasm_compute` modules must declare **zero imports** (blocking `"mezon"` as well).

---

## 2. `mezon.app.json` Schema

```json
{
  "id": "ai.mezon.standup-bot",
  "version": "1.2.0",
  "version_code": 12,
  "sdk_api_version": 1,
  "min_host_version": "2.4.0",
  "ui_mode": "retained",
  "entry": "dist/app.wasm",
  "requested_tier": "standard",
  "capabilities": {
    "kv_local_quota_mb": 4,
    "auth_audiences": ["https://api.example.com"],
    "network_allowlist": ["https://api.example.com"],
    "image_proxy_allowlist": [],
    "chat_card_post": true,
    "sfu_audio_meter": false,
    "sfu_remote_video": false,
    "sfu_voice_room": false,
    "payments": false,
    "camera": false,
    "audio": false,
    "wallet_send_token": false
  },
  "assets": {
    "icon": "assets/icon.png"
  },
  "integrity": {
    "hash_algorithm": "sha256",
    "wasm_compute": null
  }
}
```

- **`ui_mode`**: `"retained"` (`entry` must end with `.wasm`) or `"webview"` (`entry` `.html` in dedicated stage/modal shell).
- **`requested_tier`**: `"standard"` (default) or `"elevated"` (Registry-reviewed). Ceilings are always clamped by the host.

---

## 3. Host-Enforced Resource Ceilings by Tier

| Resource / Limit | `"standard"` Tier | `"elevated"` Tier | Enforcement Mechanism |
| :--- | :--- | :--- | :--- |
| `max_heap_mb` | `32 MB` | `64 MB` | Wasm section-5 pre-check + WAMR memory cap / `WasmCappSandbox` linear memory cap. |
| `frame_patch_ms` | `4 ms` | `6 ms` | Host telemetry + throttling / quarantine after repeated overruns. |
| `tick_timeout_ms` | `50 ms` | `100 ms` | WAMR `WasmWatchdog` (`wasm_runtime_terminate()` + `WAMR_BUILD_THREAD_MGR=1`); Web heartbeat watchdog. |
| `max_nodes` | `3,000` | `8,000` | Wire protocol validator. |
| `max_video_tiles` | `4` (`0` if disabled) | `9` (`0` if disabled) | Wire protocol validator. |
| `max_tree_depth` | `64` | `96` | Wire protocol validator. |
| `max_kv_mb` | `16 MB` | `32 MB` | AES-256-GCM SQLite / browser KV quota enforcement. |
| `max_bundle_uncompressed_mb` | `20 MB` | `40 MB` | `.mza` TOC & decompressor cap. |

---

## 4. Two-Layer Trust, Key Rotation & Kill-Switch

1. **Developer Signature (`developer_sig`):** Local Ed25519 signature via `capp-cli sign`.
2. **Mezon Registry Countersignature (`registry_sig`):** Countersigned after static audit (`capp-cli doctor`), Wasm import inspection, and review. Production clients reject un-countersigned bundles.
3. **Key Rotation Hierarchy:** Clients pin an offline Root Ed25519 Public Key and accept signed intermediate Registry keys.
4. **Anti-Downgrade & Remote Kill-Switch:** Clients persist highest seen `version_code` per `id` and check the signed Revocation & Quarantine List (`app_id`, `max_revoked_version_code`, `reason`).

---

## 5. Comprehensive Threat Model & Mitigations

| Threat Vector | Attack Scenario | Mitigation |
| :--- | :--- | :--- |
| **Forbidden Wasm Imports / Host Escape** | `.wasm` imports `wasi_snapshot_preview1`, `env`, or browser globals to read files/network directly. | Pre-instantiation import audit rejects every module outside `"mezon"` (and requires zero imports for `wasm_compute`). |
| **Web Origin Escape** | Malicious code in same-origin Worker accesses Mezon cookies/IndexedDB. | Run `WasmCappSandbox` inside a cookie-less cross-origin `<iframe sandbox="allow-scripts">` with strict CSP (`connect-src 'none'`, `'wasm-unsafe-eval'`). |
| **Infinite Wasm Loop / CPU Starvation** | Guest executes `loop {}` to freeze UI thread. | Off-thread WAMR execution with `WAMR_BUILD_THREAD_MGR=1` suspend checks interrupted by `WasmWatchdog` calling `wasm_runtime_terminate()`. |
| **Wasm Memory Bomb** | Module declares `memory 1000` (64 MiB) or grows past cap via `memory.grow`. | Section 5 pre-parser rejects oversized initial pages before compilation; WAMR & `WasmCappSandbox` enforce post-call linear memory ceilings. |
| **SSRF / 3xx Redirect / DNS Rebinding** | Allowed domain redirects to `127.0.0.1` or `169.254.169.254`. | `CAP_ID.NET` enforces HTTPS-only, exact `network_allowlist`, per-hop `3xx` checks, and post-DNS IP blocking before connect. |
| **Unsolicited Chat Card Spam / Unauthorized Media** | Guest calls `postCard` or `joinVoiceRoom` in `capp_mount` or a timer. | Requires fresh single-use `user_gesture_token` (`<= 5 s` TTL) plus rate limits. |
| **Identity Spoofing** | Guest sends spoofed `displayName`/`userId` to backend. | Backends verify Mezon-signed EdDSA JWT (`CapId.AUTH` method 1) or HMAC-signed `webAppData` (`CapId.AUTH` method 2 via `@mezon/capp-sdk/auth`). |
| **Host UI Thread OOM / Stack Overflow** | Malformed `MZUI` commit with >3,000 nodes, cycles, or `NaN` sizes. | Atomic staging validation before touching live host widgets. |
| **Mobile App Store Rejection (2.5.2 / 4.7)** | Dynamic native code generation (`MAP_JIT`) or downloaded AOT binaries on iOS. | The hybrid runtime compiles WAMR on iOS strictly in `wamr-fast-interp` mode (`WAMR_BUILD_FAST_JIT=0`, verified zero `fast_jit` symbols in static library); digital goods require `apple_iap` / `google_play_billing`; `WKWebView` retained as fallback. |

---

## 6. Runtime Permission Approval & Wallet Transfer Policy

Manifest capabilities `camera`, `audio`, and `wallet_send_token` default to `false` (`sfu_voice_room: true` implies `camera` and `audio`; `sfu_audio_meter: true` implies `audio`). Declaring a capability only makes its permission scope requestable at runtime — it does **not** grant access automatically:

1. **Runtime Scopes (`CapId.PERMISSIONS = 9`):**
   - `camera`, `audio`, and `wallet.send_token` report `"undeclared"`, `"prompt"`, `"granted"`, or `"denied"`.
   - `request({ scope, reason? })` requires a manifest declaration and a fresh single-use `user_gesture_token` (`<= 5 s`).
   - `"once"` grants are **consumed on the first capability use** (returning the scope to `"prompt"` afterward). `"always"` grants persist until explicitly revoked by the user or guest (`revoke`).
   - `camera` capture (`CapId.MEDIA` method `2` with `source: "camera"`) **fails closed** when permission is `"prompt"` and no prompt delegate is configured, or when `"denied"` / `"undeclared"`. Denied `audio` or `camera` grants also block `sfu_audio_meter` and `sfu_voice_room` join/enable calls.
2. **Wallet Token Transfers (`CapId.WALLET = 10`):**
   - Requires `capabilities.wallet_send_token: true`, a valid `user_gesture_token`, and a granted `wallet.send_token` permission (never silently bypassed).
   - **Strict input validation:** `recipientId` must be non-empty (`<= 128` chars, no control chars); `amount` must be a positive base-10 integer string (`1..18` digits — floats like `12.5` are rejected); `token` is normalized to uppercase (`[A-Z0-9_-]{2,16}`); `memo` is capped at `256` chars; `purpose` is one of `p2p`, `tip`, `physical_good`, `digital_good`.
   - **Idempotency & conflict detection:** Replaying an `idempotencyKey` with identical parameters returns the cached receipt without re-prompting; reusing the key with mismatched parameters (including concurrently while in flight) is rejected with `INVALID_ARGS`.
   - **Mandatory per-transfer confirmation:** Every non-cached `wallet.sendToken` call requires an explicit host confirmation sheet showing recipient, amount, token, purpose, memo, and idempotency key — even when `wallet.send_token` is granted with mode `"always"`.
   - **Mobile store compliance:** On `ios` and `android`, `purpose: "digital_good"` is blocked via `CapId.WALLET`; apps must use `CapId.PAYMENTS` (`apple_iap` / `google_play_billing`).
