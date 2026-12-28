# Bundle Format, Manifest & Security Architecture

[Back to README](../README.md) · [Architecture](architecture.md) · [Rollout & Tooling](rollout-and-tooling.md)

Every Mezon capp is packaged as a signed, indexed `.mza` archive with declarative permissions and host-enforced resource ceilings.

---

## 1. Indexed `.mza` Bundle Format (Replacing Linear Zstd Tar)

A linear `.tar.zst` archive forces the client to decompress the entire archive sequentially just to read `mezon.app.json` or decode a single UI icon (`asset://icon.png`), hurting cold-start latency and memory usage.

Instead, `.mza` uses a **random-access indexed Zstd container** with per-file compression and cryptographic integrity hashes:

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
|    - Per entry:                                                   |
|      * canonical_path (UTF-8, relative, normalized)               |
|      * chunk_offset: u64 | compressed_size: u32                   |
|      * uncompressed_size: u32 | sha256: [u8; 32]                  |
|      * compression_codec: u8 (0=raw, 1=zstd)                      |
+-------------------------------------------------------------------+
| 4. Individually Compressed Data Chunks                            |
|    - dist/logic.bundle.js (Zstd frame)                            |
|    - assets/icon.png (stored raw or Zstd)                         |
|    - dist/sim.wasm (Core Wasm compute, loaded lazily on first invoke)|
+-------------------------------------------------------------------+
| 5. Signature Trailer                                              |
|    - developer_key_id: [u8; 16] | developer_sig: Ed25519 (64B)    |
|    - registry_key_id:  [u8; 16] | registry_sig:  Ed25519 (64B)    |
|    - signed_digest: SHA-256 over Header + Manifest + TOC          |
+-------------------------------------------------------------------+
```

### Extraction & Read Hardening Rules
Before executing any JavaScript or loading any asset, the host bundle reader enforces:
1. **Header & Signature Verification First:** Verify both `developer_sig` and `registry_sig` against `signed_digest` before reading TOC entries or decompressing chunks.
2. **Strict Path Canonicalization:** Reject any TOC entry containing `..`, leading `/`, backslashes (`\`), control characters, NUL bytes, symlinks, or duplicate paths.
3. **Anti-Zip-Bomb Decompression Caps:** Track exact streamed byte output against `uncompressed_size` and abort immediately if a chunk exceeds its declared TOC `uncompressed_size`, `4 MB` per single asset, or `20 MB` total bundle limit.
4. **Per-Chunk SHA-256 Verification:** Verify every read chunk's SHA-256 against its TOC entry before passing JS bytes to `QuickJS-ng`/Web `<iframe>` or asset bytes to image decoders.

---

## 2. Revised `mezon.app.json` Schema

The manifest declares app identity, version constraints, UI mode, capabilities, and requested resource tier. Note that `budgets` from early drafts are replaced by **`requested_tier`**—resource limits are enforced by the host, never self-declared as authoritative ceilings by untrusted apps.

```json
{
  "id": "ai.mezon.standup-bot",
  "version": "1.2.0",
  "version_code": 12,
  "sdk_api_version": 1,
  "min_host_version": "2.4.0",
  "ui_mode": "retained",
  "entry": "dist/logic.bundle.js",
  "requested_tier": "standard",
  "capabilities": {
    "kv_local_quota_mb": 4,
    "auth_audiences": ["https://api.example.com"],
    "network_allowlist": ["https://api.example.com"],
    "image_proxy_allowlist": ["https://cdn.example.com"],
    "chat_card_post": true,
    "sfu_audio_meter": false,
    "sfu_remote_video": false,
    "payments": false
  },
  "assets": {
    "icon": "assets/icon.png",
    "preload": ["assets/badge.png"]
  },
  "integrity": {
    "hash_algorithm": "sha256",
    "wasm_compute": null
  }
}
```

### Field Reference
- **`id`**: Reverse-DNS unique app identifier bound to the developer's signing key in the Mezon Registry.
- **`version` / `version_code`**: Human-readable SemVer plus a strictly monotonic integer `version_code`. Hosts refuse downgrades to lower `version_code`s for an installed/cached `id`.
- **`sdk_api_version` / `min_host_version`**: Ensures older Mezon clients prompt users to upgrade cleanly instead of failing mid-session on unsupported primitives or capabilities.
- **`ui_mode`**: `"retained"` (native retained UI + `surface2d`) or `"webview"` (dedicated stage/modal game shell with optional `"webview": { "presentation": "stage" | "modal", "webgl": true, "webgpu": false }`).
- **`requested_tier`**: `"standard"` (default for all third-party apps) or `"elevated"` (requires explicit Mezon Registry review).
- **`capabilities`**: Declarative least-privilege permissions:
  - `kv_local_quota_mb`: Requested local encrypted KV quota (clamped to tier ceiling).
  - `auth_audiences`: Allowed `aud` targets for `ctx.caps.auth.getToken`.
  - `network_allowlist`: Exact HTTPS/WSS origins permitted via `ctx.caps.net`.
  - `image_proxy_allowlist`: External image origins allowed through the host media proxy (empty `[]` restricts images to `asset://` bundled assets).
  - `chat_card_post`: Enables user-gesture-gated `ctx.caps.chat.postCard`.
  - `sfu_audio_meter`: Opt-in RMS voice level feed via `ctx.caps.media`.
  - `sfu_remote_video`: Opt-in host-direct remote call camera display via `ctx.caps.media` + `<videoTile>` (defaults to `false`; read-only and always muted).
  - `payments`: Opt-in native commerce capability via `ctx.caps.payments`.

---

## 3. Host-Enforced Resource Ceilings by Tier

Capps **cannot raise their own sandbox limits** via manifest configuration. The host looks up `requested_tier` (verified against the Registry-signed manifest) and enforces hard ceilings:

| Resource / Limit | `"standard"` Tier Ceiling | `"elevated"` Tier Ceiling (Reviewed) | Enforcement Mechanism |
| :--- | :--- | :--- | :--- |
| `max_heap_mb` | `32 MB` | `64 MB` | `JS_SetMemoryLimit` (`QuickJS-ng`); page/process cap + watchdog on Web. |
| `frame_patch_ms` | `4 ms` | `6 ms` | Host telemetry + automatic throttling / crash after repeated overruns. |
| `tick_timeout_ms` | `50 ms` | `100 ms` | `JS_SetInterruptHandler` (`QuickJS-ng`); Web main-thread heartbeat `terminate()`. |
| `max_nodes` | `3,000` | `8,000` | Wire protocol validator rejects commits exceeding count. |
| `max_video_tiles` | `4` (`0` if `sfu_remote_video` false) | `9` (`0` if `sfu_remote_video` false) | Wire protocol validator rejects commits exceeding active `<videoTile>` cap. |
| `max_tree_depth` | `64` | `96` | Wire protocol validator rejects deep nesting. |
| `max_kv_mb` | `16 MB` | `32 MB` | Encrypted SQLite/LMDB write quota check (`kv_local_quota_mb` clamped here). |
| `max_bundle_uncompressed_mb` | `20 MB` | `40 MB` | `.mza` TOC & decompressor hard cap. |

---

## 4. Two-Layer Trust, Key Rotation & Remote Kill-Switch

1. **Developer Signature (`developer_sig`):** Developer signs the bundle locally via `mezon-sdk sign` using their Ed25519 keypair registered to `app_id`. Proves origin authenticity.
2. **Mezon Registry Countersignature (`registry_sig`):** Upon automated static checks (`doctor`), capability review, and submission, the Mezon Registry countersigns `(Header + Manifest + TOC)`. Clients **refuse** un-countersigned `.mza` bundles in production (local `mezon-sdk dev` only runs in explicit developer mode with visible dev warning banners).
3. **Key Rotation Hierarchy:** Mezon clients pin a small offline **Root Ed25519 Public Key** and verify short-lived **Intermediate Registry Signing Keys** distributed via signed key manifests—allowing zero-downtime key rotation without forcing client app updates.
4. **Anti-Downgrade & Remote Kill-Switch (Revocation List):**
   - Clients persist the highest seen `version_code` per `id` and refuse older bundles.
   - Mezon clients periodically fetch a compact **Signed Revocation & Quarantine List** containing `(app_id, max_revoked_version_code | exact_version_code, reason)`. If a security bug, infinite loop, or policy abuse is detected, Mezon can remotely quarantine a bad version within minutes without waiting for app-store client releases.

---

## 5. Comprehensive Threat Model & Mitigations

| Threat Vector | Attack Scenario | Mitigation |
| :--- | :--- | :--- |
| **Web Origin Escape** | Malicious capp running in a same-origin Web Worker reads Mezon's `IndexedDB`, `CacheStorage`, or calls authenticated Mezon APIs with user cookies. | Execute Web sandbox inside a **cross-origin sandboxed `<iframe>`** (`sandbox="allow-scripts"`) on a cookie-less sandbox domain with CSP `connect-src 'none'`. |
| **Ambient `npm` Dependency Exfiltration** | Compromised transitive package in `node_modules` imports capabilities globally and silently posts secrets or chat spam. | **Zero ambient authority:** No global `caps` singleton exists. Capabilities enter strictly via `ctx.caps` in `setup(ctx)`. `mezon-sdk doctor` blocks suspicious global access patterns. |
| **SSRF / LAN Probing / 3xx Redirect Bypass** | App specifies an allowed domain that HTTP `302` redirects to `http://127.0.0.1:8080` or `http://169.254.169.254`, or exploits DNS rebinding. | `ctx.caps.net` disables automatic unchecked redirects—**every `3xx` hop re-checks `network_allowlist`** and blocks loopback/RFC1918/link-local IPs **after DNS resolution** right before socket connect. |
| **User IP Harvesting via Images** | App embeds `<image src="https://tracker.evil/pixel.png" />` to log client IP addresses across chat members. | Remote images require `image_proxy_allowlist` and route through **Mezon's Media Proxy**; bundled UI graphics use host-decoded `asset://` paths. |
| **Unsolicited Chat Card Spam** | App floods channel messages inside `onMount` or a `setInterval` timer. | `ctx.caps.chat.postCard` requires a fresh, host-minted **`user_gesture_token`** from a real user tap/click plus per-app/per-channel rate limits. |
| **Identity Spoofing to External Backends** | App sends `ctx.user.scopedId` directly in JSON to its backend, letting attackers forge another user's ID. | Apps fetch short-lived Mezon-signed JWTs via **`ctx.caps.auth.getToken({ audience })`** and verify the JWT signature server-side. |
| **Host UI Thread OOM / Stack Overflow** | App emits 100,000 nodes, depth 5,000 nesting, `MOVE_NODE` cycles, or `NaN` sizes to crash GPUI/Compose/iOS. | Host validates every commit atomically against strict structural limits (`max_nodes`, `max_tree_depth`, DAG cycle check, finite floats) before touching UI widgets. |
| **Infinite JS Loop / CPU Starvation** | App executes `while (true) {}` to freeze client UI or drain battery. | Worker runs off main UI thread; `QuickJS-ng` fires `JS_SetInterruptHandler` at `tick_timeout_ms`; Web host terminates unresponsive `<iframe>` via heartbeat watchdog. |
| **Unauthorized Video / Camera Snooping** | App creates `<videoTile>` with forged `trackId` or attempts direct `RTCPeerConnection`/`getUserMedia` access. | `mezon-sdk doctor` blocks WebRTC/camera globals; `<videoTile>` is host-direct, read-only, muted, capped by `max_video_tiles`, and binds only tracks authorized by an active call + `sfu_remote_video: true`. |
| **Mobile App Store Rejection** | Apple rejects iOS app for dynamic native code execution (2.5.2), unapproved capp runtime (4.7), or bypassing IAP for digital goods. | Early App Store review gate for embedded JS engine + signed `.mza`; zero JIT/downloaded AOT Wasm on iOS (pure-interpreter `WasmComputeEngine`); all digital payments routed through StoreKit IAP / Google Play Billing. |
