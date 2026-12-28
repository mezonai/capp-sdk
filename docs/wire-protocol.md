# Binary Wire Protocol & Backpressure

[Back to README](../README.md) · [Architecture](architecture.md) · [SDK & UI Spec](sdk-and-ui-spec.md)

The wire protocol carries retained UI mutations, host events, and capability RPCs between the isolated sandbox (`QuickJS-ng` or cross-origin `<iframe>`) and the native Mezon host.

---

## 1. Design Rationale

1. **Versioned Little-Endian Binary Command Buffer (Replacing FlatBuffers):**
   - Encoding FlatBuffers inside non-JIT `QuickJS-ng` creates excessive object allocation, string encoding overhead, and builder boilerplate for small 1–10 op UI updates.
   - A compact **little-endian binary command buffer** written straight into an `ArrayBuffer` via `DataView` (paired with a shared trailing UTF-8 string table) minimizes GC pressure in JS and allows zero-copy slice parsing in Rust (`GPUI`), Kotlin (`Compose`), Swift (`UIKit`), and TypeScript (`Web`).
2. **TLV Property Encoding (Replacing Fixed Bitmasks):**
   - Fixed prop bitmasks (`PATCH_PROPS(id, mask, payload)`) break forward compatibility: if a newer capp sets an unknown prop bit, an older host client does not know the payload byte length of that property and loses byte alignment for the rest of the packet.
   - Using **Tag-Length-Value (`TLV`)** entries (`prop_id: u16`, `type_tag: u8`, `byte_len: u16`, `payload`) allows older hosts to cleanly skip unknown properties by advancing `byte_len` bytes while applying all recognized properties.
3. **Numeric `node_id: u32` Only on the Wire:**
   - Reconciler string `key`s exist strictly inside the Layer 0 JS runtime and **never cross the wire**. All opcodes—including `REORDER_CHILDREN`—address nodes solely by dense `u32` IDs (`node_id = 0` is reserved for the host-owned root container).

---

## 2. Packet Framing & Atomicity

Every commit sent from Sandbox to Host is framed as a single atomic packet:

```text
+-------------------------------------------------------------------+
| Commit Header (24 bytes, Little-Endian)                           |
|  - magic:               u32  (0x4D5A5549 = "MZUI")                |
|  - protocol_version:    u16  (current = 1)                        |
|  - flags:               u16  (bit 0: has_string_table, etc.)      |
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

### Atomicity Rule (`BEGIN_COMMIT` / `END_COMMIT` Semantics)
Hosts process an entire commit buffer as a **single atomic transaction** (equivalent to `BEGIN_COMMIT` ... `END_COMMIT`):
1. The host validates header bounds, `commit_seq`, structural limits, parent references, and acyclic tree invariants against a staging state/rollback log **before** mutating live UI widgets.
2. If **any** opcode in the commit fails validation, the **entire commit is discarded**, no partial UI mutation occurs, an error is logged/reported, and the app is penalized or terminated according to quarantine policy.
3. On success, the host triggers one layout/paint pass (`cx.notify()` in GPUI, batched DOM mutation in Shadow DOM, snapshot commit in Compose/iOS).

---

## 3. Sandbox -> Host UI Patch Opcodes

All numeric values are little-endian. String references (`str_ref: u32`) index into the packet's UTF-8 String Table (or persistent interned atom table when `flags` marks interning).

| Opcode | ID | Binary Payload Layout | Semantics |
| :--- | :--- | :--- | :--- |
| `CREATE_NODE` | `0x01` | `node_id: u32, kind: u16, parent_id: u32, index: u32` | Allocates node of `kind` (`column`, `text`, `button`, etc.) and inserts under `parent_id` at child `index`. Fails if `node_id` already exists, `parent_id` is missing, or `index > child_count`. |
| `PATCH_PROPS` | `0x02` | `node_id: u32, prop_count: u16, [prop_id: u16, type_tag: u8, byte_len: u16, payload[byte_len]]...` | Updates properties on `node_id`. Unknown `prop_id`s are skipped by reading `byte_len` bytes. |
| `SET_TEXT` | `0x03` | `node_id: u32, run_table_ref: u32, expected_revision: u32` | Updates text runs (`text`/`richText`) or host-owned `input` buffer. For `input`, host applies only if `current_revision == expected_revision` and IME composition is inactive. |
| `REORDER_CHILDREN` | `0x04` | `parent_id: u32, count: u32, child_ids: u32[count]` | Reorders existing children of `parent_id` by numeric `node_id`. `child_ids` must be an exact permutation of current children (no duplicates, no missing IDs). |
| `MOVE_NODE` | `0x05` | `node_id: u32, new_parent_id: u32, new_index: u32` | Moves existing `node_id` (and its subtree) to `new_parent_id` at `new_index`. Host checks DAG acyclicity (`new_parent_id` cannot be inside `node_id`'s subtree). |
| `DESTROY_SUBTREE` | `0x06` | `node_id: u32` | Recursively destroys `node_id`, all descendants, and all bound handlers, freeing `node_id` slots. (`node_id == 0` is forbidden). |
| `BIND_HANDLER` | `0x07` | `node_id: u32, event_kind: u16, handler_id: u32` | Binds a numeric `handler_id` to `event_kind` (`press`, `change`, `submit`, `visible_range`, `focus`, `blur`, `key`) on `node_id`. |
| `UNBIND_HANDLER` | `0x08` | `node_id: u32, event_kind: u16` | Unbinds `event_kind` from `node_id`. |

### Standard `PATCH_PROPS` TLV Type Tags (`type_tag: u8`)

| `type_tag` | Meaning | Payload Encoding |
| :--- | :--- | :--- |
| `0x00` | `UNSET` (reset to default) | `0 bytes` |
| `0x01` | `BOOL` | `u8` (`0` or `1`) |
| `0x02` | `I32` | `i32` |
| `0x03` | `F32` | `f32` (rejects `NaN`/`Infinity` at validation) |
| `0x04` | `STRING_REF` | `u32` (index into packet string table) |
| `0x05` | `TOKEN_ID` | `u16` (host-resolved semantic token enum, e.g., `surface.card`, `space.md`) |
| `0x06` | `SIZE_SPEC` | `mode: u8` (`0=hug`, `1=fill`, `2=dp`) + optional `f32` |
| `0x07` | `TLV_STRUCT` | Nested count + TLV fields (for edges, motion presets, accessibility bags) |

---

## 4. Host -> Sandbox Reverse Protocol

Communication from Host to Sandbox uses four structured binary message types:

### 1. `UI_EVENT`
Delivered when the user interacts with a bound node or scroll window changes.
- **Fields:** `handler_id: u32, node_id: u32, event_kind: u16, event_seq: u32, user_gesture_token: u64, payload_tlv`
- **`user_gesture_token`:** Non-zero `u64` capability token minted only for genuine discrete user input (`press`, `submit`, explicit key activation)—never minted for `visible_range`, `blur`, or `focus` events. The host validates token freshness and single/bounded-use status on `CAP_CALL`.
- **`input` `change` payload:** Always includes `text` (UTF-8) and `revision: u32` (incremented monotonically by the host widget).

### 2. `HOST_UPDATE`
Delivered on mount and whenever host environment metrics change.
- **Fields:** `viewport_class: u8` (`0=compact`, `1=regular`), `width_dp: f32`, `height_dp: f32`, `safe_area: [top, right, bottom, left] (4 x f32)`, `theme_token_set: u8` (`0=light`, `1=dark`, `2=high_contrast`), `locale: string`, `dir: u8` (`0=ltr`, `1=rtl`), `visibility_state: u8` (`0=visible`, `1=hidden`, `2=suspended`).

### 3. `ACK_COMMIT`
Sent by the host after applying a commit on the next frame/vsync.
- **Fields:** `commit_seq: u32, granted_credits: u8, apply_duration_us: u32`

### 4. Capability RPC (`CAP_CALL` <-> `CAP_RESULT` / `CAP_STREAM_CHUNK` / `CAP_CANCEL`)
- **`CAP_CALL` (Sandbox -> Host):** `req_id: u32, cap_id: u16, method_id: u16, user_gesture_token: u64, payload_tlv`
  - `cap_id` maps to `kv` (`1`), `auth` (`2`), `net` (`3`), `chat` (`4`), `media` (`5`), `payments` (`6`), `log` (`7`), and `compute` (`8`).
- **`CAP_RESULT` (Host -> Sandbox):** `req_id: u32, status: u16, payload_tlv`
  - Status codes cleanly distinguish `OK`, `PERMISSION_DENIED`, `GESTURE_REQUIRED`, `QUOTA_EXCEEDED`, `RATE_LIMITED`, `SSRF_BLOCKED`, `INVALID_ARGS`, and `HOST_ERROR`.
- **`CAP_STREAM_CHUNK` / `CAP_CANCEL`:** Used for WebSocket frames, chunked network streaming, `sfu_audio_meter`, and `sfu_remote_video` track-state subscriptions (`CapId.MEDIA` methods `3` and `4`) so apps can cancel in-flight requests on unmount.
- **`SURFACE_FRAME_TICK` (`0x13`, Host -> Sandbox):** Delivered exclusively to mounted, visible `<surface2d>` nodes (`node_id: u32, frame_seq: u32, timestamp_ms: f64, width_dp: f32, height_dp: f32`).

---

## 5. Demand-Driven Credit-Based Backpressure

Waking every mounted capp worker on every 60–120 Hz display vsync wastes battery, saturates mobile threads, and increases idle CPU usage across multi-panel Desktop sessions.

**Credit-Based Protocol Rules:**
1. **Zero Idle Vsyncs:** Idle capps receive **no** vsync notifications.
2. **Microtask Coalescing:** Reactive signal mutations inside a JS turn queue dirty opcodes and flush as **one** commit packet at the end of the current microtask.
3. **In-Flight Credit Window (Max = 2):**
   - Each mounted instance starts with `credits = 2`.
   - Sending a commit decrements `credits` by `1`.
   - If `credits == 0`, subsequent mutations continue coalescing inside the JS runtime instead of flooding the IPC channel.
   - When the host finishes applying `commit_seq` on the next vsync/render tick, it replies with `ACK_COMMIT(commit_seq, granted_credits=1, apply_duration_us)`, restoring a credit and allowing the next coalesced commit to flush immediately.
4. **Opt-In Vsync for `surface2d`:** Only capps with a currently **visible** `surface2d` node subscribe to `SURFACE_FRAME_TICK` notifications on the side-channel ring; hiding or scrolling the surface off-screen pauses frame notifications automatically.

---

## 6. Mandatory Host-Side Structural Validation & DoS Limits

A compromised or buggy capp must never crash, OOM, or deadlock the host UI thread. Every host adapter enforces identical hard limits before applying any commit:

| Limit / Invariant | Default Standard Tier Limit | Failure Handling |
| :--- | :--- | :--- |
| `max_nodes` | `3,000` active nodes per instance | Reject entire commit; emit warning/terminate if persistent. |
| `max_tree_depth` | `64` levels from root (`node_id = 0`) | Reject commit (prevents layout/render stack overflow). |
| `max_patch_bytes_per_commit` | `256 KB` | Reject commit before decoding ops. |
| `max_string_bytes` | `64 KB` per string entry; `128 KB` total string table per commit | Reject commit. |
| `max_handlers` | `4,096` bound handlers per instance | Reject commit. |
| `max_video_tiles` | `4` (`0` when `sfu_remote_video` disabled; `9` elevated) | Reject commit creating excessive `<videoTile>` nodes. |
| **DAG Acyclicity** | `MOVE_NODE` cannot parent a node under its own descendant | Reject commit immediately. |
| **Parent & Index Bounds** | `parent_id` must exist; `index <= current_children.len()` | Reject commit; never clamp silently. |
| **Numeric Sanity** | `NaN`, `+/-Infinity`, and negative dimensions rejected in `PATCH_PROPS` | Reject commit (prevents Taffy/CSS/Compose NaN crashes). |
| **Quarantine Policy** | `3` consecutive invalid commits or repeated `frame_patch_ms` budget violations | Host tears down instance with crash banner and reports telemetry. |

---

## 7. Side-Channel Binary Ring (`surface2d` and Streams)

`surface2d` graphics (`0x4D5A3244` = `"MZ2D"`) and high-frequency streams (`sfu_audio_meter`) run over a separate side-channel path decoupled from the retained UI commit queue so 60–120 Hz draw buffers never delay button presses or chat card commits.

### `surface2d` Command Set (Versioned 2D Vector & Sprite Commands)
Rather than raw RGBA pixel arrays or cross-platform GPU shaders, `surface2d` uses a minimal, deterministic 2D draw-command list:

| Command | Payload |
| :--- | :--- |
| `CLEAR` | `color_rgba: u32` (or semantic token) |
| `SAVE` / `RESTORE` | Stack state push/pop (max stack depth = `32`) |
| `TRANSFORM` | `a, b, c, d, tx, ty: f32[6]` (2D affine matrix) |
| `CLIP_RECT` | `x, y, w, h: f32[4]` |
| `FILL_RECT` | `x, y, w, h: f32[4], radius: f32, color_rgba: u32` |
| `STROKE_PATH` | `stroke_width: f32, cap_join: u8, color_rgba: u32, verb_count: u16, verbs[], points: f32[]` |
| `DRAW_TEXT` | `x: f32, y: f32, size_dp: f32, color_rgba: u32, str_ref: u32` |
| `BLIT_ASSET` | `asset_id: u16, src_rect: f32[4], dst_rect: f32[4], alpha: f32` (references preloaded `asset://` image on host) |

**Host Backends:**
- **Web:** HTML5 `<canvas>` 2D context.
- **Desktop (GPUI):** GPUI path/paint primitives or Skia 2D surface.
- **Android:** `android.graphics.Canvas` (Skia-backed).
- **iOS:** `CGContext` (CoreGraphics) or Metal 2D layer.
