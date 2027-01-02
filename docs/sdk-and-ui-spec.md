# Guest SDKs, `mezon_capp_v1` ABI & UI Specification

[Back to README](../README.md) · [Architecture](architecture.md) · [Wire Protocol](wire-protocol.md)

Retained Capps execute as Core WebAssembly modules adhering to the **`mezon_capp_v1`** guest ABI. Developers may target this ABI directly from any Wasm-capable language or use the two zero-dependency guest SDKs included in this repository:
- **Rust:** [`sdks/rust/mezon-capp-sdk/`](../sdks/rust/mezon-capp-sdk)
- **C11 / C++17:** [`sdks/c/mezon_capp.h`](../sdks/c/mezon_capp.h)

*(Backend server verification helpers remain available in `@mezon/capp-sdk/auth` — e.g., `verifyMezonWebAppData` and `generateMezonWebAppData`.)*

---

## 1. The `mezon_capp_v1` WebAssembly ABI

Retained `.wasm` entries may import **only** from module `"mezon"`. Any other import module (such as `wasi_snapshot_preview1` or `env`) is rejected by `capp-cli doctor`, native WAMR `WasmSandbox`, and browser `WasmCappSandbox`.

### Host Imports (Module `"mezon"`)

| Function | Signature | Limits / Behavior |
| :--- | :--- | :--- |
| `send_commit` | `(ptr: i32, len: i32) -> i32` | Sends an atomic `MZUI` commit packet (`<= 1 MiB`). Returns `0` on accept, `-1` on invalid bounds. |
| `send_cap_call` | `(ptr: i32, len: i32) -> i32` | Sends an `MZMS` `CAP_CALL` or `CAP_CANCEL` packet (`<= 2 MiB`). |
| `send_surface_frame` | `(ptr: i32, len: i32) -> i32` | Sends an `MZ2D` Surface2D command frame (`<= 256 KiB`). |
| `log` | `(level: i32, ptr: i32, len: i32)` | `0=debug, 1=info, 2=warn, 3=error`; UTF-8 message `<= 4096` bytes. |
| `schedule_timer` | `(timer_id: i32, delay_ms: i32, repeat: i32) -> i32` | Max `64` timers; repeating interval clamped `>= 50 ms`; max delay `3,600,000 ms`. |
| `cancel_timer` | `(timer_id: i32)` | Cancels timer `timer_id` if active. |
| `random_bytes` | `(ptr: i32, len: i32) -> i32` | Writes cryptographically secure random bytes (`0..65536` B). |
| `now_ms` | `() -> i64` | Monotonic instance clock in milliseconds. |

### Guest Exports

| Export | Required | Signature | Purpose |
| :--- | :--- | :--- | :--- |
| `memory` | Yes | Linear memory | Shared guest memory inspected with strict ceiling enforcement. |
| `capp_alloc` | Yes | `(len: i32) -> i32` | Host allocates guest buffer for config JSON or `MZMS` messages. |
| `capp_mount` | Yes | `(cfg_ptr: i32, cfg_len: i32)` | Called once with UTF-8 JSON `MountConfig`. |
| `capp_on_host_message` | Yes | `(msg_ptr: i32, msg_len: i32)` | Delivers `MZMS` host messages (`UI_EVENT`, `HOST_UPDATE`, `ACK_COMMIT`, `SURFACE_FRAME_TICK`, `CAP_RESULT`, `CAP_STREAM_CHUNK`, `CAP_CANCEL`). |
| `capp_dealloc` | Optional | `(ptr: i32, len: i32)` | Frees buffers returned by `capp_alloc`. |
| `capp_on_timer` | Optional | `(timer_id: i32)` | Invoked when a timer registered with `schedule_timer` fires. |
| `capp_unmount` | Optional | `()` | Best-effort teardown before instance destruction. |

---

## 2. Rust Guest SDK (`mezon-capp-sdk`)

Zero-dependency crate under [`sdks/rust/mezon-capp-sdk/`](../sdks/rust/mezon-capp-sdk) targeting `wasm32-unknown-unknown`:

- **`abi.rs`**: Imports all 8 `"mezon"` host callbacks and exports `capp_alloc` / `capp_dealloc` backed by Rust's global allocator.
- **`wire.rs`**: Strongly typed `NodeKind`, `PropId`, `TokenId`, `EventKind`, `CapId`, `CapStatus`, `CommitBuilder`, `Surface2dBuilder`, `decode_host_message`, `encode_cap_call`, `encode_cap_cancel`.
- **`caps.rs`**: `CapClient` helpers (`kv_get`, `kv_set`, `kv_delete`, `auth_get_token`, `auth_get_host_session`, `net_fetch`, `chat_post_card`, `chat_post_card_json`, `chat_reply_interaction`, `chat_open_deep_link`, `media_subscribe_remote_video`, `media_pick_media`, `media_capture_camera`, `media_join_voice_room`, `media_leave_voice_room`, `media_set_mic`, `media_set_camera`, `media_set_screen`, `media_subscribe_voice_session`, `payments_request_purchase`, `permissions_query`, `permissions_request`, `permissions_revoke`, `wallet_enabled`, `wallet_send_token`).
- **`json.rs`**: Minimal zero-dependency UTF-8 JSON parser and `json_escape`.
- **`app.rs` & `lib.rs`**: `Capp` trait (`mount`, `on_message`, `on_timer`, `unmount`), `MountConfig`, and the `export_capp!(MyApp)` macro.

---

## 3. Freestanding C11 / C++17 Guest SDK (`mezon_capp.h`)

Single-header SDK under [`sdks/c/mezon_capp.h`](../sdks/c/mezon_capp.h) designed for `clang --target=wasm32 -nostdlib -O2 -mbulk-memory`:

- Freestanding libc shims (`memcpy`, `memmove`, `memset`, `strlen`) guarded by `MEZON_CAPP_NO_LIBC_SHIMS`.
- Static 512 KiB first-fit coalescing free-list allocator exporting `capp_alloc` / `capp_dealloc` (override with `MEZON_CAPP_CUSTOM_ALLOC` or `MEZON_CAPP_HEAP_BYTES`).
- All 8 `"mezon"` imports and Wire v1 constants/enums.
- `MzaCommit` builder (default `MZA_COMMIT_BUF_MAX=16384`, `MZA_STR_POOL_MAX=4096` — declare as `static MzaCommit g_commit;` at file scope to keep the C Wasm shadow stack tiny).
- `mza_cap_call`, `mza_cap_cancel`, `mza_parse_host_msg`, `mza_json_extract_string`, `mza_i32_to_str`, `mza_parse_i32`, and `MzaSurface2d`.

---

## 4. Capability Modules (`CapId`)

All external effects pass through `MZMS` `CAP_CALL` RPC packets gated by `mezon.app.json`:

| `CapId` | ID | Key Methods | Security Controls |
| :--- | :--- | :--- | :--- |
| `KV` | `1` | `1=get`, `2=set`, `3=delete`, `4=listKeys`, `5=usageBytes` | Device-local AES-256-GCM storage scoped to `(app_id, user_id)` and capped at `kv_local_quota_mb`. |
| `AUTH` | `2` | `1=getToken({audience})`, `2=getHostSession({forceRefresh})` | Short-lived EdDSA JWT (`aud` allowlisted in `auth_audiences`) or Mezon host-session assertion (`webAppData`). |
| `NET` | `3` | `1=fetch({url, init})` | HTTPS-only, exact `network_allowlist`, per-hop `3xx` re-validation, post-DNS SSRF blocking (loopback, RFC1918, link-local, CGNAT). |
| `CHAT` | `4` | `1=canPostCard`, `2=postCard`, `3=replyInteraction`, `4=openDeepLink` | Single-use `user_gesture_token` (`<= 5 s` TTL) + per-app rate limits for posting/replying. |
| `MEDIA` | `5` | `1=audioMeter`, `2=pickMedia`, `3=getRemoteVideo`, `4=subscribeRemoteVideo`, `5=joinVoiceRoom`, `6=leaveVoiceRoom`, `7=setMic`, `8=setCam`, `9=setScreen`, `10=subscribeVoiceSession`, `11=getVoiceSession` | Gated by `sfu_audio_meter`, `sfu_remote_video`, `sfu_voice_room`; gesture token required for `pickMedia`, `joinVoiceRoom`, and enabling mic/cam/screen. |
| `PAYMENTS` | `6` | `1=enabled`, `2=requestPurchase` | Gesture-gated, idempotent, host confirmation sheet; iOS requires `apple_iap`, Android requires `google_play_billing` for digital goods/subscriptions. |
| `LOG` | `7` | Structured log event | Routed to host diagnostics. |
| `COMPUTE` | `8` | `1=invoke({fnName, inputBase64})` | Invokes `integrity.wasm_compute` (strict zero-import Core Wasm module) with bounded timeout/fuel. |
| `PERMISSIONS` | `9` | `1=query({scopes})`, `2=request({scope, reason?})`, `3=revoke({scope})` | Unified runtime approval for `camera`, `audio`, and `wallet.send_token` (also exposed on TS SDK as `ctx.caps.permissions`); `request` requires a `user_gesture_token` and manifest declaration, `"once"` grants are consumed on first use, and `"always"` persists until revoked. |
| `WALLET` | `10` | `1=enabled`, `2=sendToken({recipientId, amount, token?, purpose?, memo?, idempotencyKey})` | Exposed on TS SDK as `ctx.caps.wallet`; requires `wallet_send_token: true`, `wallet.send_token` grant, `user_gesture_token`, positive integer string `amount`, idempotency with conflict checks, mobile `digital_good` block, and mandatory per-transfer host confirmation sheet. |

---

## 5. Retained UI Primitives (18 Node Kinds, IDs 0..17)

| Category | Primitives |
| :--- | :--- |
| **Root** | `Root (0)` |
| **Layout** | `Column (1)`, `Row (2)`, `Stack (3)`, `Spacer (4)`, `Divider (5)` |
| **Scrolling** | `ScrollList (6)` — virtualized windowed list (`itemCount`, `estimatedItemSize`, `overscanCount`, `VISIBLE_RANGE_CHANGE`) |
| **Content** | `Text (7)`, `RichText (8)`, `Image (9)` (`asset://`, captured `media://<assetToken>`, or allowlisted media proxy), `Icon (10)` |
| **Controls** | `Button (11)`, `Input (12)` (host-owned IME-safe buffer), `Switch (13)` |
| **Overlays** | `Modal (14)`, `Popover (15)` |
| **2D Graphics** | `Surface2d (16)` — bound to the `MZ2D` binary command ring |
| **Media** | `VideoTile (17)` — host-direct muted read-only remote call video slot gated by `sfu_remote_video` / `sfu_voice_room` |

### Host-Owned `input` (IME-Safe Vietnamese Telex/VNI & CJK)
1. Native widgets own the active text buffer and IME composition state.
2. Committed `UI_EVENT` `change` events carry a monotonic `revision: u32`.
3. Programmatic edits (`SET_TEXT`) are applied **only** if `current_revision == expected_revision` and IME composition is inactive.

---

## 6. Strict Portable Layout Subset & Semantic Design Tokens

| Property | Wire Encoding | Notes |
| :--- | :--- | :--- |
| `Width` / `Height` | `SizeSpec` (`0=hug`, `1=fill`, `2=dp`) | Uniform mapping across Shadow DOM, Taffy/GPUI, Compose, UIKit. |
| `Weight` | `F32` (`> 0`) | Main-axis expansion (`flexGrow: weight, flexBasis: 0`). |
| `Gap` / `Padding*` | `TokenId` or `F32` (dp) | Logical `paddingStart`/`paddingEnd` flip automatically in RTL. |
| `Align` | `I32` (`0=start, 1=center, 2=end, 3=stretch`) | Cross-axis alignment. |
| `Justify` | `I32` (`0=start, 1=center, 2=end, 3=space-between`) | Main-axis distribution. |
| `Overflow` | `I32` (`0=visible, 1=clip`) | Container clipping. |

Prefer semantic `TokenId` values (`SurfaceCanvas`, `SurfaceCard`, `SurfaceElevated`, `SurfaceSubtle`, `TextPrimary`, `TextSecondary`, `TextMuted`, `TextOnAccent`, `TextDanger`, `BorderSubtle`, `BorderStrong`, `BorderFocus`, `AccentPrimary`, `AccentSecondary`, `AccentSoft`, `StatusSuccess/Warning/Danger/Info`, `SpaceXs..SpaceXl`, `RadiusXs..RadiusXl`, `TypeTitle/Subtitle/Body/Caption/Mono`) so light, dark, and high-contrast themes switch instantaneously across all four hosts.

---

## 7. Accessibility, RTL & Motion

Every interactive primitive accepts `Role`, `AccessibilityLabel`, `AccessibilityHint`, `LiveRegion`, `Disabled`, and `FocusOrder`, mapped directly to ARIA (Web), AccessKit/GPUI (Desktop), Compose `semantics {}` (Android), and `UIAccessibility` (iOS). Hosts execute declarative motion presets (`EnterMotion`, `TransitionMotion`) directly on the native UI thread.
