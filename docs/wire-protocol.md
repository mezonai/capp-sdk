# Binary Wire Protocol & Backpressure

[Back to README](../README.md) · [Architecture](architecture.md) · [Guest SDKs & UI Spec](sdk-and-ui-spec.md)

The wire protocol carries retained UI mutations, host events, capability RPCs, and Surface2D frames between the isolated Wasm sandbox (native **WAMR 2.4.6** or browser **`WasmCappSandbox`**) and the native Mezon host.

---

## 1. Design Rationale

1. **Versioned Little-Endian Binary Command Buffer:** Compact `MZUI` / `MZMS` / `MZ2D` packets written straight into guest linear memory (zero JSON tree serialization and zero FlatBuffers allocation overhead) allow fast zero-copy slice parsing across Rust (`GPUI`), Kotlin (`Compose`), Swift (`UIKit`), C++, and TypeScript (`Web`).
2. **TLV Property Encoding:** Tag-Length-Value entries (`prop_id: u16`, `type_tag: u8`, `byte_len: u16`, `payload`) keep forward compatibility intact — older hosts cleanly skip unknown properties by advancing `byte_len` bytes.
3. **Numeric `node_id: u32` Only on the Wire:** All opcodes address nodes strictly by `u32` IDs (`node_id = 0` is reserved for the host-owned root container).

---

## 2. Packet Framing & Atomicity (`MZUI`)

```text
+-------------------------------------------------------------------+
| Commit Header (24 bytes, Little-Endian)                           |
|  - magic:               u32  (0x4D5A5549 = "MZUI")                |
|  - protocol_version:    u16  (current = 1)                        |
|  - flags:               u16  (bit 0: has_string_table)            |
|  - commit_seq:          u32  (monotonic per instance, starts 1)   |
|  - ack_event_seq:       u32  (last UI_EVENT seq processed by app) |
|  - string_table_offset: u32  (byte offset from start of packet)   |
|  - op_count:            u32  (number of opcodes before string tbl)|
+-------------------------------------------------------------------+
| Packed Opcodes [0 .. op_count - 1]                                |
|  - Each op: op_code (u8) + op_byte_len (u16) + op_payload         |
+-------------------------------------------------------------------+
| UTF-8 String Table (at string_table_offset)                       |
|  - entry_count: u32                                               |
|  - [byte_len: u32, utf8_bytes[byte_len]] * entry_count            |
+-------------------------------------------------------------------+
```

Hosts validate every commit as a **single atomic transaction** (bounds, `commit_seq`, structural limits, parent existence, DAG acyclicity, finite floats) before mutating live UI widgets. Any invalid opcode rejects the entire commit cleanly with zero partial mutation.

---

## 3. Sandbox -> Host UI Patch Opcodes

| Opcode | ID | Binary Payload Layout | Semantics |
| :--- | :--- | :--- | :--- |
| `CREATE_NODE` | `0x01` | `node_id: u32, kind: u16, parent_id: u32, index: u32` | Allocates node of `kind` under `parent_id` at `index`. |
| `PATCH_PROPS` | `0x02` | `node_id: u32, prop_count: u16, [prop_id: u16, type_tag: u8, byte_len: u16, payload]...` | Updates TLV properties on `node_id`. Unknown `prop_id`s are skipped. |
| `SET_TEXT` | `0x03` | `node_id: u32, run_table_ref: u32, expected_revision: u32` | Updates `text`/`richText` or host-owned `input` (guarded by `expected_revision` and inactive IME). |
| `REORDER_CHILDREN` | `0x04` | `parent_id: u32, count: u32, child_ids: u32[count]` | Exact permutation reorder of existing children of `parent_id`. |
| `MOVE_NODE` | `0x05` | `node_id: u32, new_parent_id: u32, new_index: u32` | Moves subtree with DAG acyclicity check. |
| `DESTROY_SUBTREE` | `0x06` | `node_id: u32` | Recursively removes `node_id`, descendants, and bound handlers (`0` forbidden). |
| `BIND_HANDLER` | `0x07` | `node_id: u32, event_kind: u16, handler_id: u32` | Binds numeric `handler_id` to `event_kind`. |
| `UNBIND_HANDLER` | `0x08` | `node_id: u32, event_kind: u16` | Unbinds `event_kind`. |

### TLV Type Tags (`type_tag: u8`)

| Tag | Meaning | Payload |
| :--- | :--- | :--- |
| `0x00` | `UNSET` | `0 bytes` |
| `0x01` | `BOOL` | `u8` (`0`/`1`) |
| `0x02` | `I32` | `i32` |
| `0x03` | `F32` | `f32` (finite only; rejects `NaN`/`Infinity`) |
| `0x04` | `STRING_REF` | `u32` string table index |
| `0x05` | `TOKEN_ID` | `u16` semantic token ID |
| `0x06` | `SIZE_SPEC` | `mode: u8` (`0=hug, 1=fill, 2=dp`) + optional `f32` |
| `0x07` | `TLV_STRUCT` | Nested count + TLV entries |
| `0x08` | `INLINE_UTF8` | Inline UTF-8 bytes (used inside `UI_EVENT` fields) |
| `0x09` | `U32` | `u32` (used for `revision`) |

---

## 4. `MZMS` Control Messages (`0x4D5A4D53`)

Header: `magic: u32 (0x4D5A4D53) | msg_type: u8`.

| Message | ID | Direction | Payload Layout |
| :--- | :--- | :--- | :--- |
| `UI_EVENT` | `0x10` | Host -> Guest | `handler_id: u32, node_id: u32, event_kind: u16, event_seq: u32, gesture_token: u64, field_count: u16, [field_id: u16, tag: u8, blen: u16, data]...` |
| `HOST_UPDATE` | `0x11` | Host -> Guest | `viewport_class: u8, width_dp: f32, height_dp: f32, safe_area[4]: f32, theme: u8, dir: u8, visibility: u8, locale_len: u16, locale_utf8` |
| `ACK_COMMIT` | `0x12` | Host -> Guest | `commit_seq: u32, granted_credits: u8, apply_duration_us: u32` |
| `SURFACE_FRAME_TICK` | `0x13` | Host -> Guest | `node_id: u32, frame_seq: u32, timestamp_ms: f64, width_dp: f32, height_dp: f32` |
| `CAP_CALL` | `0x20` | Guest -> Host | `req_id: u32, cap_id: u16, method_id: u16, gesture_token: u64, payload_len: u32, payload_json` |
| `CAP_RESULT` | `0x21` | Host -> Guest | `req_id: u32, status: u16, payload_len: u32, payload_json` |
| `CAP_STREAM_CHUNK` | `0x22` | Host -> Guest | `req_id: u32, seq: u32, is_final: u8, payload_len: u32, payload_json` |
| `CAP_CANCEL` | `0x23` | Both | `req_id: u32` |

`cap_id`: `1=KV, 2=AUTH, 3=NET, 4=CHAT, 5=MEDIA, 6=PAYMENTS, 7=LOG, 8=COMPUTE`.
`status`: `0=OK, 1=PERMISSION_DENIED, 2=GESTURE_REQUIRED, 3=QUOTA_EXCEEDED, 4=RATE_LIMITED, 5=SSRF_BLOCKED, 6=INVALID_ARGS, 7=HOST_ERROR`.

---

## 5. Demand-Driven Credit-Based Backpressure

1. **Zero Idle Vsyncs:** Idle Capps receive no vsync wakeups.
2. **In-Flight Credit Window (Max = 2):** Sending a commit consumes 1 credit; the host restores it via `ACK_COMMIT` on the next frame tick.
3. **Opt-In Vsync for `surface2d`:** Only mounted, visible `<surface2d>` nodes receive `SURFACE_FRAME_TICK`.

---

## 6. Mandatory Host-Side Structural Validation & DoS Limits

| Limit / Invariant | Standard Tier Limit | Failure Handling |
| :--- | :--- | :--- |
| `max_nodes` | `3,000` active nodes | Reject entire commit atomically. |
| `max_tree_depth` | `64` levels from root (`0`) | Reject commit. |
| `max_patch_bytes_per_commit` | `256 KB` | Reject before decoding ops. |
| `max_string_bytes` | `64 KB` entry / `128 KB` table | Reject commit. |
| `max_handlers` | `4,096` bound handlers | Reject commit. |
| `max_video_tiles` | `4` (`0` if remote video disabled; `9` elevated) | Reject commit. |
| **DAG Acyclicity & Numeric Sanity** | No `MOVE_NODE` cycles; no `NaN`/`Infinity`/negative sizes | Reject commit. |
| **Wasm Host Import Caps** | `send_commit <= 1 MiB`, `send_cap_call <= 2 MiB`, `send_surface_frame <= 256 KiB`, `log <= 4096 B`, `random_bytes <= 65536 B`, `timers <= 64` | Reject call (`-1` / drop). |

---

## 7. Side-Channel Binary Ring (`surface2d` / `MZ2D`)

Header (24 bytes, LE): `magic: u32 (0x4D5A3244) | version: u16 (1) | flags: u16 | node_id: u32 | frame_seq: u32 | cmd_count: u32 | str_off: u32`.

Commands: `CLEAR (1)`, `SAVE (2)`, `RESTORE (3)`, `TRANSFORM (4)`, `CLIP_RECT (5)`, `FILL_RECT (6)`, `STROKE_PATH (7)`, `DRAW_TEXT (8)`, `BLIT_ASSET (9)`.

**Host Backends:** HTML5 Canvas2D (Web), GPUI/Skia (Desktop), `android.graphics.Canvas` (Android), `CGContext`/Metal (iOS).
