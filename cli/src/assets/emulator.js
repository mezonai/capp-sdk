(() => {
  "use strict";

  // ---------------------------------------------------------------------------
  // Wire v1 Constants (matching packages/wire/src/constants.ts)
  // ---------------------------------------------------------------------------
  const COMMIT_MAGIC = 0x4d5a5549;
  const CONTROL_MAGIC = 0x4d5a4d53;
  const SURFACE2D_MAGIC = 0x4d5a3244;
  const PROTOCOL_VERSION = 1;
  const COMMIT_HEADER_SIZE = 24;
  const SURFACE2D_HEADER_SIZE = 24;
  const MAX_SURFACE2D_STACK_DEPTH = 32;
  const MAX_SURFACE2D_COMMANDS = 4096;
  const MAX_SURFACE2D_BYTES = 256 * 1024;
  const FLAG_HAS_STRING_TABLE = 0x0001;
  const MAX_TLV_DEPTH = 16;

  const Opcode = {
    CREATE_NODE: 0x01,
    PATCH_PROPS: 0x02,
    SET_TEXT: 0x03,
    REORDER_CHILDREN: 0x04,
    MOVE_NODE: 0x05,
    DESTROY_SUBTREE: 0x06,
    BIND_HANDLER: 0x07,
    UNBIND_HANDLER: 0x08,
  };

  const ControlMsgType = {
    UI_EVENT: 0x10,
    HOST_UPDATE: 0x11,
    ACK_COMMIT: 0x12,
    SURFACE_FRAME_TICK: 0x13,
    CAP_CALL: 0x20,
    CAP_RESULT: 0x21,
    CAP_STREAM_CHUNK: 0x22,
    CAP_CANCEL: 0x23,
  };

  const NodeKind = {
    ROOT: 0,
    COLUMN: 1,
    ROW: 2,
    STACK: 3,
    SPACER: 4,
    DIVIDER: 5,
    SCROLL_LIST: 6,
    TEXT: 7,
    RICH_TEXT: 8,
    IMAGE: 9,
    ICON: 10,
    BUTTON: 11,
    INPUT: 12,
    SWITCH: 13,
    MODAL: 14,
    POPOVER: 15,
    SURFACE_2D: 16,
    VIDEO_TILE: 17,
  };
  const NODE_KIND_NAME = Object.fromEntries(Object.entries(NodeKind).map(([k, v]) => [v, k]));

  const Surface2dOp = {
    CLEAR: 1,
    SAVE: 2,
    RESTORE: 3,
    TRANSFORM: 4,
    CLIP_RECT: 5,
    FILL_RECT: 6,
    STROKE_PATH: 7,
    DRAW_TEXT: 8,
    BLIT_ASSET: 9,
  };

  const PathVerb = {
    MOVE_TO: 0,
    LINE_TO: 1,
    QUAD_TO: 2,
    CUBIC_TO: 3,
    CLOSE: 4,
  };

  const TypeTag = {
    UNSET: 0x00,
    BOOL: 0x01,
    I32: 0x02,
    F32: 0x03,
    STRING_REF: 0x04,
    TOKEN_ID: 0x05,
    SIZE_SPEC: 0x06,
    TLV_STRUCT: 0x07,
    INLINE_UTF8: 0x08,
    U32: 0x09,
  };

  const SizeMode = { HUG: 0, FILL: 1, DP: 2 };
  const VideoFit = { COVER: 0, CONTAIN: 1 };
  const VideoQuality = { AUTO: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };

  const PropId = {
    WIDTH: 1, HEIGHT: 2, WEIGHT: 3, GAP: 4,
    PADDING: 5, PADDING_X: 6, PADDING_Y: 7,
    PADDING_START: 8, PADDING_END: 9, PADDING_TOP: 10, PADDING_BOTTOM: 11,
    ALIGN: 12, JUSTIFY: 13, OVERFLOW: 14,
    MIN_WIDTH: 15, MAX_WIDTH: 16, MIN_HEIGHT: 17, MAX_HEIGHT: 18,
    SURFACE: 20, TONE: 21, BORDER: 22, RADIUS: 23, VARIANT: 24,
    LABEL: 30, PLACEHOLDER: 31, DISABLED: 32, CHECKED: 33, MAX_LENGTH: 34,
    SRC: 35, ICON_NAME: 36, OPEN: 37,
    ITEM_COUNT: 38, ESTIMATED_ITEM_SIZE: 39, OVERSCAN_COUNT: 40, INCLUDE_COMPOSING: 41,
    TRACK_ID: 42, VIDEO_FIT: 43, MIRROR: 44, VIDEO_QUALITY: 45,
    ROLE: 50, ACCESSIBILITY_LABEL: 51, ACCESSIBILITY_HINT: 52, LIVE_REGION: 53,
    FOCUS_ORDER: 54, ENTER_MOTION: 55, TRANSITION_MOTION: 56,
  };
  const PROP_ID_NAME = Object.fromEntries(Object.entries(PropId).map(([k, v]) => [v, k]));

  const TokenId = {
    SURFACE_CANVAS: 1, SURFACE_CARD: 2, SURFACE_ELEVATED: 3, SURFACE_SUBTLE: 4,
    TEXT_PRIMARY: 10, TEXT_SECONDARY: 11, TEXT_MUTED: 12, TEXT_ON_ACCENT: 13, TEXT_DANGER: 14,
    BORDER_SUBTLE: 20, BORDER_STRONG: 21, BORDER_FOCUS: 22,
    ACCENT_PRIMARY: 30, ACCENT_SECONDARY: 31, ACCENT_SOFT: 32,
    STATUS_SUCCESS: 40, STATUS_WARNING: 41, STATUS_DANGER: 42, STATUS_INFO: 43,
    SPACE_XS: 50, SPACE_SM: 51, SPACE_MD: 52, SPACE_LG: 53, SPACE_XL: 54,
    RADIUS_XS: 60, RADIUS_SM: 61, RADIUS_MD: 62, RADIUS_LG: 63, RADIUS_XL: 64,
    TYPE_TITLE: 70, TYPE_SUBTITLE: 71, TYPE_BODY: 72, TYPE_CAPTION: 73, TYPE_MONO: 74,
  };

  const EventKind = {
    PRESS: 1, CHANGE: 2, SUBMIT: 3, VISIBLE_RANGE_CHANGE: 4,
    FOCUS: 5, BLUR: 6, KEY: 7, DISMISS: 8,
  };

  const EventFieldId = {
    VALUE: 1, REVISION: 2, CHECKED: 3, START_INDEX: 4, END_INDEX: 5, ANCHOR_KEY: 6, KEY: 7,
  };

  const CapId = {
    KV: 1, AUTH: 2, NET: 3, CHAT: 4, MEDIA: 5, PAYMENTS: 6, LOG: 7, COMPUTE: 8, PERMISSIONS: 9, WALLET: 10,
  };
  const VALID_PERM_SCOPES = ["camera", "audio", "wallet.send_token"];
  const PERM_SCOPE_LABEL = {
    camera: "Camera",
    audio: "Audio / Microphone",
    "wallet.send_token": "Wallet (Send Token)",
  };
  const WALLET_AMOUNT_RE = /^[1-9][0-9]{0,17}$/;
  const WALLET_TOKEN_RE = /^[A-Z0-9_-]{2,16}$/;
  const VALID_WALLET_PURPOSES = ["p2p", "tip", "physical_good", "digital_good"];
  const CAP_ID_NAME = Object.fromEntries(Object.entries(CapId).map(([k, v]) => [v, k]));

  const CapStatus = {
    OK: 0,
    PERMISSION_DENIED: 1,
    GESTURE_REQUIRED: 2,
    QUOTA_EXCEEDED: 3,
    RATE_LIMITED: 4,
    SSRF_BLOCKED: 5,
    INVALID_ARGS: 6,
    HOST_ERROR: 7,
  };

  const ViewportClass = { COMPACT: 0, REGULAR: 1 };
  const ThemeTokenSet = { LIGHT: 0, DARK: 1, HIGH_CONTRAST: 2 };
  const Direction = { LTR: 0, RTL: 1 };
  const VisibilityState = { VISIBLE: 0, HIDDEN: 1, SUSPENDED: 2 };

  function limitsForTier(tier) {
    if (tier === "elevated") {
      return {
        maxHeapBytes: 64 * 1024 * 1024,
        maxNodes: 8000,
        maxTreeDepth: 96,
        maxPatchBytesPerCommit: 512 * 1024,
        maxStringBytes: 64 * 1024,
        maxStringTableBytes: 256 * 1024,
        maxHandlers: 8192,
        maxKvMb: 32,
        maxVideoTiles: 9,
      };
    }
    return {
      maxHeapBytes: 32 * 1024 * 1024,
      maxNodes: 3000,
      maxTreeDepth: 64,
      maxPatchBytesPerCommit: 256 * 1024,
      maxStringBytes: 64 * 1024,
      maxStringTableBytes: 128 * 1024,
      maxHandlers: 4096,
      maxKvMb: 16,
      maxVideoTiles: 4,
    };
  }

  function tokenSpaceDp(id) {
    switch (id) {
      case TokenId.SPACE_XS: return 4;
      case TokenId.SPACE_SM: return 8;
      case TokenId.SPACE_MD: return 12;
      case TokenId.SPACE_LG: return 16;
      case TokenId.SPACE_XL: return 24;
      default: return undefined;
    }
  }

  function tokenRadiusDp(id) {
    switch (id) {
      case TokenId.RADIUS_XS:
      case TokenId.SPACE_XS: return 2;
      case TokenId.RADIUS_SM:
      case TokenId.SPACE_SM: return 4;
      case TokenId.RADIUS_MD:
      case TokenId.SPACE_MD: return 8;
      case TokenId.RADIUS_LG:
      case TokenId.SPACE_LG: return 12;
      case TokenId.RADIUS_XL:
      case TokenId.SPACE_XL: return 16;
      default: return undefined;
    }
  }

  function tokenSurfaceColor(id) {
    switch (id) {
      case TokenId.SURFACE_CANVAS: return "var(--mz-surface-canvas)";
      case TokenId.SURFACE_CARD: return "var(--mz-surface-card)";
      case TokenId.SURFACE_ELEVATED: return "var(--mz-surface-elevated)";
      case TokenId.SURFACE_SUBTLE: return "var(--mz-surface-subtle)";
      default: return undefined;
    }
  }

  function tokenTextColor(id) {
    switch (id) {
      case TokenId.TEXT_PRIMARY: return "var(--mz-text-primary)";
      case TokenId.TEXT_SECONDARY: return "var(--mz-text-secondary)";
      case TokenId.TEXT_MUTED: return "var(--mz-text-muted)";
      case TokenId.TEXT_ON_ACCENT: return "var(--mz-text-on-accent)";
      case TokenId.TEXT_DANGER:
      case TokenId.STATUS_DANGER: return "var(--mz-text-danger)";
      case TokenId.ACCENT_PRIMARY: return "var(--mz-accent-primary)";
      case TokenId.ACCENT_SECONDARY: return "var(--mz-accent-secondary)";
      case TokenId.STATUS_SUCCESS: return "var(--mz-status-success)";
      case TokenId.STATUS_WARNING: return "var(--mz-status-warning)";
      case TokenId.STATUS_INFO: return "var(--mz-status-info)";
      default: return undefined;
    }
  }

  function tokenBorderColor(id) {
    switch (id) {
      case TokenId.BORDER_SUBTLE: return "var(--mz-border-subtle)";
      case TokenId.BORDER_STRONG: return "var(--mz-border-strong)";
      case TokenId.BORDER_FOCUS: return "var(--mz-border-focus)";
      default: return undefined;
    }
  }

  const SHADOW_STYLESHEET = `
:host {
  display: block;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: var(--mz-text-primary);
  background: transparent;
  box-sizing: border-box;
}
:host *, :host *::before, :host *::after { box-sizing: border-box; }
:host([data-theme="light"]), :host {
  --mz-surface-canvas: #ffffff;
  --mz-surface-card: #f7f8fa;
  --mz-surface-elevated: #ffffff;
  --mz-surface-subtle: #eef0f4;
  --mz-text-primary: #111827;
  --mz-text-secondary: #374151;
  --mz-text-muted: #6b7280;
  --mz-text-on-accent: #ffffff;
  --mz-text-danger: #dc2626;
  --mz-border-subtle: #e5e7eb;
  --mz-border-strong: #9ca3af;
  --mz-border-focus: #2563eb;
  --mz-accent-primary: #2563eb;
  --mz-accent-secondary: #4f46e5;
  --mz-accent-soft: #dbeafe;
  --mz-status-success: #16a34a;
  --mz-status-warning: #d97706;
  --mz-status-danger: #dc2626;
  --mz-status-info: #0284c7;
}
:host([data-theme="dark"]) {
  --mz-surface-canvas: #0f172a;
  --mz-surface-card: #1e293b;
  --mz-surface-elevated: #334155;
  --mz-surface-subtle: #162032;
  --mz-text-primary: #f8fafc;
  --mz-text-secondary: #cbd5e1;
  --mz-text-muted: #94a3b8;
  --mz-text-on-accent: #ffffff;
  --mz-text-danger: #f87171;
  --mz-border-subtle: #334155;
  --mz-border-strong: #64748b;
  --mz-border-focus: #60a5fa;
  --mz-accent-primary: #3b82f6;
  --mz-accent-secondary: #6366f1;
  --mz-accent-soft: #1e3a8a;
  --mz-status-success: #4ade80;
  --mz-status-warning: #fbbf24;
  --mz-status-danger: #f87171;
  --mz-status-info: #38bdf8;
}
:host([data-theme="high-contrast"]) {
  --mz-surface-canvas: #000000;
  --mz-surface-card: #000000;
  --mz-surface-elevated: #111111;
  --mz-surface-subtle: #1a1a1a;
  --mz-text-primary: #ffffff;
  --mz-text-secondary: #ffffff;
  --mz-text-muted: #e5e5e5;
  --mz-text-on-accent: #000000;
  --mz-text-danger: #ff6b6b;
  --mz-border-subtle: #ffffff;
  --mz-border-strong: #ffffff;
  --mz-border-focus: #ffff00;
  --mz-accent-primary: #00e5ff;
  --mz-accent-secondary: #ffff00;
  --mz-accent-soft: #222222;
  --mz-status-success: #00ff88;
  --mz-status-warning: #ffff00;
  --mz-status-danger: #ff6b6b;
  --mz-status-info: #00e5ff;
}
.mz-root { display: flex; flex-direction: column; width: 100%; }
.mz-col { display: flex; flex-direction: column; min-width: 0; }
.mz-row { display: flex; flex-direction: row; align-items: center; flex-wrap: wrap; min-width: 0; }
.mz-stack { display: grid; }
.mz-stack > * { grid-area: 1 / 1; }
.mz-divider { height: 1px; width: 100%; background: var(--mz-border-subtle); border: none; margin: 4px 0; }
.mz-text { white-space: pre-wrap; word-break: break-word; }
.mz-button {
  cursor: pointer;
  border-radius: 8px;
  padding: 7px 13px;
  font: inherit;
  font-weight: 600;
  font-size: 13px;
  border: 1px solid var(--mz-border-subtle);
  background: var(--mz-surface-elevated);
  color: var(--mz-text-primary);
}
.mz-button:hover:not(:disabled) { filter: brightness(1.06); }
.mz-button[data-variant="primary"] {
  background: var(--mz-accent-primary);
  color: var(--mz-text-on-accent);
  border-color: transparent;
}
.mz-button[data-variant="secondary"] {
  background: var(--mz-surface-subtle);
  color: var(--mz-text-primary);
}
.mz-button[data-variant="danger"] {
  background: var(--mz-status-danger);
  color: var(--mz-text-on-accent);
  border-color: transparent;
}
.mz-button[data-variant="ghost"] {
  background: transparent;
  border-color: transparent;
}
.mz-button:disabled { opacity: 0.5; cursor: not-allowed; }
.mz-input {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--mz-border-strong);
  background: var(--mz-surface-canvas);
  color: var(--mz-text-primary);
  font: inherit;
  min-width: 0;
}
.mz-input:focus { outline: 2px solid var(--mz-border-focus); outline-offset: 1px; }
.mz-switch {
  display: inline-flex;
  align-items: center;
  width: 40px;
  height: 22px;
  padding: 2px;
  border-radius: 999px;
  border: 1px solid var(--mz-border-strong);
  background: var(--mz-surface-subtle);
  cursor: pointer;
  transition: background 120ms ease;
}
.mz-switch[aria-checked="true"] {
  background: var(--mz-accent-primary);
  border-color: var(--mz-accent-primary);
}
.mz-switch-thumb {
  width: 16px;
  height: 16px;
  border-radius: 999px;
  background: #ffffff;
  transition: transform 120ms ease;
}
.mz-switch[aria-checked="true"] .mz-switch-thumb {
  transform: translateX(18px);
}
.mz-switch:disabled { opacity: 0.5; cursor: not-allowed; }
.mz-scroll-list {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  max-height: 360px;
}
.mz-img { max-width: 100%; height: auto; object-fit: contain; display: block; border-radius: 6px; }
.mz-icon { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; font-size: 16px; line-height: 1; }
.mz-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.55);
  padding: 16px;
}
.mz-modal-backdrop[hidden] { display: none; }
.mz-modal-card {
  background: var(--mz-surface-elevated);
  color: var(--mz-text-primary);
  border: 1px solid var(--mz-border-strong);
  border-radius: 12px;
  padding: 16px;
  min-width: 260px;
  max-width: 440px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.mz-popover {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--mz-border-strong);
  background: var(--mz-surface-elevated);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.3);
}
.mz-popover[hidden] { display: none; }
.mz-surface2d { display: block; width: 100%; height: 200px; border-radius: 6px; background: transparent; }
.mz-video-tile {
  display: block;
  width: 100%;
  min-width: 160px;
  height: 120px;
  border-radius: 8px;
  background: var(--mz-surface-subtle);
  border: 1px solid var(--mz-border-subtle);
}
.mz-video-tile[data-mirror="true"] { transform: scaleX(-1); }
`;

  // ---------------------------------------------------------------------------
  // Binary Codec
  // ---------------------------------------------------------------------------
  const utf8Enc = new TextEncoder();
  const utf8Dec = new TextDecoder("utf-8", { fatal: true });

  class ByteReader {
    constructor(bytes) {
      this.bytes = bytes;
      this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      this.pos = 0;
    }
    get remaining() { return this.bytes.byteLength - this.pos; }
    seek(pos) {
      if (pos < 0 || pos > this.bytes.byteLength) throw new Error(`Seek out of bounds: ${pos}`);
      this.pos = pos;
    }
    need(n) {
      if (this.pos + n > this.bytes.byteLength) {
        throw new Error(`Unexpected EOF: need ${n}B at ${this.pos}`);
      }
    }
    readU8() { this.need(1); return this.view.getUint8(this.pos++); }
    readU16() { this.need(2); const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
    readU32() { this.need(4); const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
    readI32() { this.need(4); const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
    readF32() { this.need(4); const v = this.view.getFloat32(this.pos, true); this.pos += 4; return v; }
    readF64() { this.need(8); const v = this.view.getFloat64(this.pos, true); this.pos += 8; return v; }
    readU64() { this.need(8); const v = this.view.getBigUint64(this.pos, true); this.pos += 8; return v; }
    readSlice(n) { this.need(n); const s = this.bytes.subarray(this.pos, this.pos + n); this.pos += n; return s; }
    readUtf8(n) { return utf8Dec.decode(this.readSlice(n)); }
  }

  class ByteWriter {
    constructor(cap = 256) {
      this.buf = new Uint8Array(cap);
      this.view = new DataView(this.buf.buffer);
      this.len = 0;
    }
    ensure(n) {
      if (this.len + n <= this.buf.byteLength) return;
      let nextCap = this.buf.byteLength * 2;
      while (nextCap < this.len + n) nextCap *= 2;
      const next = new Uint8Array(nextCap);
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
      this.view = new DataView(this.buf.buffer);
    }
    writeU8(v) { this.ensure(1); this.view.setUint8(this.len, v & 0xff); this.len += 1; }
    writeU16(v) { this.ensure(2); this.view.setUint16(this.len, v & 0xffff, true); this.len += 2; }
    writeU32(v) { this.ensure(4); this.view.setUint32(this.len, v >>> 0, true); this.len += 4; }
    writeI32(v) { this.ensure(4); this.view.setInt32(this.len, v | 0, true); this.len += 4; }
    writeF32(v) { this.ensure(4); this.view.setFloat32(this.len, v, true); this.len += 4; }
    writeF64(v) { this.ensure(8); this.view.setFloat64(this.len, v, true); this.len += 8; }
    writeU64(v) { this.ensure(8); this.view.setBigUint64(this.len, BigInt.asUintN(64, v), true); this.len += 8; }
    writeBytes(b) { this.ensure(b.byteLength); this.buf.set(b, this.len); this.len += b.byteLength; }
    writeRawAtU16(off, v) { this.view.setUint16(off, v & 0xffff, true); }
    toUint8Array() { return this.buf.slice(0, this.len); }
  }

  function encodeTlvEntry(w, entry) {
    w.writeU16(entry.propId);
    w.writeU8(entry.value.tag);
    const lenOff = w.len;
    w.writeU16(0);
    const start = w.len;
    const val = entry.value;
    switch (val.tag) {
      case TypeTag.UNSET: break;
      case TypeTag.BOOL: w.writeU8(val.value ? 1 : 0); break;
      case TypeTag.I32: w.writeI32(val.value); break;
      case TypeTag.U32: w.writeU32(val.value); break;
      case TypeTag.F32: w.writeF32(val.value); break;
      case TypeTag.TOKEN_ID: w.writeU16(val.value); break;
      case TypeTag.SIZE_SPEC:
        w.writeU8(val.mode);
        if (val.mode === SizeMode.DP) w.writeF32(val.dp || 0);
        break;
      case TypeTag.INLINE_UTF8:
        w.writeBytes(utf8Enc.encode(String(val.value)));
        break;
      case TypeTag.TLV_STRUCT:
        w.writeU16(val.fields.length);
        for (const f of val.fields) encodeTlvEntry(w, f);
        break;
    }
    w.writeRawAtU16(lenOff, w.len - start);
  }

  function decodeTlvList(reader, count, strings, depth = 0) {
    if (depth > MAX_TLV_DEPTH) throw new Error("TLV_STRUCT nesting exceeded max depth");
    const out = [];
    for (let i = 0; i < count; i++) {
      const propId = reader.readU16();
      const typeTag = reader.readU8();
      const byteLen = reader.readU16();
      const rawBytes = reader.readSlice(byteLen);
      const sub = new ByteReader(rawBytes);
      let value;
      switch (typeTag) {
        case TypeTag.UNSET:
          if (byteLen !== 0) throw new Error("UNSET TLV must be 0 bytes");
          value = { tag: TypeTag.UNSET };
          break;
        case TypeTag.BOOL:
          if (byteLen !== 1) throw new Error("BOOL TLV must be 1 byte");
          value = { tag: TypeTag.BOOL, value: sub.readU8() !== 0 };
          break;
        case TypeTag.I32:
          if (byteLen !== 4) throw new Error("I32 TLV must be 4 bytes");
          value = { tag: TypeTag.I32, value: sub.readI32() };
          break;
        case TypeTag.U32:
          if (byteLen !== 4) throw new Error("U32 TLV must be 4 bytes");
          value = { tag: TypeTag.U32, value: sub.readU32() };
          break;
        case TypeTag.F32:
          if (byteLen !== 4) throw new Error("F32 TLV must be 4 bytes");
          value = { tag: TypeTag.F32, value: sub.readF32() };
          break;
        case TypeTag.STRING_REF: {
          if (byteLen !== 4) throw new Error("STRING_REF TLV must be 4 bytes");
          const idx = sub.readU32();
          if (strings[idx] === undefined) throw new Error(`String ref OOB: ${idx}`);
          value = { tag: TypeTag.STRING_REF, index: idx, text: strings[idx] };
          break;
        }
        case TypeTag.TOKEN_ID:
          if (byteLen !== 2) throw new Error("TOKEN_ID TLV must be 2 bytes");
          value = { tag: TypeTag.TOKEN_ID, value: sub.readU16() };
          break;
        case TypeTag.SIZE_SPEC: {
          if (byteLen < 1) throw new Error("SIZE_SPEC truncated");
          const mode = sub.readU8();
          if (mode === SizeMode.DP) {
            if (byteLen !== 5) throw new Error("SIZE_SPEC dp must be 5 bytes");
            value = { tag: TypeTag.SIZE_SPEC, mode, dp: sub.readF32() };
          } else if (mode === SizeMode.HUG || mode === SizeMode.FILL) {
            if (byteLen !== 1) throw new Error("SIZE_SPEC hug/fill must be 1 byte");
            value = { tag: TypeTag.SIZE_SPEC, mode };
          } else {
            throw new Error(`Invalid SIZE_SPEC mode: ${mode}`);
          }
          break;
        }
        case TypeTag.INLINE_UTF8:
          value = { tag: TypeTag.INLINE_UTF8, value: sub.readUtf8(byteLen) };
          break;
        case TypeTag.TLV_STRUCT: {
          const nestedCount = sub.readU16();
          const fields = decodeTlvList(sub, nestedCount, strings, depth + 1);
          if (sub.remaining !== 0) throw new Error("Trailing bytes in TLV_STRUCT");
          value = { tag: TypeTag.TLV_STRUCT, fields };
          break;
        }
        default:
          value = undefined;
          break;
      }
      out.push({ propId, typeTag, rawBytes, value });
    }
    return out;
  }

  function decodeCommit(bytes, limits) {
    if (bytes.byteLength > limits.maxPatchBytesPerCommit) {
      throw new Error(`Commit size ${bytes.byteLength} exceeds ${limits.maxPatchBytesPerCommit}`);
    }
    if (bytes.byteLength < COMMIT_HEADER_SIZE) {
      throw new Error("Commit shorter than 24-byte header");
    }
    const r = new ByteReader(bytes);
    const magic = r.readU32();
    if (magic !== COMMIT_MAGIC) throw new Error(`Invalid commit magic: 0x${magic.toString(16)}`);
    const protocolVersion = r.readU16();
    if (protocolVersion !== PROTOCOL_VERSION) throw new Error(`Unsupported wire version ${protocolVersion}`);
    const flags = r.readU16();
    const commitSeq = r.readU32();
    const ackEventSeq = r.readU32();
    const stringTableOffset = r.readU32();
    const opCount = r.readU32();
    if (stringTableOffset < COMMIT_HEADER_SIZE || stringTableOffset > bytes.byteLength) {
      throw new Error(`Invalid string_table_offset: ${stringTableOffset}`);
    }
    const strings = [];
    if ((flags & FLAG_HAS_STRING_TABLE) !== 0) {
      const tableBytes = bytes.byteLength - stringTableOffset;
      if (tableBytes > limits.maxStringTableBytes) {
        throw new Error(`String table ${tableBytes}B exceeds limit`);
      }
      const sr = new ByteReader(bytes);
      sr.seek(stringTableOffset);
      const count = sr.readU32();
      for (let i = 0; i < count; i++) {
        const slen = sr.readU32();
        if (slen > limits.maxStringBytes) throw new Error(`String entry ${slen}B exceeds limit`);
        strings.push(sr.readUtf8(slen));
      }
      if (sr.remaining !== 0) throw new Error("Trailing bytes after string table");
    } else if (stringTableOffset !== bytes.byteLength) {
      throw new Error("string_table_offset mismatch when flag unset");
    }
    const ops = [];
    for (let i = 0; i < opCount; i++) {
      if (r.pos >= stringTableOffset) throw new Error("op_count exceeds opcode section");
      const opCode = r.readU8();
      const opByteLen = r.readU16();
      if (r.pos + opByteLen > stringTableOffset) throw new Error("Opcode crosses string table");
      const or = new ByteReader(r.readSlice(opByteLen));
      switch (opCode) {
        case Opcode.CREATE_NODE:
          if (opByteLen !== 14) throw new Error("Invalid CREATE_NODE len");
          ops.push({ op: opCode, nodeId: or.readU32(), kind: or.readU16(), parentId: or.readU32(), index: or.readU32() });
          break;
        case Opcode.PATCH_PROPS: {
          const nodeId = or.readU32();
          const propCount = or.readU16();
          const props = decodeTlvList(or, propCount, strings);
          if (or.remaining !== 0) throw new Error("Trailing bytes in PATCH_PROPS");
          ops.push({ op: opCode, nodeId, props });
          break;
        }
        case Opcode.SET_TEXT: {
          if (opByteLen !== 12) throw new Error("Invalid SET_TEXT len");
          const nodeId = or.readU32();
          const runTableRef = or.readU32();
          const expectedRevision = or.readU32();
          if (strings[runTableRef] === undefined) throw new Error(`SET_TEXT ref OOB: ${runTableRef}`);
          ops.push({ op: opCode, nodeId, runTableRef, text: strings[runTableRef], expectedRevision });
          break;
        }
        case Opcode.REORDER_CHILDREN: {
          const parentId = or.readU32();
          const count = or.readU32();
          if (or.remaining !== count * 4) throw new Error("Invalid REORDER_CHILDREN len");
          const childIds = [];
          for (let c = 0; c < count; c++) childIds.push(or.readU32());
          ops.push({ op: opCode, parentId, childIds });
          break;
        }
        case Opcode.MOVE_NODE:
          if (opByteLen !== 12) throw new Error("Invalid MOVE_NODE len");
          ops.push({ op: opCode, nodeId: or.readU32(), newParentId: or.readU32(), newIndex: or.readU32() });
          break;
        case Opcode.DESTROY_SUBTREE:
          if (opByteLen !== 4) throw new Error("Invalid DESTROY_SUBTREE len");
          ops.push({ op: opCode, nodeId: or.readU32() });
          break;
        case Opcode.BIND_HANDLER:
          if (opByteLen !== 10) throw new Error("Invalid BIND_HANDLER len");
          ops.push({ op: opCode, nodeId: or.readU32(), eventKind: or.readU16(), handlerId: or.readU32() });
          break;
        case Opcode.UNBIND_HANDLER:
          if (opByteLen !== 6) throw new Error("Invalid UNBIND_HANDLER len");
          ops.push({ op: opCode, nodeId: or.readU32(), eventKind: or.readU16() });
          break;
        default:
          throw new Error(`Unknown opcode: 0x${opCode.toString(16)}`);
      }
    }
    if (r.pos !== stringTableOffset) throw new Error("Unconsumed opcode bytes");
    return { protocolVersion, flags, commitSeq, ackEventSeq, ops, strings };
  }

  function decodeControlMessage(bytes) {
    const r = new ByteReader(bytes);
    const magic = r.readU32();
    if (magic !== CONTROL_MAGIC) throw new Error(`Invalid control magic: 0x${magic.toString(16)}`);
    const type = r.readU8();
    switch (type) {
      case ControlMsgType.CAP_CALL: {
        const reqId = r.readU32();
        const capId = r.readU16();
        const methodId = r.readU16();
        const userGestureToken = r.readU64();
        const payloadLen = r.readU32();
        const payload = r.readUtf8(payloadLen);
        if (r.remaining !== 0) throw new Error("Trailing bytes in CAP_CALL");
        return { type, reqId, capId, methodId, userGestureToken, payload };
      }
      case ControlMsgType.CAP_CANCEL: {
        const reqId = r.readU32();
        if (r.remaining !== 0) throw new Error("Trailing bytes in CAP_CANCEL");
        return { type, reqId };
      }
      default:
        throw new Error(`Unexpected guest control msg type 0x${type.toString(16)}`);
    }
  }

  function encodeControlMessage(msg) {
    const w = new ByteWriter(128);
    w.writeU32(CONTROL_MAGIC);
    w.writeU8(msg.type);
    switch (msg.type) {
      case ControlMsgType.UI_EVENT: {
        w.writeU32(msg.handlerId);
        w.writeU32(msg.nodeId);
        w.writeU16(msg.eventKind);
        w.writeU32(msg.eventSeq);
        w.writeU64(msg.userGestureToken || 0n);
        const fields = msg.fields || [];
        w.writeU16(fields.length);
        for (const f of fields) encodeTlvEntry(w, f);
        break;
      }
      case ControlMsgType.HOST_UPDATE: {
        const locBytes = utf8Enc.encode(msg.locale || "en-US");
        w.writeU8(msg.viewportClass);
        w.writeF32(msg.widthDp);
        w.writeF32(msg.heightDp);
        w.writeF32(msg.safeTop || 0);
        w.writeF32(msg.safeRight || 0);
        w.writeF32(msg.safeBottom || 0);
        w.writeF32(msg.safeLeft || 0);
        w.writeU8(msg.themeTokenSet);
        w.writeU8(msg.dir);
        w.writeU8(msg.visibilityState);
        w.writeU16(locBytes.byteLength);
        w.writeBytes(locBytes);
        break;
      }
      case ControlMsgType.ACK_COMMIT:
        w.writeU32(msg.commitSeq);
        w.writeU8(msg.grantedCredits);
        w.writeU32(msg.applyDurationUs);
        break;
      case ControlMsgType.SURFACE_FRAME_TICK:
        w.writeU32(msg.nodeId);
        w.writeU32(msg.frameSeq);
        w.writeF64(msg.timestampMs);
        w.writeF32(msg.widthDp);
        w.writeF32(msg.heightDp);
        break;
      case ControlMsgType.CAP_RESULT: {
        const pb = utf8Enc.encode(msg.payload || "");
        w.writeU32(msg.reqId);
        w.writeU16(msg.status);
        w.writeU32(pb.byteLength);
        w.writeBytes(pb);
        break;
      }
      case ControlMsgType.CAP_STREAM_CHUNK: {
        const pb = utf8Enc.encode(msg.payload || "");
        w.writeU32(msg.reqId);
        w.writeU32(msg.seq);
        w.writeU8(msg.isFinal ? 1 : 0);
        w.writeU32(pb.byteLength);
        w.writeBytes(pb);
        break;
      }
      default:
        throw new Error(`Unsupported outbound control msg 0x${msg.type.toString(16)}`);
    }
    return w.toUint8Array();
  }

  function decodeSurface2dFrame(bytes) {
    if (bytes.byteLength < SURFACE2D_HEADER_SIZE || bytes.byteLength > MAX_SURFACE2D_BYTES) {
      throw new Error(`Invalid surface2d frame size ${bytes.byteLength}`);
    }
    const r = new ByteReader(bytes);
    const magic = r.readU32();
    if (magic !== SURFACE2D_MAGIC) throw new Error(`Invalid surface2d magic: 0x${magic.toString(16)}`);
    const version = r.readU16();
    if (version !== PROTOCOL_VERSION) throw new Error(`Unsupported surface2d version ${version}`);
    const flags = r.readU16();
    const nodeId = r.readU32();
    const frameSeq = r.readU32();
    const cmdCount = r.readU32();
    const strOffset = r.readU32();
    if (cmdCount > MAX_SURFACE2D_COMMANDS) throw new Error("surface2d cmdCount exceeds limit");
    if (strOffset < SURFACE2D_HEADER_SIZE || strOffset > bytes.byteLength) {
      throw new Error("Invalid surface2d string offset");
    }
    const strings = [];
    if ((flags & FLAG_HAS_STRING_TABLE) !== 0) {
      const sr = new ByteReader(bytes);
      sr.seek(strOffset);
      const count = sr.readU32();
      for (let i = 0; i < count; i++) strings.push(sr.readUtf8(sr.readU32()));
      if (sr.remaining !== 0) throw new Error("Trailing bytes in surface2d string table");
    } else if (strOffset !== bytes.byteLength) {
      throw new Error("Unexpected trailing bytes in surface2d");
    }
    const commands = [];
    let stack = 0;
    for (let i = 0; i < cmdCount; i++) {
      const op = r.readU8();
      switch (op) {
        case Surface2dOp.CLEAR:
          commands.push({ op, colorRgba: r.readU32() });
          break;
        case Surface2dOp.SAVE:
          stack += 1;
          if (stack > MAX_SURFACE2D_STACK_DEPTH) throw new Error("surface2d SAVE overflow");
          commands.push({ op });
          break;
        case Surface2dOp.RESTORE:
          if (stack === 0) throw new Error("surface2d RESTORE underflow");
          stack -= 1;
          commands.push({ op });
          break;
        case Surface2dOp.TRANSFORM:
          commands.push({ op, a: r.readF32(), b: r.readF32(), c: r.readF32(), d: r.readF32(), tx: r.readF32(), ty: r.readF32() });
          break;
        case Surface2dOp.CLIP_RECT:
          commands.push({ op, x: r.readF32(), y: r.readF32(), w: r.readF32(), h: r.readF32() });
          break;
        case Surface2dOp.FILL_RECT:
          commands.push({ op, x: r.readF32(), y: r.readF32(), w: r.readF32(), h: r.readF32(), radius: r.readF32(), colorRgba: r.readU32() });
          break;
        case Surface2dOp.STROKE_PATH: {
          const strokeWidth = r.readF32();
          const capJoin = r.readU8();
          const colorRgba = r.readU32();
          const verbCount = r.readU16();
          const verbs = [];
          for (let v = 0; v < verbCount; v++) verbs.push(r.readU8());
          const ptCount = r.readU16();
          const points = [];
          for (let p = 0; p < ptCount; p++) points.push(r.readF32());
          commands.push({ op, strokeWidth, capJoin, colorRgba, verbs, points });
          break;
        }
        case Surface2dOp.DRAW_TEXT: {
          const x = r.readF32();
          const y = r.readF32();
          const sizeDp = r.readF32();
          const colorRgba = r.readU32();
          const ref = r.readU32();
          if (strings[ref] === undefined) throw new Error("surface2d text ref OOB");
          commands.push({ op, x, y, sizeDp, colorRgba, text: strings[ref] });
          break;
        }
        case Surface2dOp.BLIT_ASSET:
          commands.push({
            op, assetId: r.readU16(),
            sx: r.readF32(), sy: r.readF32(), sw: r.readF32(), sh: r.readF32(),
            dx: r.readF32(), dy: r.readF32(), dw: r.readF32(), dh: r.readF32(),
            alpha: r.readF32(),
          });
          break;
        default:
          throw new Error(`Unknown surface2d op: ${op}`);
      }
    }
    if (r.pos !== strOffset || stack !== 0) throw new Error("Invalid surface2d stream/stack");
    return { nodeId, frameSeq, commands };
  }

  function rgbaToCss(rgba) {
    const u = rgba >>> 0;
    const r = (u >>> 24) & 0xff;
    const g = (u >>> 16) & 0xff;
    const b = (u >>> 8) & 0xff;
    const a = (u & 0xff) / 255;
    return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
  }

  // ---------------------------------------------------------------------------
  // Atomic Retained Tree
  // ---------------------------------------------------------------------------
  class HostTree {
    constructor(limits) {
      this.limits = limits;
      this.reset();
    }
    reset() {
      this.commitSeq = 0;
      this.nodes = new Map([[0, {
        id: 0,
        kind: NodeKind.ROOT,
        parentId: null,
        children: [],
        props: new Map(),
        text: "",
        handlers: new Map(),
      }]]);
    }
    cloneNodes() {
      const next = new Map();
      for (const [id, n] of this.nodes) {
        next.set(id, {
          id: n.id,
          kind: n.kind,
          parentId: n.parentId,
          children: n.children.slice(),
          props: new Map(n.props),
          text: n.text,
          handlers: new Map(n.handlers),
        });
      }
      return next;
    }
    nodeDepth(nodes, id) {
      let depth = 0;
      let cur = nodes.get(id);
      const seen = new Set();
      while (cur && cur.parentId !== null) {
        if (seen.has(cur.id)) throw new Error("Cycle detected in UI tree");
        seen.add(cur.id);
        depth += 1;
        if (depth > this.limits.maxTreeDepth) {
          throw new Error(`Tree depth exceeds ${this.limits.maxTreeDepth}`);
        }
        cur = nodes.get(cur.parentId);
      }
      return depth;
    }
    countHandlers(nodes) {
      let total = 0;
      for (const n of nodes.values()) total += n.handlers.size;
      return total;
    }
    applyCommitBytes(bytes, isInputLocked) {
      const packet = decodeCommit(bytes, this.limits);
      const next = this.cloneNodes();
      const diff = {
        packet,
        created: [],
        destroyed: [],
        updatedProps: new Set(),
        updatedText: new Set(),
        reorderedParents: new Set(),
        moved: [],
      };
      const destroyRec = (id) => {
        const node = next.get(id);
        if (!node) return;
        for (const cid of node.children.slice()) destroyRec(cid);
        next.delete(id);
        diff.destroyed.push(id);
      };

      for (const op of packet.ops) {
        switch (op.op) {
          case Opcode.CREATE_NODE: {
            if (op.nodeId === 0 || next.has(op.nodeId)) {
              throw new Error(`CREATE_NODE invalid/duplicate id ${op.nodeId}`);
            }
            const parent = next.get(op.parentId);
            if (!parent) throw new Error(`CREATE_NODE missing parent ${op.parentId}`);
            if (next.size >= this.limits.maxNodes) {
              throw new Error(`Node count exceeds limit ${this.limits.maxNodes}`);
            }
            const node = {
              id: op.nodeId,
              kind: op.kind,
              parentId: op.parentId,
              children: [],
              props: new Map(),
              text: "",
              handlers: new Map(),
            };
            next.set(op.nodeId, node);
            const idx = Math.min(Math.max(0, op.index), parent.children.length);
            parent.children.splice(idx, 0, op.nodeId);
            this.nodeDepth(next, op.nodeId);
            diff.created.push(op.nodeId);
            break;
          }
          case Opcode.PATCH_PROPS: {
            const node = next.get(op.nodeId);
            if (!node) throw new Error(`PATCH_PROPS missing node ${op.nodeId}`);
            for (const p of op.props) {
              if (p.value && p.value.tag === TypeTag.UNSET) node.props.delete(p.propId);
              else node.props.set(p.propId, p);
            }
            diff.updatedProps.add(op.nodeId);
            break;
          }
          case Opcode.SET_TEXT: {
            const node = next.get(op.nodeId);
            if (!node) throw new Error(`SET_TEXT missing node ${op.nodeId}`);
            if (node.kind === NodeKind.INPUT && isInputLocked && isInputLocked(op.nodeId, op.expectedRevision)) {
              break;
            }
            node.text = op.text;
            diff.updatedText.add(op.nodeId);
            break;
          }
          case Opcode.REORDER_CHILDREN: {
            const parent = next.get(op.parentId);
            if (!parent) throw new Error(`REORDER_CHILDREN missing parent ${op.parentId}`);
            const existing = new Set(parent.children);
            const reordered = [];
            for (const cid of op.childIds) {
              if (existing.delete(cid)) reordered.push(cid);
            }
            for (const cid of existing) reordered.push(cid);
            parent.children = reordered;
            diff.reorderedParents.add(op.parentId);
            break;
          }
          case Opcode.MOVE_NODE: {
            if (op.nodeId === 0) throw new Error("Cannot move root node");
            const node = next.get(op.nodeId);
            const newParent = next.get(op.newParentId);
            if (!node || !newParent) throw new Error("MOVE_NODE missing node/parent");
            const oldParent = next.get(node.parentId);
            if (oldParent) {
              oldParent.children = oldParent.children.filter((c) => c !== op.nodeId);
            }
            const idx = Math.min(Math.max(0, op.newIndex), newParent.children.length);
            newParent.children.splice(idx, 0, op.nodeId);
            node.parentId = op.newParentId;
            this.nodeDepth(next, op.nodeId);
            diff.moved.push({ nodeId: op.nodeId, newParentId: op.newParentId });
            break;
          }
          case Opcode.DESTROY_SUBTREE: {
            if (op.nodeId === 0) throw new Error("Cannot destroy root node");
            const node = next.get(op.nodeId);
            if (!node) break;
            const parent = next.get(node.parentId);
            if (parent) parent.children = parent.children.filter((c) => c !== op.nodeId);
            destroyRec(op.nodeId);
            break;
          }
          case Opcode.BIND_HANDLER: {
            const node = next.get(op.nodeId);
            if (!node) throw new Error(`BIND_HANDLER missing node ${op.nodeId}`);
            node.handlers.set(op.eventKind, op.handlerId);
            if (this.countHandlers(next) > this.limits.maxHandlers) {
              throw new Error(`Handler count exceeds ${this.limits.maxHandlers}`);
            }
            break;
          }
          case Opcode.UNBIND_HANDLER: {
            const node = next.get(op.nodeId);
            if (node) node.handlers.delete(op.eventKind);
            break;
          }
        }
      }

      this.nodes = next;
      this.commitSeq = packet.commitSeq;
      return diff;
    }
  }

  // ---------------------------------------------------------------------------
  // UI Refs & State
  // ---------------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const elAppBadge = $("app-badge");
  const elModeBadge = $("mode-badge");
  const elStatusPill = $("status-pill");
  const elTheme = $("theme");
  const elVp = $("vp");
  const elDir = $("dir");
  const elUserName = $("user-name");
  const elLat = $("lat");
  const elRemoteCam = $("remote-cam");
  const elBtnRemount = $("btn-remount");
  const elBtnSuspend = $("btn-suspend");
  const elBtnClearKv = $("btn-clear-kv");
  const elBtnClearChat = $("btn-clear-chat");
  const elBtnClearLogs = $("btn-clear-logs");
  const elStageWrap = $("stage-wrap");
  const elStageLabel = $("stage-label");
  const elStageDims = $("stage-dims");
  const elMount = $("mount");
  const elErrorBanner = $("error-banner");
  const elChatFeed = $("chat-feed");
  const elLogsList = $("logs-list");
  const elLogsCount = $("logs-count");
  const elWireStats = $("wire-stats");
  const elTreeView = $("tree-view");
  const elCommitLog = $("commit-log");
  const elKvUsageLabel = $("kv-usage-label");
  const elKvQuotaFill = $("kv-quota-fill");
  const elKvEditKey = $("kv-edit-key");
  const elKvEditVal = $("kv-edit-val");
  const elBtnKvSet = $("btn-kv-set");
  const elKvView = $("kv-view");
  const elManifestView = $("manifest-view");
  const elSandbox = $("sandbox");
  const elAuthModeBadge = $("auth-mode-badge");
  const elAuthUserId = $("auth-user-id");
  const elAuthWebAppData = $("auth-web-app-data");
  const elBtnApplyAuth = $("btn-apply-auth");
  const elBtnClearAuth = $("btn-clear-auth");
  const elCamModal = $("camera-modal");
  const elCamVideo = $("cam-video");
  const elCamStatus = $("cam-status");
  const elCamBtnCapture = $("cam-btn-capture");
  const elCamBtnSample = $("cam-btn-sample");
  const elCamFileInput = $("cam-file-input");
  const elCamBtnCancel = $("cam-btn-cancel");
  const elPermsList = $("perms-list");
  const elBtnResetPerms = $("btn-reset-perms");
  const elWalletBalance = $("wallet-balance");
  const elBtnResetWallet = $("btn-reset-wallet");
  const elWalletTxList = $("wallet-tx-list");
  const elPermModal = $("perm-modal");
  const elPermAppId = $("perm-app-id");
  const elPermDesc = $("perm-desc");
  const elPermReason = $("perm-reason");
  const elPermBtnDeny = $("perm-btn-deny");
  const elPermBtnOnce = $("perm-btn-once");
  const elPermBtnAlways = $("perm-btn-always");
  const elWalletModal = $("wallet-modal");
  const elWalletAppId = $("wallet-app-id");
  const elWalletDetails = $("wallet-details");
  const elWalletModalStatus = $("wallet-modal-status");
  const elWalletBtnCancel = $("wallet-btn-cancel");
  const elWalletBtnApprove = $("wallet-btn-approve");

  const SANDBOX_BASE_URL = (elSandbox.dataset.sandboxUrl || "").replace(/\/+$/, "");
  let SANDBOX_ORIGIN = "";
  try { SANDBOX_ORIGIN = new URL(SANDBOX_BASE_URL).origin; } catch {}

  const state = {
    manifest: null,
    limits: limitsForTier("standard"),
    tree: new HostTree(limitsForTier("standard")),
    shadow: null,
    elements: new Map(),
    inputRevisions: new Map(),
    inputComposing: new Set(),
    surfaceFrames: new Map(),
    videoTiles: new Map(), // nodeId -> canvas
    videoRaf: null,
    eventSeq: 1,
    lastOps: 0,
    lastCommitBytes: 0,
    lastApplyUs: 0,
    suspended: false,
    sandboxReady: false,
    pendingWasmBytes: null,
    commitHistory: [],
    logs: [],
    gestures: new Map(), // bigint -> issuedAtMs
    chatTimestamps: [],
    paymentReceipts: new Map(),
    walletReceipts: new Map(),
    inFlightWalletTransfers: new Map(),
    walletTxs: [],
    walletBalance: 1000000n,
    customWebAppData: "",
    authMode: "mock",
    permissionGrants: new Map(), // scope -> { status: "granted"|"denied", mode: "once"|"always"|"denied" }
    activePermPrompt: null,
    permPromptQueue: [],
    activeWalletPrompt: null,
    walletPromptQueue: [],
    mediaAssets: new Map(), // assetToken -> dataUrl
    activeCameraSession: null,
    remoteVideoSubs: new Set(),
    voiceSubs: new Set(),
    audioMeterSubs: new Set(),
    streamSeq: 1,
    memoryKv: new Map(),
    voiceSession: {
      state: "disconnected",
      roomKey: null,
      localMicEnabled: false,
      localCameraEnabled: false,
      localScreenEnabled: false,
      participants: [],
    },
    remoteVideoSnapshot: { callActive: false, tracks: [] },
  };

  function setStatus(kind, label) {
    elStatusPill.dataset.state = kind;
    elStatusPill.textContent = label || kind;
  }

  function showError(msg) {
    if (!msg) {
      elErrorBanner.classList.remove("visible");
      elErrorBanner.textContent = "";
      return;
    }
    elErrorBanner.textContent = msg;
    elErrorBanner.classList.add("visible");
  }

  function formatBytes(n) {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
  }

  function addLog(kind, tag, message) {
    const now = new Date();
    const ts = now.toTimeString().slice(0, 8);
    state.logs.push({ kind, tag, message, ts });
    if (state.logs.length > 300) state.logs.shift();
    const row = document.createElement("div");
    row.className = "log-row";
    row.dataset.kind = kind;
    const tsEl = document.createElement("span");
    tsEl.className = "log-ts";
    tsEl.textContent = ts;
    const tagEl = document.createElement("span");
    tagEl.className = "log-tag";
    tagEl.textContent = `[${tag}]`;
    const msgEl = document.createElement("span");
    msgEl.textContent = message;
    row.append(tsEl, tagEl, msgEl);
    elLogsList.appendChild(row);
    while (elLogsList.children.length > 300) elLogsList.firstChild.remove();
    elLogsList.parentElement.scrollTop = elLogsList.parentElement.scrollHeight;
    elLogsCount.textContent = `${state.logs.length} entries`;
  }

  // ---------------------------------------------------------------------------
  // Gesture Tokens
  // ---------------------------------------------------------------------------
  function mintGestureToken() {
    const now = Date.now();
    for (const [tok, ts] of state.gestures) {
      if (now - ts > 5000) state.gestures.delete(tok);
    }
    const words = new Uint32Array(2);
    crypto.getRandomValues(words);
    let tok = (BigInt(words[1]) << 32n) | BigInt(words[0]);
    if (tok === 0n) tok = 1n;
    state.gestures.set(tok, now);
    return tok;
  }

  function consumeGestureToken(tok) {
    const now = Date.now();
    for (const [t, ts] of state.gestures) {
      if (now - ts > 5000) state.gestures.delete(t);
    }
    if (!tok || tok === 0n) return false;
    const ts = state.gestures.get(tok);
    if (ts === undefined) return false;
    state.gestures.delete(tok);
    return now - ts <= 5000;
  }

  // ---------------------------------------------------------------------------
  // KV Storage (localStorage scoped per app ID)
  // ---------------------------------------------------------------------------
  function kvPrefix() {
    const id = state.manifest ? state.manifest.id : "unknown";
    return `mezon_emu_kv:${id}:`;
  }

  function kvQuotaBytes() {
    const mb = state.manifest ? Number(state.manifest.capabilities.kv_local_quota_mb || 0) : 0;
    const clamped = Math.min(Math.max(0, mb), state.limits.maxKvMb);
    return Math.floor(clamped * 1024 * 1024);
  }

  function kvBackendEntries() {
    const prefix = kvPrefix();
    const out = [];
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith(prefix)) {
          out.push([k.slice(prefix.length), window.localStorage.getItem(k) || ""]);
        }
      }
    } catch {
      for (const [k, v] of state.memoryKv) {
        if (k.startsWith(prefix)) out.push([k.slice(prefix.length), v]);
      }
    }
    out.sort((a, b) => a[0].localeCompare(b[0]));
    return out;
  }

  function kvUsageBytes() {
    let total = 0;
    for (const [k, v] of kvBackendEntries()) {
      total += utf8Enc.encode(k).byteLength + utf8Enc.encode(v).byteLength;
    }
    return total;
  }

  function kvGet(key) {
    const full = kvPrefix() + key;
    try {
      const v = window.localStorage.getItem(full);
      return v === null ? null : v;
    } catch {
      return state.memoryKv.has(full) ? state.memoryKv.get(full) : null;
    }
  }

  function kvSet(key, val) {
    if (!key || utf8Enc.encode(key).byteLength > 4096) {
      const err = new Error("KV key must be 1..4096 UTF-8 bytes");
      err.statusCode = CapStatus.INVALID_ARGS;
      throw err;
    }
    const prev = kvGet(key);
    const prevSize = prev === null ? 0 : utf8Enc.encode(key).byteLength + utf8Enc.encode(prev).byteLength;
    const nextSize = utf8Enc.encode(key).byteLength + utf8Enc.encode(val).byteLength;
    const nextTotal = kvUsageBytes() - prevSize + nextSize;
    const quota = kvQuotaBytes();
    if (nextTotal > quota) {
      const err = new Error(`KV quota exceeded (${nextTotal} > ${quota})`);
      err.statusCode = CapStatus.QUOTA_EXCEEDED;
      throw err;
    }
    const full = kvPrefix() + key;
    try {
      window.localStorage.setItem(full, val);
    } catch {
      state.memoryKv.set(full, val);
    }
    renderKvInspector();
  }

  function kvDelete(key) {
    const full = kvPrefix() + key;
    try { window.localStorage.removeItem(full); } catch {}
    state.memoryKv.delete(full);
    renderKvInspector();
  }

  function kvClearAll() {
    const prefix = kvPrefix();
    const toDelete = kvBackendEntries().map(([k]) => prefix + k);
    for (const full of toDelete) {
      try { window.localStorage.removeItem(full); } catch {}
      state.memoryKv.delete(full);
    }
    renderKvInspector();
    addLog("info", "KV", `Cleared ${toDelete.length} key(s)`);
  }

  function renderKvInspector() {
    const entries = kvBackendEntries();
    const used = kvUsageBytes();
    const quota = kvQuotaBytes();
    elKvUsageLabel.textContent = `${formatBytes(used)} / ${formatBytes(quota)}`;
    const pct = quota > 0 ? Math.min(100, (used / quota) * 100) : 0;
    elKvQuotaFill.style.width = `${pct.toFixed(1)}%`;

    elKvView.textContent = "";
    if (entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-hint";
      empty.textContent = "No KV keys stored.";
      elKvView.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    table.className = "kv-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    for (const h of ["Key", "Value", ""]) {
      const th = document.createElement("th");
      th.textContent = h;
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    for (const [k, v] of entries) {
      const tr = document.createElement("tr");
      const tdK = document.createElement("td");
      tdK.textContent = k;
      const tdV = document.createElement("td");
      tdV.textContent = v;
      const tdA = document.createElement("td");
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn btn-mini";
      del.textContent = "×";
      del.addEventListener("click", () => kvDelete(k));
      tdA.appendChild(del);
      tr.append(tdK, tdV, tdA);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    elKvView.appendChild(table);
  }

  // ---------------------------------------------------------------------------
  // Host -> Sandbox Messaging (with simulated latency)
  // ---------------------------------------------------------------------------
  function latencyMs() {
    const v = Number(elLat.value || 0);
    return Number.isFinite(v) && v > 0 ? Math.min(2000, Math.floor(v)) : 0;
  }

  function postToSandboxRaw(msg, transfer) {
    const win = elSandbox.contentWindow;
    if (!win) return;
    // <iframe sandbox="allow-scripts"> runs in an opaque ("null") origin, so posting
    // directly to elSandbox.contentWindow requires targetOrigin "*".
    const target = "*";
    if (transfer && transfer.length > 0) {
      try {
        win.postMessage(msg, target, transfer);
        return;
      } catch {}
    }
    win.postMessage(msg, target);
  }

  function sendHostMessage(bytes) {
    const delay = latencyMs();
    const copy = bytes.slice();
    const deliver = () => {
      postToSandboxRaw({ type: "mezon:host-msg", bytes: copy.buffer }, [copy.buffer]);
    };
    if (delay > 0) setTimeout(deliver, delay);
    else deliver();
  }

  function emitUiEvent(handlerId, nodeId, eventKind, gestureToken, fields) {
    const seq = state.eventSeq++;
    const msg = encodeControlMessage({
      type: ControlMsgType.UI_EVENT,
      handlerId,
      nodeId,
      eventKind,
      eventSeq: seq,
      userGestureToken: gestureToken || 0n,
      fields: fields || [],
    });
    sendHostMessage(msg);
  }

  function emitHostUpdate() {
    const vp = elVp.value === "compact" ? ViewportClass.COMPACT : ViewportClass.REGULAR;
    const theme =
      elTheme.value === "light" ? ThemeTokenSet.LIGHT :
      elTheme.value === "high-contrast" ? ThemeTokenSet.HIGH_CONTRAST :
      ThemeTokenSet.DARK;
    const dir = elDir.value === "rtl" ? Direction.RTL : Direction.LTR;
    const vis = state.suspended ? VisibilityState.SUSPENDED : VisibilityState.VISIBLE;
    const rect = elMount.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || (vp === ViewportClass.COMPACT ? 360 : 780)));
    const h = Math.max(1, Math.round(rect.height || 400));
    elStageDims.textContent = `${w}×${h}dp`;

    if (state.manifest && state.manifest.ui_mode === "retained") {
      sendHostMessage(encodeControlMessage({
        type: ControlMsgType.HOST_UPDATE,
        viewportClass: vp,
        widthDp: w,
        heightDp: h,
        safeTop: 0, safeRight: 0, safeBottom: 0, safeLeft: 0,
        themeTokenSet: theme,
        dir,
        visibilityState: vis,
        locale: "en-US",
      }));
    }
  }

  // ---------------------------------------------------------------------------
  // Chat Feed
  // ---------------------------------------------------------------------------
  function appendChatCard(kindLabel, data) {
    const empty = elChatFeed.querySelector(".empty-hint");
    if (empty) empty.remove();
    const card = document.createElement("div");
    card.className = "chat-card";
    const meta = document.createElement("div");
    meta.className = "chat-card-meta";
    const who = document.createElement("span");
    who.textContent = `${kindLabel} · ${elUserName.value.trim() || "Alice"}`;
    const ts = document.createElement("span");
    ts.textContent = new Date().toTimeString().slice(0, 8);
    meta.append(who, ts);
    card.appendChild(meta);

    if (data && typeof data === "object" && (data.title || data.subtitle || data.body)) {
      if (data.title) {
        const t = document.createElement("div");
        t.className = "chat-card-title";
        t.textContent = String(data.title);
        card.appendChild(t);
      }
      if (data.subtitle) {
        const s = document.createElement("div");
        s.className = "chat-card-sub";
        s.textContent = String(data.subtitle);
        card.appendChild(s);
      }
      if (data.body) {
        const b = document.createElement("div");
        b.className = "chat-card-body";
        b.textContent = String(data.body);
        card.appendChild(b);
      }
    } else {
      const pre = document.createElement("pre");
      pre.className = "chat-card-raw";
      pre.textContent = typeof data === "string" ? data : JSON.stringify(data, null, 2);
      card.appendChild(pre);
    }
    elChatFeed.appendChild(card);
    elChatFeed.scrollTop = elChatFeed.scrollHeight;
  }

  // ---------------------------------------------------------------------------
  // Remote Video & Voice Emulation
  // ---------------------------------------------------------------------------
  function syncRemoteVideoState() {
    const camOn = Boolean(elRemoteCam.checked);
    state.remoteVideoSnapshot = camOn
      ? {
          callActive: true,
          tracks: [
            {
              trackId: "peer_cam_1",
              participantScopedId: "user_peer_bob",
              displayName: "Bob (Mock Cam)",
              source: "camera",
              enabled: true,
              muted: false,
              width: 640,
              height: 360,
              isSpeaking: true,
            },
          ],
        }
      : { callActive: false, tracks: [] };

    const payload = JSON.stringify(state.remoteVideoSnapshot);
    for (const reqId of state.remoteVideoSubs) {
      state.streamSeq += 1;
      sendHostMessage(encodeControlMessage({
        type: ControlMsgType.CAP_STREAM_CHUNK,
        reqId,
        seq: state.streamSeq,
        isFinal: false,
        payload,
      }));
      addLog("stream", "MEDIA", `RemoteVideo chunk req=${reqId} callActive=${camOn}`);
    }
    ensureVideoLoop();
  }

  function emitVoiceSnapshot() {
    const payload = JSON.stringify(state.voiceSession);
    for (const reqId of state.voiceSubs) {
      state.streamSeq += 1;
      sendHostMessage(encodeControlMessage({
        type: ControlMsgType.CAP_STREAM_CHUNK,
        reqId,
        seq: state.streamSeq,
        isFinal: false,
        payload,
      }));
    }
  }

  function drawVideoTileCanvas(nodeId, canvas, nowMs) {
    const node = state.tree.nodes.get(nodeId);
    if (!node) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width || 320;
    const h = canvas.height || 180;
    const trackProp = node.props.get(PropId.TRACK_ID);
    const trackId = extractStringProp(trackProp) || "";
    const fitProp = node.props.get(PropId.VIDEO_FIT);
    const fit = fitProp && fitProp.value && fitProp.value.value === VideoFit.CONTAIN ? "contain" : "cover";
    const qProp = node.props.get(PropId.VIDEO_QUALITY);
    const qVal = qProp && qProp.value ? qProp.value.value : VideoQuality.AUTO;
    const qName = ["auto", "low", "medium", "high"][qVal] || "auto";
    const canVideo = Boolean(
      state.manifest?.capabilities?.sfu_remote_video ||
      state.manifest?.capabilities?.sfu_voice_room
    );
    const active = elRemoteCam.checked && canVideo && trackId;

    if (active) {
      const t = nowMs * 0.0015;
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, `hsl(${(t * 28) % 360}, 62%, 28%)`);
      grad.addColorStop(1, `hsl(${((t * 28) + 95) % 360}, 68%, 18%)`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = "rgba(255,255,255,0.16)";
      ctx.beginPath();
      ctx.arc(w * (0.5 + 0.18 * Math.sin(t)), h * (0.48 + 0.12 * Math.cos(t * 1.3)), 34, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#4ade80";
      ctx.beginPath();
      ctx.arc(14, 14, 5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#f8fafc";
      ctx.font = "600 12px system-ui, sans-serif";
      ctx.fillText(`LIVE · ${trackId}`, 26, 18);
      ctx.fillStyle = "rgba(248,250,252,0.8)";
      ctx.font = "11px monospace";
      ctx.fillText(`fit:${fit}  quality:${qName}`, 12, h - 12);
    } else {
      ctx.fillStyle = "#162032";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "#334155";
      ctx.strokeRect(1, 1, w - 2, h - 2);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 12px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(trackId ? `Camera off (${trackId})` : "Video tile idle", w / 2, h / 2 - 4);
      ctx.font = "11px monospace";
      ctx.fillText("Toggle 'Remote Cam' in toolbar", w / 2, h / 2 + 16);
      ctx.textAlign = "start";
    }
  }

  function ensureVideoLoop() {
    if (state.videoTiles.size === 0) {
      if (state.videoRaf !== null) {
        cancelAnimationFrame(state.videoRaf);
        state.videoRaf = null;
      }
      return;
    }
    const tick = (now) => {
      for (const [nodeId, canvas] of state.videoTiles) {
        drawVideoTileCanvas(nodeId, canvas, now);
      }
      if (elRemoteCam.checked && state.videoTiles.size > 0) {
        state.videoRaf = requestAnimationFrame(tick);
      } else {
        state.videoRaf = null;
      }
    };
    if (elRemoteCam.checked) {
      if (state.videoRaf === null) state.videoRaf = requestAnimationFrame(tick);
    } else {
      if (state.videoRaf !== null) {
        cancelAnimationFrame(state.videoRaf);
        state.videoRaf = null;
      }
      for (const [nodeId, canvas] of state.videoTiles) {
        drawVideoTileCanvas(nodeId, canvas, performance.now());
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM Retained UI Renderer
  // ---------------------------------------------------------------------------
  const ICON_GLYPHS = {
    poll: "📊", chart: "📈", check: "✓", close: "✕", x: "✕",
    plus: "+", minus: "−", star: "★", heart: "♥", send: "➤",
    settings: "⚙", gear: "⚙", user: "👤", users: "👥",
    mic: "🎤", video: "🎥", cam: "🎥", screen: "🖥", lock: "🔒",
    warning: "⚠", info: "ℹ", search: "🔍", trash: "🗑",
    edit: "✎", refresh: "↻", sync: "↻", play: "▶", pause: "⏸",
    chat: "💬", link: "🔗", bell: "🔔", home: "⌂", clock: "🕒", camera: "📷",
  };

  function extractStringProp(entry) {
    if (!entry || !entry.value) return undefined;
    if (entry.value.tag === TypeTag.STRING_REF) return entry.value.text;
    if (entry.value.tag === TypeTag.INLINE_UTF8) return entry.value.value;
    return undefined;
  }

  function resolveAssetUrl(src) {
    if (!src) return null;
    if (src.startsWith("media://")) {
      const token = src.slice("media://".length);
      return state.mediaAssets.get(token) || null;
    }
    if (src.startsWith("asset://")) {
      const rest = src.slice("asset://".length).replace(/^\/+/, "");
      const rel = rest.startsWith("assets/") ? rest.slice("assets/".length) : rest;
      return `/assets/${rel.split("/").map(encodeURIComponent).join("/")}`;
    }
    try {
      const u = new URL(src);
      const allow = (state.manifest && state.manifest.capabilities && state.manifest.capabilities.image_proxy_allowlist) || [];
      if ((u.protocol === "https:" || u.protocol === "wss:") && allow.some((a) => u.origin === new URL(a).origin)) {
        return u.toString();
      }
      addLog("warn", "IMAGE", `Blocked non-allowlisted image URL: ${src}`);
      return null;
    } catch {
      return null;
    }
  }

  function initShadowMount() {
    elMount.textContent = "";
    state.elements.clear();
    state.inputRevisions.clear();
    state.inputComposing.clear();
    state.surfaceFrames.clear();
    state.videoTiles.clear();
    ensureVideoLoop();

    if (!state.shadow) {
      state.shadow = elMount.attachShadow({ mode: "open" });
    } else {
      state.shadow.textContent = "";
    }
    const styleEl = document.createElement("style");
    styleEl.textContent = SHADOW_STYLESHEET;
    state.shadow.appendChild(styleEl);

    const rootDiv = document.createElement("div");
    rootDiv.className = "mz-root";
    rootDiv.dataset.nodeId = "0";
    rootDiv.dir = elDir.value;
    state.shadow.appendChild(rootDiv);
    state.elements.set(0, rootDiv);

    elMount.setAttribute("data-theme", elTheme.value);
    elMount.setAttribute("dir", elDir.value);
  }

  function createDomElement(nodeId, kind) {
    let el;
    switch (kind) {
      case NodeKind.COLUMN:
        el = document.createElement("div");
        el.className = "mz-col";
        break;
      case NodeKind.ROW:
        el = document.createElement("div");
        el.className = "mz-row";
        break;
      case NodeKind.STACK:
        el = document.createElement("div");
        el.className = "mz-stack";
        break;
      case NodeKind.SPACER:
        el = document.createElement("div");
        el.style.flexGrow = "1";
        break;
      case NodeKind.DIVIDER:
        el = document.createElement("hr");
        el.className = "mz-divider";
        break;
      case NodeKind.SCROLL_LIST:
        el = document.createElement("div");
        el.className = "mz-scroll-list";
        el.addEventListener("scroll", () => {
          const node = state.tree.nodes.get(nodeId);
          const hid = node && node.handlers.get(EventKind.VISIBLE_RANGE_CHANGE);
          if (!hid) return;
          const est = node.props.get(PropId.ESTIMATED_ITEM_SIZE);
          const itemH = est && est.value && est.value.tag === TypeTag.F32 ? Math.max(1, est.value.value) : 48;
          const start = Math.max(0, Math.floor(el.scrollTop / itemH));
          const count = Math.max(1, Math.ceil((el.clientHeight || 300) / itemH));
          emitUiEvent(hid, nodeId, EventKind.VISIBLE_RANGE_CHANGE, 0n, [
            { propId: EventFieldId.START_INDEX, value: { tag: TypeTag.I32, value: start } },
            { propId: EventFieldId.END_INDEX, value: { tag: TypeTag.I32, value: start + count } },
          ]);
        });
        break;
      case NodeKind.TEXT:
        el = document.createElement("span");
        el.className = "mz-text";
        break;
      case NodeKind.RICH_TEXT:
        el = document.createElement("div");
        el.className = "mz-text";
        break;
      case NodeKind.IMAGE:
        el = document.createElement("img");
        el.className = "mz-img";
        el.alt = "";
        break;
      case NodeKind.ICON:
        el = document.createElement("span");
        el.className = "mz-icon";
        el.setAttribute("aria-hidden", "true");
        break;
      case NodeKind.BUTTON: {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mz-button";
        btn.addEventListener("click", () => {
          const node = state.tree.nodes.get(nodeId);
          const hid = node && node.handlers.get(EventKind.PRESS);
          if (hid) emitUiEvent(hid, nodeId, EventKind.PRESS, mintGestureToken(), []);
        });
        el = btn;
        break;
      }
      case NodeKind.INPUT: {
        const input = document.createElement("input");
        input.type = "text";
        input.className = "mz-input";
        state.inputRevisions.set(nodeId, 0);
        input.addEventListener("compositionstart", () => { state.inputComposing.add(nodeId); });
        input.addEventListener("compositionend", () => {
          state.inputComposing.delete(nodeId);
          const node = state.tree.nodes.get(nodeId);
          const hid = node && node.handlers.get(EventKind.CHANGE);
          const rev = (state.inputRevisions.get(nodeId) || 0) + 1;
          state.inputRevisions.set(nodeId, rev);
          if (hid) {
            emitUiEvent(hid, nodeId, EventKind.CHANGE, 0n, [
              { propId: EventFieldId.VALUE, value: { tag: TypeTag.INLINE_UTF8, value: input.value } },
              { propId: EventFieldId.REVISION, value: { tag: TypeTag.U32, value: rev } },
            ]);
          }
        });
        input.addEventListener("input", () => {
          if (state.inputComposing.has(nodeId)) return;
          const node = state.tree.nodes.get(nodeId);
          const hid = node && node.handlers.get(EventKind.CHANGE);
          const rev = (state.inputRevisions.get(nodeId) || 0) + 1;
          state.inputRevisions.set(nodeId, rev);
          if (hid) {
            emitUiEvent(hid, nodeId, EventKind.CHANGE, 0n, [
              { propId: EventFieldId.VALUE, value: { tag: TypeTag.INLINE_UTF8, value: input.value } },
              { propId: EventFieldId.REVISION, value: { tag: TypeTag.U32, value: rev } },
            ]);
          }
        });
        input.addEventListener("keydown", (e) => {
          const node = state.tree.nodes.get(nodeId);
          if (!node) return;
          if (e.key === "Enter" && !e.isComposing) {
            const sub = node.handlers.get(EventKind.SUBMIT);
            if (sub) {
              emitUiEvent(sub, nodeId, EventKind.SUBMIT, mintGestureToken(), [
                { propId: EventFieldId.VALUE, value: { tag: TypeTag.INLINE_UTF8, value: input.value } },
              ]);
            }
          }
          const kh = node.handlers.get(EventKind.KEY);
          if (kh) {
            emitUiEvent(kh, nodeId, EventKind.KEY, 0n, [
              { propId: EventFieldId.KEY, value: { tag: TypeTag.INLINE_UTF8, value: e.key } },
            ]);
          }
        });
        input.addEventListener("focus", () => {
          const hid = state.tree.nodes.get(nodeId)?.handlers.get(EventKind.FOCUS);
          if (hid) emitUiEvent(hid, nodeId, EventKind.FOCUS, 0n, []);
        });
        input.addEventListener("blur", () => {
          const hid = state.tree.nodes.get(nodeId)?.handlers.get(EventKind.BLUR);
          if (hid) emitUiEvent(hid, nodeId, EventKind.BLUR, 0n, []);
        });
        el = input;
        break;
      }
      case NodeKind.SWITCH: {
        const sw = document.createElement("button");
        sw.type = "button";
        sw.className = "mz-switch";
        sw.setAttribute("role", "switch");
        sw.setAttribute("aria-checked", "false");
        const thumb = document.createElement("span");
        thumb.className = "mz-switch-thumb";
        sw.appendChild(thumb);
        sw.addEventListener("click", () => {
          const checked = sw.getAttribute("aria-checked") !== "true";
          sw.setAttribute("aria-checked", String(checked));
          const hid = state.tree.nodes.get(nodeId)?.handlers.get(EventKind.CHANGE);
          if (hid) {
            emitUiEvent(hid, nodeId, EventKind.CHANGE, mintGestureToken(), [
              { propId: EventFieldId.CHECKED, value: { tag: TypeTag.BOOL, value: checked } },
            ]);
          }
        });
        el = sw;
        break;
      }
      case NodeKind.MODAL: {
        const backdrop = document.createElement("div");
        backdrop.className = "mz-modal-backdrop";
        backdrop.hidden = true;
        backdrop.tabIndex = -1;
        const card = document.createElement("div");
        card.className = "mz-modal-card";
        card.setAttribute("role", "dialog");
        card.setAttribute("aria-modal", "true");
        backdrop.appendChild(card);
        backdrop.addEventListener("click", (e) => {
          if (e.target === backdrop) {
            const hid = state.tree.nodes.get(nodeId)?.handlers.get(EventKind.DISMISS);
            if (hid) emitUiEvent(hid, nodeId, EventKind.DISMISS, mintGestureToken(), []);
          }
        });
        el = backdrop;
        break;
      }
      case NodeKind.POPOVER:
        el = document.createElement("div");
        el.className = "mz-popover";
        el.hidden = true;
        break;
      case NodeKind.SURFACE_2D: {
        const c = document.createElement("canvas");
        c.className = "mz-surface2d";
        c.width = 480;
        c.height = 200;
        el = c;
        break;
      }
      case NodeKind.VIDEO_TILE: {
        const c = document.createElement("canvas");
        c.className = "mz-video-tile";
        c.width = 320;
        c.height = 180;
        state.videoTiles.set(nodeId, c);
        ensureVideoLoop();
        el = c;
        break;
      }
      default:
        el = document.createElement("div");
        break;
    }
    el.dataset.nodeId = String(nodeId);
    return el;
  }

  function containerForElement(el) {
    if (el.classList.contains("mz-modal-backdrop")) return el.firstElementChild || el;
    return el;
  }

  function applySizeSpec(style, prop, val) {
    if (!val || val.tag !== TypeTag.SIZE_SPEC) return;
    if (val.mode === SizeMode.FILL) style[prop] = "100%";
    else if (val.mode === SizeMode.DP) style[prop] = `${val.dp || 0}px`;
    else style[prop] = "";
  }

  function resolveDp(val, isRadius) {
    if (!val) return undefined;
    if (val.tag === TypeTag.TOKEN_ID) return isRadius ? tokenRadiusDp(val.value) : tokenSpaceDp(val.value);
    if (val.tag === TypeTag.F32 || val.tag === TypeTag.I32 || val.tag === TypeTag.U32) return val.value;
    return undefined;
  }

  function syncProps(nodeId) {
    const node = state.tree.nodes.get(nodeId);
    const el = state.elements.get(nodeId);
    if (!node || !el) return;
    const styleEl = el.classList.contains("mz-modal-backdrop") ? containerForElement(el) : el;

    for (const [propId, entry] of node.props) {
      const v = entry.value;
      if (!v) continue;
      switch (propId) {
        case PropId.WIDTH: applySizeSpec(styleEl.style, "width", v); break;
        case PropId.HEIGHT: applySizeSpec(styleEl.style, "height", v); break;
        case PropId.MIN_WIDTH: applySizeSpec(styleEl.style, "minWidth", v); break;
        case PropId.MAX_WIDTH: applySizeSpec(styleEl.style, "maxWidth", v); break;
        case PropId.MIN_HEIGHT: applySizeSpec(styleEl.style, "minHeight", v); break;
        case PropId.MAX_HEIGHT: applySizeSpec(styleEl.style, "maxHeight", v); break;
        case PropId.WEIGHT:
          if (v.tag === TypeTag.F32 || v.tag === TypeTag.I32) styleEl.style.flexGrow = String(Math.max(0, v.value));
          break;
        case PropId.GAP: {
          const dp = resolveDp(v, false);
          if (dp !== undefined) styleEl.style.gap = `${dp}px`;
          break;
        }
        case PropId.PADDING: {
          const dp = resolveDp(v, false);
          if (dp !== undefined) styleEl.style.padding = `${dp}px`;
          break;
        }
        case PropId.PADDING_X: {
          const dp = resolveDp(v, false);
          if (dp !== undefined) styleEl.style.paddingInline = `${dp}px`;
          break;
        }
        case PropId.PADDING_Y: {
          const dp = resolveDp(v, false);
          if (dp !== undefined) styleEl.style.paddingBlock = `${dp}px`;
          break;
        }
        case PropId.PADDING_START: {
          const dp = resolveDp(v, false);
          if (dp !== undefined) styleEl.style.paddingInlineStart = `${dp}px`;
          break;
        }
        case PropId.PADDING_END: {
          const dp = resolveDp(v, false);
          if (dp !== undefined) styleEl.style.paddingInlineEnd = `${dp}px`;
          break;
        }
        case PropId.PADDING_TOP: {
          const dp = resolveDp(v, false);
          if (dp !== undefined) styleEl.style.paddingTop = `${dp}px`;
          break;
        }
        case PropId.PADDING_BOTTOM: {
          const dp = resolveDp(v, false);
          if (dp !== undefined) styleEl.style.paddingBottom = `${dp}px`;
          break;
        }
        case PropId.ALIGN:
          if (v.tag === TypeTag.I32 || v.tag === TypeTag.U32) {
            styleEl.style.alignItems = ["flex-start", "center", "flex-end", "stretch"][v.value] || "";
          }
          break;
        case PropId.JUSTIFY:
          if (v.tag === TypeTag.I32 || v.tag === TypeTag.U32) {
            styleEl.style.justifyContent = ["flex-start", "center", "flex-end", "space-between", "space-around"][v.value] || "";
          }
          break;
        case PropId.OVERFLOW:
          if (v.tag === TypeTag.I32 || v.tag === TypeTag.U32) {
            styleEl.style.overflow = ["visible", "hidden", "auto"][v.value] || "";
          }
          break;
        case PropId.SURFACE:
          if (v.tag === TypeTag.TOKEN_ID) {
            const c = tokenSurfaceColor(v.value) || tokenBorderColor(v.value);
            if (c) styleEl.style.background = c;
          }
          break;
        case PropId.TONE:
          if (v.tag === TypeTag.TOKEN_ID) {
            const c = tokenTextColor(v.value);
            if (c) styleEl.style.color = c;
          }
          break;
        case PropId.BORDER:
          if (v.tag === TypeTag.TOKEN_ID) {
            const c = tokenBorderColor(v.value);
            if (c) styleEl.style.border = `1px solid ${c}`;
          }
          break;
        case PropId.RADIUS: {
          const dp = resolveDp(v, true);
          if (dp !== undefined) styleEl.style.borderRadius = `${dp}px`;
          break;
        }
        case PropId.VARIANT:
          if (v.tag === TypeTag.TOKEN_ID) {
            if (v.value === TokenId.TYPE_TITLE) { styleEl.style.fontSize = "19px"; styleEl.style.fontWeight = "700"; }
            else if (v.value === TokenId.TYPE_SUBTITLE) { styleEl.style.fontSize = "15px"; styleEl.style.fontWeight = "600"; }
            else if (v.value === TokenId.TYPE_BODY) { styleEl.style.fontSize = "14px"; styleEl.style.fontWeight = "400"; }
            else if (v.value === TokenId.TYPE_CAPTION) { styleEl.style.fontSize = "12px"; styleEl.style.fontWeight = "400"; }
            else if (v.value === TokenId.TYPE_MONO) { styleEl.style.fontFamily = "ui-monospace, monospace"; styleEl.style.fontSize = "12px"; }
          } else {
            const s = extractStringProp(entry);
            if (s !== undefined) el.dataset.variant = s;
          }
          break;
        case PropId.LABEL: {
          const s = extractStringProp(entry);
          if (s !== undefined && node.kind === NodeKind.BUTTON) el.textContent = s;
          break;
        }
        case PropId.PLACEHOLDER: {
          const s = extractStringProp(entry);
          if (s !== undefined && node.kind === NodeKind.INPUT) el.placeholder = s;
          break;
        }
        case PropId.DISABLED:
          if (v.tag === TypeTag.BOOL && "disabled" in el) el.disabled = v.value;
          break;
        case PropId.CHECKED:
          if (v.tag === TypeTag.BOOL && node.kind === NodeKind.SWITCH) {
            el.setAttribute("aria-checked", String(v.value));
          }
          break;
        case PropId.MAX_LENGTH:
          if (node.kind === NodeKind.INPUT && (v.tag === TypeTag.I32 || v.tag === TypeTag.U32)) {
            el.maxLength = Math.max(0, v.value);
          }
          break;
        case PropId.SRC: {
          if (node.kind === NodeKind.IMAGE) {
            const raw = extractStringProp(entry);
            const resolved = resolveAssetUrl(raw);
            if (resolved) el.src = resolved;
            else el.removeAttribute("src");
          }
          break;
        }
        case PropId.ICON_NAME: {
          if (node.kind === NodeKind.ICON) {
            const name = (extractStringProp(entry) || "").toLowerCase();
            el.textContent = ICON_GLYPHS[name] || "◆";
            el.title = name;
          }
          break;
        }
        case PropId.OPEN:
          if (v.tag === TypeTag.BOOL && (node.kind === NodeKind.MODAL || node.kind === NodeKind.POPOVER)) {
            el.hidden = !v.value;
          }
          break;
        case PropId.MIRROR:
          if (node.kind === NodeKind.VIDEO_TILE && v.tag === TypeTag.BOOL) {
            el.dataset.mirror = String(v.value);
          }
          break;
        case PropId.ACCESSIBILITY_LABEL: {
          const s = extractStringProp(entry);
          if (s !== undefined) styleEl.setAttribute("aria-label", s);
          break;
        }
        case PropId.ROLE: {
          const s = extractStringProp(entry);
          if (s !== undefined) styleEl.setAttribute("role", s);
          break;
        }
        case PropId.LIVE_REGION: {
          const s = extractStringProp(entry);
          if (s !== undefined) styleEl.setAttribute("aria-live", s);
          break;
        }
      }
    }
    if (node.kind === NodeKind.VIDEO_TILE && el instanceof HTMLCanvasElement) {
      drawVideoTileCanvas(nodeId, el, performance.now());
    }
  }

  function syncText(nodeId) {
    const node = state.tree.nodes.get(nodeId);
    const el = state.elements.get(nodeId);
    if (!node || !el) return;
    if (node.kind === NodeKind.INPUT) {
      if (!state.inputComposing.has(nodeId)) el.value = node.text;
    } else if (node.kind === NodeKind.BUTTON || node.kind === NodeKind.TEXT || node.kind === NodeKind.RICH_TEXT) {
      el.textContent = node.text;
    }
  }

  function syncChildrenOrder(parentId) {
    const parentNode = state.tree.nodes.get(parentId);
    const rawParentEl = state.elements.get(parentId);
    if (!parentNode || !rawParentEl) return;
    const parentEl = containerForElement(rawParentEl);
    for (let i = 0; i < parentNode.children.length; i++) {
      const childEl = state.elements.get(parentNode.children[i]);
      if (!childEl) continue;
      if (parentEl.children[i] !== childEl) {
        parentEl.insertBefore(childEl, parentEl.children[i] || null);
      }
    }
  }

  function applySurfaceFrame(bytes) {
    const frame = decodeSurface2dFrame(bytes);
    state.surfaceFrames.set(frame.nodeId, frame);
    const canvas = state.elements.get(frame.nodeId);
    if (!(canvas instanceof HTMLCanvasElement)) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    for (const cmd of frame.commands) {
      switch (cmd.op) {
        case Surface2dOp.CLEAR:
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = rgbaToCss(cmd.colorRgba);
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          break;
        case Surface2dOp.SAVE: ctx.save(); break;
        case Surface2dOp.RESTORE: ctx.restore(); break;
        case Surface2dOp.TRANSFORM: ctx.transform(cmd.a, cmd.b, cmd.c, cmd.d, cmd.tx, cmd.ty); break;
        case Surface2dOp.CLIP_RECT:
          ctx.beginPath();
          ctx.rect(cmd.x, cmd.y, cmd.w, cmd.h);
          ctx.clip();
          break;
        case Surface2dOp.FILL_RECT:
          ctx.fillStyle = rgbaToCss(cmd.colorRgba);
          if (cmd.radius > 0 && ctx.roundRect) {
            ctx.beginPath();
            ctx.roundRect(cmd.x, cmd.y, cmd.w, cmd.h, cmd.radius);
            ctx.fill();
          } else {
            ctx.fillRect(cmd.x, cmd.y, cmd.w, cmd.h);
          }
          break;
        case Surface2dOp.STROKE_PATH: {
          ctx.strokeStyle = rgbaToCss(cmd.colorRgba);
          ctx.lineWidth = Math.max(0.5, cmd.strokeWidth);
          ctx.beginPath();
          let pi = 0;
          for (const verb of cmd.verbs) {
            if (verb === PathVerb.MOVE_TO) ctx.moveTo(cmd.points[pi++], cmd.points[pi++]);
            else if (verb === PathVerb.LINE_TO) ctx.lineTo(cmd.points[pi++], cmd.points[pi++]);
            else if (verb === PathVerb.QUAD_TO) ctx.quadraticCurveTo(cmd.points[pi++], cmd.points[pi++], cmd.points[pi++], cmd.points[pi++]);
            else if (verb === PathVerb.CUBIC_TO) ctx.bezierCurveTo(cmd.points[pi++], cmd.points[pi++], cmd.points[pi++], cmd.points[pi++], cmd.points[pi++], cmd.points[pi++]);
            else if (verb === PathVerb.CLOSE) ctx.closePath();
          }
          ctx.stroke();
          break;
        }
        case Surface2dOp.DRAW_TEXT:
          ctx.fillStyle = rgbaToCss(cmd.colorRgba);
          ctx.font = `${cmd.sizeDp}px system-ui, sans-serif`;
          ctx.fillText(cmd.text, cmd.x, cmd.y);
          break;
        case Surface2dOp.BLIT_ASSET:
          ctx.save();
          ctx.globalAlpha = Math.max(0, Math.min(1, cmd.alpha));
          ctx.fillStyle = "rgba(59,130,246,0.28)";
          ctx.fillRect(cmd.dx, cmd.dy, cmd.dw, cmd.dh);
          ctx.restore();
          break;
      }
    }
    sendHostMessage(encodeControlMessage({
      type: ControlMsgType.SURFACE_FRAME_TICK,
      nodeId: frame.nodeId,
      frameSeq: frame.frameSeq,
      timestampMs: performance.now(),
      widthDp: canvas.width,
      heightDp: canvas.height,
    }));
  }

  function applyCommit(bytes) {
    const startUs = performance.now() * 1000;
    const diff = state.tree.applyCommitBytes(bytes, (nodeId, expectedRev) => {
      if (state.inputComposing.has(nodeId)) return true;
      const curRev = state.inputRevisions.get(nodeId) || 0;
      return expectedRev !== 0 && expectedRev < curRev;
    });

    for (const nodeId of diff.destroyed) {
      const el = state.elements.get(nodeId);
      if (el) el.remove();
      state.elements.delete(nodeId);
      state.inputRevisions.delete(nodeId);
      state.inputComposing.delete(nodeId);
      state.surfaceFrames.delete(nodeId);
      state.videoTiles.delete(nodeId);
    }

    const parentsToSync = new Set();
    for (const nodeId of diff.created) {
      const node = state.tree.nodes.get(nodeId);
      if (!node) continue;
      const el = createDomElement(nodeId, node.kind);
      state.elements.set(nodeId, el);
      const parentId = node.parentId === null ? 0 : node.parentId;
      const parentNode = state.tree.nodes.get(parentId);
      const rawParentEl = state.elements.get(parentId);
      if (rawParentEl && parentNode) {
        const parentEl = containerForElement(rawParentEl);
        const idx = parentNode.children.indexOf(nodeId);
        parentEl.insertBefore(el, parentEl.children[idx] || null);
        parentsToSync.add(parentId);
      }
    }

    for (const nodeId of diff.updatedProps) syncProps(nodeId);
    for (const nodeId of diff.updatedText) syncText(nodeId);
    for (const pid of diff.reorderedParents) parentsToSync.add(pid);
    for (const mv of diff.moved) parentsToSync.add(mv.newParentId);
    for (const pid of parentsToSync) syncChildrenOrder(pid);

    ensureVideoLoop();

    const durationUs = Math.max(1, Math.round(performance.now() * 1000 - startUs));
    state.lastOps = diff.packet.ops.length;
    state.lastCommitBytes = bytes.byteLength;
    state.lastApplyUs = durationUs;
    state.commitHistory.unshift(
      `#${diff.packet.commitSeq} (ack=${diff.packet.ackEventSeq}) ops=${diff.packet.ops.length} bytes=${bytes.byteLength} apply=${durationUs}us`
    );
    if (state.commitHistory.length > 50) state.commitHistory.pop();
    renderTreeInspector();

    sendHostMessage(encodeControlMessage({
      type: ControlMsgType.ACK_COMMIT,
      commitSeq: diff.packet.commitSeq,
      grantedCredits: 1,
      applyDurationUs: durationUs,
    }));
  }

  function renderTreeInspector() {
    const handlers = state.tree.countHandlers(state.tree.nodes);
    const items = [
      ["commit:", state.tree.commitSeq],
      ["nodes:", state.tree.nodes.size],
      ["last ops:", state.lastOps],
      ["last bytes:", formatBytes(state.lastCommitBytes)],
      ["apply:", `${state.lastApplyUs} us`],
      ["handlers:", handlers],
    ];
    elWireStats.textContent = "";
    for (const [label, val] of items) {
      const cell = document.createElement("div");
      cell.className = "stat-cell";
      const sp = document.createElement("span");
      sp.textContent = label;
      cell.append(sp, String(val));
      elWireStats.appendChild(cell);
    }

    const lines = [];
    const dump = (id, depth) => {
      const n = state.tree.nodes.get(id);
      if (!n) return;
      const pad = "  ".repeat(depth);
      const kindName = NODE_KIND_NAME[n.kind] || `KIND_${n.kind}`;
      const bits = [];
      if (n.text) bits.push(`text=${JSON.stringify(n.text.length > 36 ? n.text.slice(0, 36) + "…" : n.text)}`);
      const lbl = extractStringProp(n.props.get(PropId.LABEL));
      if (lbl) bits.push(`label=${JSON.stringify(lbl)}`);
      const trk = extractStringProp(n.props.get(PropId.TRACK_ID));
      if (trk) bits.push(`track=${JSON.stringify(trk)}`);
      if (n.handlers.size > 0) bits.push(`handlers=${n.handlers.size}`);
      lines.push(`${pad}${kindName}#${id}${bits.length ? " " + bits.join(" ") : ""}`);
      for (const cid of n.children) dump(cid, depth + 1);
    };
    dump(0, 0);
    elTreeView.textContent = lines.join("\n") || "(empty)";
    elCommitLog.textContent = state.commitHistory.join("\n") || "(none)";
  }

  // ---------------------------------------------------------------------------
  // Capability Emulator
  // ---------------------------------------------------------------------------
  function b64url(str) {
    return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function makeMockJwt(audience) {
    const user = elUserName.value.trim() || "Alice";
    const nowSec = Math.floor(Date.now() / 1000);
    const hdr = b64url(JSON.stringify({ alg: "EdDSA", typ: "JWT", emu: true }));
    const body = b64url(JSON.stringify({
      iss: "mezon-host-emulator",
      aud: audience,
      sub: `user_${user.toLowerCase().replace(/[^a-z0-9]/g, "_") || "alice"}`,
      name: user,
      iat: nowSec,
      exp: nowSec + 300,
    }));
    return `${hdr}.${body}.emulator_unsigned_dev_sig`;
  }

  function setAuthBadge(mode, label) {
    state.authMode = mode;
    if (elAuthModeBadge) elAuthModeBadge.textContent = label;
  }

  function parseWebAppDataClient(raw) {
    const params = new URLSearchParams(raw);
    const displayName = elUserName.value.trim() || "Alice";
    const fallbackId = (elAuthUserId && elAuthUserId.value.trim()) || `user_${displayName.toLowerCase().replace(/[^a-z0-9]/g, "_") || "alice"}`;
    const queryId = params.get("query_id") || "";
    const authDate = Number.parseInt(params.get("auth_date") || "0", 10) || 0;
    let id = fallbackId;
    let username = fallbackId;
    let disp = displayName;
    let avatarUrl = "";
    const userRaw = params.get("user");
    if (userRaw) {
      try {
        const u = JSON.parse(userRaw);
        if (u && typeof u === "object") {
          if (u.id !== undefined && u.id !== null && String(u.id)) id = String(u.id);
          if (typeof u.username === "string" && u.username) username = u.username;
          if (typeof u.display_name === "string" && u.display_name) disp = u.display_name;
          else if (typeof u.displayName === "string" && u.displayName) disp = u.displayName;
          if (typeof u.avatar_url === "string" && u.avatar_url) avatarUrl = u.avatar_url;
          else if (typeof u.avatarUrl === "string" && u.avatarUrl) avatarUrl = u.avatarUrl;
        }
      } catch {}
    }
    const expiresAtMs = authDate > 0 ? authDate * 1000 + 240000 : Date.now() + 240000;
    const user = { id, username, displayName: disp };
    if (avatarUrl) user.avatarUrl = avatarUrl;
    return { webAppData: raw, queryId, authDate, expiresAtMs, user };
  }

  function makeMockHostSession() {
    const user = elUserName.value.trim() || "Alice";
    const id = `user_${user.toLowerCase().replace(/[^a-z0-9]/g, "_") || "alice"}`;
    const authDate = Math.floor(Date.now() / 1000);
    const userJson = JSON.stringify({ id, username: id, display_name: user, avatar_url: "" });
    const webAppData = `query_id=emu_${authDate}&user=${encodeURIComponent(userJson)}&auth_date=${authDate}&signature=emu_sig&hash=emu_hash`;
    return {
      webAppData,
      queryId: `emu_${authDate}`,
      authDate,
      expiresAtMs: (authDate + 240) * 1000,
      user: { id, username: id, displayName: user },
    };
  }

  async function resolveHostSession() {
    const override = state.customWebAppData.trim();
    if (override) {
      setAuthBadge("custom_web_app_data", "custom web_app_data");
      return parseWebAppDataClient(override);
    }
    const displayName = elUserName.value.trim() || "Alice";
    const customUid = elAuthUserId ? elAuthUserId.value.trim() : "";
    const qs = new URLSearchParams({ displayName });
    if (customUid) {
      qs.set("userId", customUid);
      qs.set("username", customUid);
    }
    try {
      const resp = await fetch(`/api/host-session?${qs.toString()}`, { cache: "no-store" });
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.signed && typeof data.webAppData === "string" && data.webAppData) {
          setAuthBadge(
            data.mode || "signed",
            data.mode === "static_web_app_data" ? "static (CLI)" : "signed (CLI)"
          );
          return {
            webAppData: data.webAppData,
            queryId: data.queryId || "",
            authDate: data.authDate || 0,
            expiresAtMs: data.expiresAtMs || Date.now() + 240000,
            user: data.user || { id: customUid || "user_alice", username: customUid || "user_alice", displayName },
          };
        }
      }
    } catch {}
    setAuthBadge("mock", "unsigned mock");
    return makeMockHostSession();
  }

  async function probeHostSessionMode() {
    if (state.customWebAppData.trim()) {
      setAuthBadge("custom_web_app_data", "custom web_app_data");
      return;
    }
    try {
      const resp = await fetch("/api/host-session", { cache: "no-store" });
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.signed) {
          setAuthBadge(
            data.mode || "signed",
            data.mode === "static_web_app_data" ? "static (CLI)" : "signed (CLI)"
          );
          return;
        }
      }
    } catch {}
    setAuthBadge("mock", "unsigned mock");
  }

  async function handleCapCall(bytes) {
    let msg;
    try {
      msg = decodeControlMessage(bytes);
    } catch (err) {
      addLog("error", "WIRE", `Bad control message: ${err}`);
      return;
    }
    if (msg.type === ControlMsgType.CAP_CANCEL) {
      state.remoteVideoSubs.delete(msg.reqId);
      state.voiceSubs.delete(msg.reqId);
      state.audioMeterSubs.delete(msg.reqId);
      cancelPendingPromptsForReq(msg.reqId);
      addLog("debug", "CAP", `CAP_CANCEL req=${msg.reqId}`);
      return;
    }

    let payload = {};
    try { payload = msg.payload ? JSON.parse(msg.payload) : {}; } catch {
      sendHostMessage(encodeControlMessage({
        type: ControlMsgType.CAP_RESULT,
        reqId: msg.reqId,
        status: CapStatus.INVALID_ARGS,
        payload: JSON.stringify({ error: "Invalid JSON payload" }),
      }));
      return;
    }

    const capName = CAP_ID_NAME[msg.capId] || String(msg.capId);
    const caps = (state.manifest && state.manifest.capabilities) || {};
    addLog("rpc", capName, `req=${msg.reqId} m=${msg.methodId} ${JSON.stringify(payload)}`);

    const replyOk = (result) => {
      sendHostMessage(encodeControlMessage({
        type: ControlMsgType.CAP_RESULT,
        reqId: msg.reqId,
        status: CapStatus.OK,
        payload: JSON.stringify(result),
      }));
    };
    const replyErr = (status, error) => {
      addLog("warn", capName, `req=${msg.reqId} -> err(${status}): ${error}`);
      sendHostMessage(encodeControlMessage({
        type: ControlMsgType.CAP_RESULT,
        reqId: msg.reqId,
        status,
        payload: JSON.stringify({ error }),
      }));
    };

    try {
      switch (msg.capId) {
        case CapId.KV: {
          if (msg.methodId === 1) replyOk(kvGet(String(payload.key ?? "")));
          else if (msg.methodId === 2) { kvSet(String(payload.key ?? ""), String(payload.value ?? "")); replyOk(true); }
          else if (msg.methodId === 3) { kvDelete(String(payload.key ?? "")); replyOk(true); }
          else if (msg.methodId === 4) {
            const prefix = typeof payload.prefix === "string" ? payload.prefix : undefined;
            replyOk(kvBackendEntries().map(([k]) => k).filter((k) => !prefix || k.startsWith(prefix)));
          } else if (msg.methodId === 5) replyOk(kvUsageBytes());
          else replyErr(CapStatus.INVALID_ARGS, `Unsupported KV method ${msg.methodId}`);
          break;
        }
        case CapId.AUTH: {
          const auds = caps.auth_audiences || [];
          if (auds.length === 0) { replyErr(CapStatus.PERMISSION_DENIED, "auth_audiences is empty in manifest"); break; }
          if (msg.methodId === 2) { replyOk(await resolveHostSession()); break; }
          const reqAud = String(payload.audience ?? "");
          if (reqAud && !auds.includes(reqAud)) {
            replyErr(CapStatus.PERMISSION_DENIED, `Audience not declared in manifest: ${reqAud}`);
            break;
          }
          replyOk(makeMockJwt(reqAud || auds[0]));
          break;
        }
        case CapId.NET: {
          const rawUrl = String(payload.url ?? "");
          let u;
          try { u = new URL(rawUrl); } catch { replyErr(CapStatus.INVALID_ARGS, `Invalid URL: ${rawUrl}`); break; }
          const allow = caps.network_allowlist || [];
          const allowed = allow.some((entry) => {
            try { return new URL(entry).origin === u.origin; } catch { return false; }
          });
          if (!allowed) {
            replyErr(CapStatus.SSRF_BLOCKED, `Origin not in network_allowlist: ${u.origin}`);
            break;
          }
          const init = (payload.init && typeof payload.init === "object") ? payload.init : {};
          const resp = await fetch(u.toString(), {
            method: init.method || "GET",
            headers: init.headers || undefined,
            body: init.body !== undefined ? String(init.body) : undefined,
            redirect: "manual",
            credentials: "omit",
          });
          if (resp.type === "opaqueredirect" || (resp.status >= 300 && resp.status < 400)) {
            replyErr(CapStatus.SSRF_BLOCKED, "Blocked redirect response in emulator");
            break;
          }
          const MAX_EMU_NET_BYTES = 2 * 1024 * 1024;
          const clHeader = resp.headers.get("content-length");
          if (clHeader && Number(clHeader) > MAX_EMU_NET_BYTES) {
            replyErr(CapStatus.QUOTA_EXCEEDED, "Response body exceeds 2 MiB limit");
            break;
          }
          let body = "";
          if (resp.body && typeof resp.body.getReader === "function") {
            const reader = resp.body.getReader();
            const chunks = [];
            let totalBytes = 0;
            let tooLarge = false;
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                totalBytes += value.byteLength;
                if (totalBytes > MAX_EMU_NET_BYTES) {
                  tooLarge = true;
                  await reader.cancel().catch(() => {});
                  break;
                }
                chunks.push(value);
              }
            }
            if (tooLarge) {
              replyErr(CapStatus.QUOTA_EXCEEDED, "Response body exceeds 2 MiB limit");
              break;
            }
            const merged = new Uint8Array(totalBytes);
            let off = 0;
            for (const c of chunks) { merged.set(c, off); off += c.byteLength; }
            body = new TextDecoder("utf-8", { fatal: false }).decode(merged);
          } else {
            body = await resp.text();
            if (new TextEncoder().encode(body).byteLength > MAX_EMU_NET_BYTES) {
              replyErr(CapStatus.QUOTA_EXCEEDED, "Response body exceeds 2 MiB limit");
              break;
            }
          }
          const headers = {};
          resp.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
          replyOk({ status: resp.status, headers, body });
          break;
        }
        case CapId.CHAT: {
          if (msg.methodId === 1) { replyOk(Boolean(caps.chat_card_post)); break; }
          if (msg.methodId === 4) {
            if (!consumeGestureToken(msg.userGestureToken)) {
              replyErr(CapStatus.GESTURE_REQUIRED, "Valid user gesture token required for openDeepLink");
              break;
            }
            const target = String(payload.target ?? "").trim();
            const isSafeTarget = (() => {
              if (!target || target.length > 2048 || /[\x00-\x20\x7f\\]/.test(target)) return false;
              const hasInstall = (p) => {
                const low = p.replace(/^\/+/, "").toLowerCase();
                const m = (r) => low === r || low.startsWith(`${r}/`) || low.startsWith(`${r}?`) || low.startsWith(`${r}#`);
                return m("capp/install") || m("app/install");
              };
              if (target.startsWith("https://")) {
                try {
                  const tu = new URL(target);
                  return tu.protocol === "https:" && !tu.username && !tu.password && !hasInstall(tu.pathname);
                } catch {
                  return false;
                }
              }
              if (target.startsWith("mezon://") || target.startsWith("mezon.ai://")) {
                const rest = target.startsWith("mezon://") ? target.slice(8) : target.slice(11);
                return Boolean(rest) && !rest.includes("@") && !hasInstall(rest);
              }
              return false;
            })();
            if (!isSafeTarget) { replyErr(CapStatus.INVALID_ARGS, "Invalid or disallowed deep link target"); break; }
            appendChatCard("DEEP LINK", target);
            replyOk({ ok: true, target });
            break;
          }
          if (!caps.chat_card_post) { replyErr(CapStatus.PERMISSION_DENIED, "chat_card_post disabled in manifest"); break; }
          if (msg.methodId === 2 || msg.methodId === 3) {
            if (!consumeGestureToken(msg.userGestureToken)) {
              replyErr(CapStatus.GESTURE_REQUIRED, "Valid user gesture token required for chat action");
              break;
            }
            const now = Date.now();
            while (state.chatTimestamps.length > 0 && now - state.chatTimestamps[0] > 10000) {
              state.chatTimestamps.shift();
            }
            if (state.chatTimestamps.length >= 5) {
              replyErr(CapStatus.RATE_LIMITED, "Chat rate limit exceeded");
              break;
            }
            state.chatTimestamps.push(now);
            appendChatCard(msg.methodId === 2 ? "CHAT CARD" : "CHAT REPLY", payload.card || payload.payload || payload);
            replyOk({ ok: true });
            break;
          }
          replyErr(CapStatus.INVALID_ARGS, `Unsupported CHAT method ${msg.methodId}`);
          break;
        }
        case CapId.MEDIA: {
          if (msg.methodId === 1) {
            if (!caps.sfu_audio_meter) { replyErr(CapStatus.PERMISSION_DENIED, "sfu_audio_meter disabled"); break; }
            await ensureMediaPermission("audio", "Monitor microphone audio levels", msg.reqId);
            state.audioMeterSubs.add(msg.reqId);
            replyOk({ subscribed: true });
          } else if (msg.methodId === 2) {
            if (!consumeGestureToken(msg.userGestureToken)) {
              replyErr(CapStatus.GESTURE_REQUIRED, "Gesture token required for pickMedia");
              break;
            }
            if (payload.source === "camera") {
              await ensureMediaPermission("camera", "Capture a photo with your camera", msg.reqId);
              const captured = await openCameraCaptureModal(payload, msg.reqId);
              replyOk(captured);
            } else {
              replyOk({
                assetToken: `media_emu_${Date.now()}`,
                mimeType: "image/png",
                width: 512,
                height: 512,
                byteSize: 1024,
              });
            }
          } else if (msg.methodId === 3) {
            if (!caps.sfu_remote_video && !caps.sfu_voice_room) {
              replyErr(CapStatus.PERMISSION_DENIED, "sfu_remote_video disabled");
              break;
            }
            replyOk(state.remoteVideoSnapshot);
          } else if (msg.methodId === 4) {
            if (!caps.sfu_remote_video && !caps.sfu_voice_room) {
              replyErr(CapStatus.PERMISSION_DENIED, "sfu_remote_video disabled");
              break;
            }
            state.remoteVideoSubs.add(msg.reqId);
            sendHostMessage(encodeControlMessage({
              type: ControlMsgType.CAP_STREAM_CHUNK,
              reqId: msg.reqId,
              seq: 1,
              isFinal: false,
              payload: JSON.stringify(state.remoteVideoSnapshot),
            }));
            replyOk({ subscribed: true, snapshot: state.remoteVideoSnapshot });
          } else if (msg.methodId >= 5 && msg.methodId <= 11) {
            if (!caps.sfu_voice_room) { replyErr(CapStatus.PERMISSION_DENIED, "sfu_voice_room disabled"); break; }
            if (msg.methodId === 5) {
              if (!consumeGestureToken(msg.userGestureToken)) {
                replyErr(CapStatus.GESTURE_REQUIRED, "Gesture token required for voiceJoin");
                break;
              }
              const wantAudio = payload.audio !== false;
              const wantVideo = Boolean(payload.video);
              if (wantAudio) {
                await ensureMediaPermission("audio", "Join voice room with microphone audio", msg.reqId);
              }
              if (wantVideo) {
                await ensureMediaPermission("camera", "Join voice room with camera video", msg.reqId);
              }
              state.voiceSession = {
                state: "connected",
                roomKey: String(payload.roomKey || "emu-room"),
                localMicEnabled: wantAudio,
                localCameraEnabled: wantVideo,
                localScreenEnabled: false,
                participants: elRemoteCam.checked ? [{ scopedId: "user_peer_bob", displayName: "Bob" }] : [],
              };
              emitVoiceSnapshot();
              replyOk(state.voiceSession);
            } else if (msg.methodId === 6) {
              state.voiceSession = {
                state: "disconnected",
                roomKey: null,
                localMicEnabled: false,
                localCameraEnabled: false,
                localScreenEnabled: false,
                participants: [],
              };
              emitVoiceSnapshot();
              replyOk(state.voiceSession);
            } else if (msg.methodId === 7 || msg.methodId === 8 || msg.methodId === 9) {
              if (typeof payload.enabled !== "boolean") {
                replyErr(CapStatus.INVALID_ARGS, "enabled boolean required");
                break;
              }
              if (payload.enabled && !consumeGestureToken(msg.userGestureToken)) {
                replyErr(CapStatus.GESTURE_REQUIRED, "Gesture token required to enable media");
                break;
              }
              if (payload.enabled && state.voiceSession.state !== "connected") {
                replyErr(CapStatus.INVALID_ARGS, "Must join voice room first");
                break;
              }
              if (payload.enabled && msg.methodId === 7) {
                await ensureMediaPermission("audio", "Enable microphone in voice room", msg.reqId);
              } else if (payload.enabled && msg.methodId === 8) {
                await ensureMediaPermission("camera", "Enable camera in voice room", msg.reqId);
              }
              if (msg.methodId === 7) state.voiceSession.localMicEnabled = payload.enabled;
              if (msg.methodId === 8) state.voiceSession.localCameraEnabled = payload.enabled;
              if (msg.methodId === 9) state.voiceSession.localScreenEnabled = payload.enabled;
              emitVoiceSnapshot();
              replyOk(state.voiceSession);
            } else if (msg.methodId === 10) {
              state.voiceSubs.add(msg.reqId);
              sendHostMessage(encodeControlMessage({
                type: ControlMsgType.CAP_STREAM_CHUNK,
                reqId: msg.reqId,
                seq: 1,
                isFinal: false,
                payload: JSON.stringify(state.voiceSession),
              }));
              replyOk({ subscribed: true, snapshot: state.voiceSession });
            } else {
              replyOk(state.voiceSession);
            }
          } else {
            replyErr(CapStatus.INVALID_ARGS, `Unsupported MEDIA method ${msg.methodId}`);
          }
          break;
        }
        case CapId.PAYMENTS: {
          if (msg.methodId === 1) { replyOk(Boolean(caps.payments)); break; }
          if (!caps.payments) { replyErr(CapStatus.PERMISSION_DENIED, "payments disabled in manifest"); break; }
          if (msg.methodId !== 2) { replyErr(CapStatus.INVALID_ARGS, `Unsupported PAYMENTS method ${msg.methodId}`); break; }
          if (!consumeGestureToken(msg.userGestureToken)) {
            replyErr(CapStatus.GESTURE_REQUIRED, "Gesture token required for payment");
            break;
          }
          const productId = String(payload.productId ?? "");
          const amountMinor = Number(payload.amountMinor ?? 0);
          const currency = String(payload.currency ?? "USD");
          const idempotencyKey = String(payload.idempotencyKey ?? "");
          if (!productId || !Number.isInteger(amountMinor) || amountMinor <= 0 || !idempotencyKey) {
            replyErr(CapStatus.INVALID_ARGS, "Invalid purchase request parameters");
            break;
          }
          const existing = state.paymentReceipts.get(idempotencyKey);
          if (existing) { replyOk(existing); break; }
          const ok = window.confirm(`Mock Payment Checkout\n\nProduct: ${productId}\nAmount: ${(amountMinor / 100).toFixed(2)} ${currency}\n\nApprove purchase?`);
          if (!ok) { replyErr(CapStatus.PERMISSION_DENIED, "User cancelled payment"); break; }
          const receipt = {
            transactionId: `tx_emu_${Date.now()}`,
            provider: "mezon_web_checkout",
            productId,
            amountMinor,
            currency,
            verified: true,
          };
          state.paymentReceipts.set(idempotencyKey, receipt);
          replyOk(receipt);
          break;
        }
        case CapId.LOG:
          addLog(String(payload.level || "info"), "GUEST", String(payload.message ?? JSON.stringify(payload)));
          break;
        case CapId.COMPUTE:
          replyErr(CapStatus.PERMISSION_DENIED, "wasm_compute emulation not supported in local browser preview");
          break;
        case CapId.PERMISSIONS: {
          if (msg.methodId === 1) {
            const scopes = Array.isArray(payload.scopes) ? payload.scopes.map(String) : VALID_PERM_SCOPES;
            const grants = {};
            let bad = false;
            for (const s of scopes) {
              if (!VALID_PERM_SCOPES.includes(s)) { bad = true; break; }
              grants[s] = getPermissionStatus(s);
            }
            if (bad) { replyErr(CapStatus.INVALID_ARGS, "Unknown permission scope"); break; }
            replyOk({ grants });
          } else if (msg.methodId === 2) {
            const scope = String(payload.scope ?? "");
            if (!VALID_PERM_SCOPES.includes(scope)) { replyErr(CapStatus.INVALID_ARGS, `Unknown permission scope: ${scope}`); break; }
            if (!isPermDeclared(scope)) { replyErr(CapStatus.PERMISSION_DENIED, `Permission scope '${scope}' is not declared in manifest`); break; }
            if (!consumeGestureToken(msg.userGestureToken)) { replyErr(CapStatus.GESTURE_REQUIRED, "Gesture token required to request permission"); break; }
            const existing = state.permissionGrants.get(scope);
            if (existing && existing.status === "granted") {
              replyOk({ scope, status: "granted", mode: existing.mode });
              break;
            }
            const decision = await promptPermissionModal(scope, typeof payload.reason === "string" ? payload.reason : "", msg.reqId);
            if (decision.cancelled) return;
            if (decision.granted) {
              setPermissionGrant(scope, true, decision.mode);
              replyOk({ scope, status: "granted", mode: decision.mode });
            } else {
              setPermissionGrant(scope, false, "denied");
              replyOk({ scope, status: "denied", mode: "denied" });
            }
          } else if (msg.methodId === 3) {
            const scope = String(payload.scope ?? "");
            if (!VALID_PERM_SCOPES.includes(scope)) { replyErr(CapStatus.INVALID_ARGS, `Unknown permission scope: ${scope}`); break; }
            if (!isPermDeclared(scope)) { replyErr(CapStatus.PERMISSION_DENIED, `Permission scope '${scope}' is not declared in manifest`); break; }
            revokePermissionGrant(scope);
            replyOk({ scope, status: "prompt" });
          } else {
            replyErr(CapStatus.INVALID_ARGS, `Unsupported PERMISSIONS method ${msg.methodId}`);
          }
          break;
        }
        case CapId.WALLET: {
          if (msg.methodId === 1) {
            const enabled = Boolean(caps.wallet_send_token);
            replyOk({ enabled, sendToken: enabled, permission: getPermissionStatus("wallet.send_token") });
            break;
          }
          if (msg.methodId !== 2) { replyErr(CapStatus.INVALID_ARGS, `Unsupported WALLET method ${msg.methodId}`); break; }
          if (!caps.wallet_send_token) { replyErr(CapStatus.PERMISSION_DENIED, "wallet_send_token disabled in manifest"); break; }
          if (!consumeGestureToken(msg.userGestureToken)) { replyErr(CapStatus.GESTURE_REQUIRED, "Gesture token required for wallet transfer"); break; }
          const recipientId = String(payload.recipientId ?? "").trim();
          const amount = (typeof payload.amount === "number" && Number.isSafeInteger(payload.amount) && payload.amount > 0)
            ? String(payload.amount)
            : (typeof payload.amount === "string" ? payload.amount.trim() : "");
          const token = String(payload.token ?? "MEZON").trim().toUpperCase();
          const purpose = String(payload.purpose ?? "p2p").trim();
          const memo = typeof payload.memo === "string" && payload.memo.length > 0 ? payload.memo : "";
          const idempotencyKey = String(payload.idempotencyKey ?? "").trim();
          if (!recipientId || recipientId.length > 128 || !WALLET_AMOUNT_RE.test(amount) || !WALLET_TOKEN_RE.test(token) || !VALID_WALLET_PURPOSES.includes(purpose) || memo.length > 256 || !idempotencyKey || idempotencyKey.length > 128) {
            replyErr(CapStatus.INVALID_ARGS, "Invalid wallet transfer parameters");
            break;
          }
          const fingerprint = `${recipientId}|${amount}|${token}|${purpose}|${memo}`;
          const existing = state.walletReceipts.get(idempotencyKey);
          if (existing) {
            if (existing.fingerprint !== fingerprint) {
              replyErr(CapStatus.INVALID_ARGS, "Idempotency key reused with mismatched wallet transfer parameters");
            } else {
              replyOk(existing.receipt);
            }
            break;
          }
          const inFlight = state.inFlightWalletTransfers.get(idempotencyKey);
          if (inFlight) {
            if (inFlight.fingerprint !== fingerprint) {
              replyErr(CapStatus.INVALID_ARGS, "Idempotency key reused concurrently with mismatched wallet parameters");
              break;
            }
            const sharedReceipt = await inFlight.promise;
            replyOk(sharedReceipt);
            break;
          }
          const permStatus = getPermissionStatus("wallet.send_token");
          if (permStatus === "denied") { replyErr(CapStatus.PERMISSION_DENIED, "wallet.send_token permission denied by user"); break; }
          if (permStatus === "prompt") {
            const decision = await promptPermissionModal("wallet.send_token", `Send ${amount} ${token} to ${recipientId}`, msg.reqId);
            if (decision.cancelled) return;
            if (!decision.granted) {
              setPermissionGrant("wallet.send_token", false, "denied");
              replyErr(CapStatus.PERMISSION_DENIED, "wallet.send_token permission denied by user");
              break;
            }
            setPermissionGrant("wallet.send_token", true, decision.mode);
          }
          const req = { recipientId, amount, token, purpose, memo, idempotencyKey };
          const transferPromise = (async () => {
            const confirmRes = await promptWalletConfirmModal(req, msg.reqId);
            if (confirmRes && confirmRes.cancelled) {
              throw Object.assign(new Error("Wallet transfer cancelled"), { cancelled: true });
            }
            if (!confirmRes) {
              throw Object.assign(new Error("User cancelled wallet transfer confirmation"), { statusCode: CapStatus.PERMISSION_DENIED });
            }
            if (token === "MEZON") {
              const amtBig = BigInt(amount);
              if (amtBig > state.walletBalance) {
                throw Object.assign(new Error(`Insufficient MEZON balance (${state.walletBalance.toString()} available)`), { statusCode: CapStatus.QUOTA_EXCEEDED });
              }
              state.walletBalance -= amtBig;
            }
            const txId = `tx_emu_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
            const txHash = `0x${await sha256Hex(`${txId}|${fingerprint}`)}`;
            const receipt = {
              transactionId: txId,
              txHash,
              status: "confirmed",
              recipientId,
              amount,
              token,
              purpose,
              ...(memo ? { memo } : {}),
              timestampMs: Date.now(),
            };
            state.walletReceipts.set(idempotencyKey, { fingerprint, receipt });
            state.walletTxs.unshift(receipt);
            renderPermissionsInspector();
            return receipt;
          })();
          state.inFlightWalletTransfers.set(idempotencyKey, { fingerprint, promise: transferPromise });
          try {
            const receipt = await transferPromise;
            replyOk(receipt);
          } finally {
            consumeOncePermission("wallet.send_token");
            if (state.inFlightWalletTransfers.get(idempotencyKey)?.promise === transferPromise) {
              state.inFlightWalletTransfers.delete(idempotencyKey);
            }
          }
          break;
        }
        default:
          replyErr(CapStatus.INVALID_ARGS, `Unknown capability ${msg.capId}`);
          break;
      }
    } catch (err) {
      if (err && err.cancelled) return;
      const code = err && typeof err.statusCode === "number" ? err.statusCode : CapStatus.HOST_ERROR;
      replyErr(code, err instanceof Error ? err.message : String(err));
    }
  }

  // ---------------------------------------------------------------------------
  // Host Camera Capture Modal (CapId.MEDIA method 2, source === "camera")
  // ---------------------------------------------------------------------------
  const MAX_CAMERA_COMBINED_DATA_URL_LEN = 1200000;

  function stopActiveCamera(cancelReason) {
    const sess = state.activeCameraSession;
    state.activeCameraSession = null;
    if (sess) {
      if (sess.stream) {
        try {
          for (const tr of sess.stream.getTracks()) tr.stop();
        } catch {}
      }
      if (elCamVideo) elCamVideo.srcObject = null;
      if (elCamModal) elCamModal.hidden = true;
      if (cancelReason && sess.reject) {
        const err = Object.assign(new Error(cancelReason), { statusCode: CapStatus.PERMISSION_DENIED });
        sess.reject(err);
      }
    } else if (elCamModal && !elCamModal.hidden) {
      if (elCamVideo) elCamVideo.srcObject = null;
      elCamModal.hidden = true;
    }
  }

  function encodeDataUrlPair(source, srcW, srcH, req) {
    const mirror = req.mirror !== false;
    const targetMaxW = Math.min(1280, Math.max(160, Number(req.maxWidth) || 640));
    const targetMaxH = Math.min(1280, Math.max(160, Number(req.maxHeight) || 480));
    const includeFull = req.includeFullFrame !== false;

    const fullScale = Math.min(1, 1280 / srcW, 720 / srcH);
    const fw = Math.max(1, Math.round(srcW * fullScale));
    const fh = Math.max(1, Math.round(srcH * fullScale));
    const fullCanvas = document.createElement("canvas");
    fullCanvas.width = fw;
    fullCanvas.height = fh;
    const fctx = fullCanvas.getContext("2d");
    if (!fctx) throw new Error("Canvas 2D unavailable");
    fctx.save();
    if (mirror) {
      fctx.translate(fw, 0);
      fctx.scale(-1, 1);
    }
    fctx.drawImage(source, 0, 0, srcW, srcH, 0, 0, fw, fh);
    fctx.restore();

    // 4:3 center crop matching IMS Ch(): 640x480 landscape or 480x640 portrait.
    const portrait = fh > fw;
    const cropW = portrait ? Math.min(targetMaxW, targetMaxH) : Math.max(targetMaxW, targetMaxH);
    const cropH = portrait ? Math.max(targetMaxW, targetMaxH) : Math.min(targetMaxW, targetMaxH);
    const outW = portrait ? Math.min(480, cropW) : Math.min(640, cropW);
    const outH = portrait ? Math.min(640, cropH) : Math.min(480, cropH);
    const aspect = outW / outH;
    const sw = Math.min(fw, fh * aspect);
    const sh = sw / aspect;
    const cropCanvas = document.createElement("canvas");
    cropCanvas.width = outW;
    cropCanvas.height = outH;
    const cctx = cropCanvas.getContext("2d");
    if (!cctx) throw new Error("Canvas 2D unavailable");
    cctx.imageSmoothingQuality = "high";
    cctx.drawImage(fullCanvas, (fw - sw) / 2, (fh - sh) / 2, sw, sh, 0, 0, outW, outH);

    const qualities = [Number(req.quality) || 0.88, 0.78, 0.65, 0.5];
    let dataUrl = "";
    let fullDataUrl = "";
    for (const q of qualities) {
      const clampedQ = Math.min(0.95, Math.max(0.4, q));
      dataUrl = cropCanvas.toDataURL("image/jpeg", clampedQ);
      fullDataUrl = includeFull ? fullCanvas.toDataURL("image/jpeg", clampedQ) : dataUrl;
      if (dataUrl.length + fullDataUrl.length <= MAX_CAMERA_COMBINED_DATA_URL_LEN) break;
    }

    const assetToken = `cam_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    state.mediaAssets.set(assetToken, dataUrl);
    while (state.mediaAssets.size > 16) {
      const oldestKey = state.mediaAssets.keys().next().value;
      if (oldestKey === undefined) break;
      state.mediaAssets.delete(oldestKey);
    }
    const b64Part = dataUrl.includes(",") ? dataUrl.split(",")[1] : "";
    const byteSize = Math.floor((b64Part.length * 3) / 4);
    return {
      assetToken,
      mimeType: "image/jpeg",
      width: outW,
      height: outH,
      byteSize,
      dataUrl,
      fullDataUrl,
    };
  }

  function renderSampleSelfieCanvas() {
    const c = document.createElement("canvas");
    c.width = 1280;
    c.height = 720;
    const ctx = c.getContext("2d");
    const bg = ctx.createLinearGradient(0, 0, 1280, 720);
    bg.addColorStop(0, "#1e293b");
    bg.addColorStop(1, "#0f172a");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 1280, 720);
    ctx.fillStyle = "rgba(59, 130, 246, 0.16)";
    ctx.beginPath();
    ctx.arc(640, 320, 260, 0, Math.PI * 2);
    ctx.fill();
    // Shoulders
    ctx.fillStyle = "#334155";
    ctx.beginPath();
    ctx.ellipse(640, 660, 210, 150, 0, Math.PI, Math.PI * 2);
    ctx.fill();
    // Head
    ctx.fillStyle = "#e2b89b";
    ctx.beginPath();
    ctx.arc(640, 315, 118, 0, Math.PI * 2);
    ctx.fill();
    // Hair
    ctx.fillStyle = "#1e1b18";
    ctx.beginPath();
    ctx.arc(640, 285, 120, Math.PI * 0.95, Math.PI * 2.05);
    ctx.fill();
    // Eyes
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.arc(598, 315, 10, 0, Math.PI * 2);
    ctx.arc(682, 315, 10, 0, Math.PI * 2);
    ctx.fill();
    // Smile
    ctx.strokeStyle = "#7c3f2c";
    ctx.lineWidth = 6;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(640, 345, 36, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
    // Label
    ctx.fillStyle = "rgba(241, 245, 249, 0.85)";
    ctx.font = "bold 28px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(`SAMPLE SELFIE · ${elUserName.value.trim() || "Alice"}`, 640, 680);
    return c;
  }

  function openCameraCaptureModal(req, reqId) {
    stopActiveCamera("Camera capture replaced");
    return new Promise((resolve, reject) => {
      const sess = { req, reqId: reqId ?? null, stream: null, resolve, reject };
      state.activeCameraSession = sess;
      elCamBtnCapture.disabled = true;
      elCamFileInput.value = "";
      elCamStatus.textContent = "Requesting camera access...";
      elCamModal.hidden = false;

      const finish = (result) => {
        if (state.activeCameraSession !== sess) return;
        sess.reject = null;
        stopActiveCamera(null);
        resolve(result);
      };
      sess.finish = finish;

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
        elCamStatus.textContent = "Camera API unavailable in this browser. Use Sample Selfie or Upload Photo.";
        return;
      }

      navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: req.facing || "user",
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      }).then((stream) => {
        if (state.activeCameraSession !== sess) {
          try { for (const tr of stream.getTracks()) tr.stop(); } catch {}
          return;
        }
        sess.stream = stream;
        elCamVideo.srcObject = stream;
        elCamVideo.play().catch(() => {});
        elCamBtnCapture.disabled = false;
        elCamStatus.textContent = "Position your face in frame and click Capture Photo.";
      }).catch((err) => {
        if (state.activeCameraSession !== sess) return;
        elCamStatus.textContent = `Camera unavailable (${err && err.message ? err.message : err}). Use Sample Selfie or Upload Photo.`;
      });
    });
  }

  elCamBtnCancel.addEventListener("click", () => {
    stopActiveCamera("Camera capture cancelled");
  });
  elCamBtnCapture.addEventListener("click", () => {
    const sess = state.activeCameraSession;
    if (!sess || !sess.stream || !elCamVideo.videoWidth) return;
    try {
      const res = encodeDataUrlPair(elCamVideo, elCamVideo.videoWidth, elCamVideo.videoHeight, sess.req);
      sess.finish(res);
    } catch (err) {
      elCamStatus.textContent = `Capture failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  });
  elCamBtnSample.addEventListener("click", () => {
    const sess = state.activeCameraSession;
    if (!sess) return;
    try {
      const sample = renderSampleSelfieCanvas();
      const res = encodeDataUrlPair(sample, sample.width, sample.height, { ...sess.req, mirror: false });
      sess.finish(res);
    } catch (err) {
      elCamStatus.textContent = `Sample selfie failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  });
  elCamFileInput.addEventListener("change", () => {
    const sess = state.activeCameraSession;
    const file = elCamFileInput.files && elCamFileInput.files[0];
    if (!sess || !file) return;
    const objUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const res = encodeDataUrlPair(img, img.naturalWidth, img.naturalHeight, { ...sess.req, mirror: false });
        sess.finish(res);
      } catch (err) {
        elCamStatus.textContent = `Upload failed: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        URL.revokeObjectURL(objUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      elCamStatus.textContent = "Failed to decode selected image file.";
    };
    img.src = objUrl;
  });

  // ---------------------------------------------------------------------------
  // Host Permissions & Wallet Transfer Approval Modals
  // ---------------------------------------------------------------------------
  function permStorageKey() {
    const id = (state.manifest && state.manifest.id) || "default";
    return `mezon_emu_perms:${id}`;
  }

  function loadPersistedPermissions() {
    state.permissionGrants.clear();
    try {
      const raw = localStorage.getItem(permStorageKey());
      if (!raw) return;
      const obj = JSON.parse(raw);
      if (obj && typeof obj === "object") {
        for (const s of VALID_PERM_SCOPES) {
          const entry = obj[s];
          if (entry && entry.status === "granted" && entry.mode === "always" && isPermDeclared(s)) {
            state.permissionGrants.set(s, { status: "granted", mode: "always" });
          }
        }
      }
    } catch {}
  }

  function savePersistedPermissions() {
    try {
      const out = {};
      for (const [s, g] of state.permissionGrants.entries()) {
        if (g.status === "granted" && g.mode === "always") out[s] = g;
      }
      localStorage.setItem(permStorageKey(), JSON.stringify(out));
    } catch {}
  }

  function isPermDeclared(scope) {
    const caps = (state.manifest && state.manifest.capabilities) || {};
    if (scope === "camera") return Boolean(caps.camera || caps.sfu_voice_room);
    if (scope === "audio") return Boolean(caps.audio || caps.sfu_audio_meter || caps.sfu_voice_room);
    if (scope === "wallet.send_token") return Boolean(caps.wallet_send_token);
    return false;
  }

  function getPermissionStatus(scope) {
    if (!isPermDeclared(scope)) return "undeclared";
    const g = state.permissionGrants.get(scope);
    return g ? g.status : "prompt";
  }

  function setPermissionGrant(scope, granted, mode) {
    if (!isPermDeclared(scope)) return;
    if (granted) {
      state.permissionGrants.set(scope, { status: "granted", mode: mode === "always" ? "always" : "once" });
    } else {
      state.permissionGrants.set(scope, { status: "denied", mode: "denied" });
    }
    savePersistedPermissions();
    renderPermissionsInspector();
  }

  function revokePermissionGrant(scope) {
    state.permissionGrants.delete(scope);
    savePersistedPermissions();
    renderPermissionsInspector();
  }

  function consumeOncePermission(scope) {
    const g = state.permissionGrants.get(scope);
    if (g && g.status === "granted" && g.mode === "once") {
      state.permissionGrants.delete(scope);
      savePersistedPermissions();
      renderPermissionsInspector();
    }
  }

  async function ensureMediaPermission(scope, reason, reqId) {
    const st = getPermissionStatus(scope);
    if (st === "undeclared") {
      throw Object.assign(new Error(`${scope} capability is not declared in manifest`), {
        statusCode: CapStatus.PERMISSION_DENIED,
      });
    }
    if (st === "denied") {
      throw Object.assign(new Error(`${scope} permission denied by user`), {
        statusCode: CapStatus.PERMISSION_DENIED,
      });
    }
    if (st === "prompt") {
      const decision = await promptPermissionModal(scope, reason, reqId);
      if (decision.cancelled) {
        throw Object.assign(new Error(`${scope} permission request cancelled`), { cancelled: true });
      }
      if (!decision.granted) {
        setPermissionGrant(scope, false, "denied");
        throw Object.assign(new Error(`${scope} permission denied by user`), {
          statusCode: CapStatus.PERMISSION_DENIED,
        });
      }
      setPermissionGrant(scope, true, decision.mode);
    }
    consumeOncePermission(scope);
  }

  async function sha256Hex(text) {
    const bytes = new TextEncoder().encode(text);
    if (globalThis.crypto?.subtle) {
      const buf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
    }
    const words = new Uint32Array(8);
    for (let i = 0; i < 8; i++) words[i] = (0x811c9dc5 ^ (i * 0x9e3779b1)) >>> 0;
    for (let i = 0; i < bytes.byteLength; i++) {
      const lane = i & 7;
      words[lane] = Math.imul(words[lane] ^ bytes[i], 0x01000193) >>> 0;
    }
    return Array.from(words, (w) => w.toString(16).padStart(8, "0")).join("");
  }

  function renderPermissionsInspector() {
    elPermsList.textContent = "";
    for (const scope of VALID_PERM_SCOPES) {
      const st = getPermissionStatus(scope);
      const g = state.permissionGrants.get(scope);
      const row = document.createElement("div");
      row.className = "perm-kv";
      const left = document.createElement("div");
      const title = document.createElement("div");
      title.className = "perm-scope";
      title.textContent = PERM_SCOPE_LABEL[scope] || scope;
      const sub = document.createElement("div");
      sub.style.fontSize = "10px";
      sub.style.color = "var(--chrome-muted)";
      sub.textContent = g && st === "granted" ? `${scope} (${g.mode})` : scope;
      left.appendChild(title);
      left.appendChild(sub);

      const right = document.createElement("div");
      right.style.display = "flex";
      right.style.alignItems = "center";
      right.style.gap = "6px";
      const pill = document.createElement("span");
      pill.className = "perm-state";
      pill.dataset.status = st;
      pill.textContent = st;
      right.appendChild(pill);
      if (st === "granted" || st === "denied") {
        const rev = document.createElement("button");
        rev.type = "button";
        rev.className = "btn btn-mini";
        rev.textContent = "Revoke";
        rev.addEventListener("click", () => revokePermissionGrant(scope));
        right.appendChild(rev);
      }
      row.appendChild(left);
      row.appendChild(right);
      elPermsList.appendChild(row);
    }

    elWalletBalance.textContent = `${state.walletBalance.toLocaleString("en-US")} MEZON`;
    elWalletTxList.textContent = "";
    if (state.walletTxs.length === 0) {
      elWalletTxList.className = "empty-hint";
      elWalletTxList.textContent = "No token transfers yet.";
    } else {
      elWalletTxList.className = "";
      for (const tx of state.walletTxs) {
        const item = document.createElement("div");
        item.className = "perm-kv";
        item.style.flexDirection = "column";
        item.style.alignItems = "flex-start";
        const top = document.createElement("div");
        top.style.fontWeight = "600";
        top.textContent = `${tx.amount} ${tx.token} → ${tx.recipientId}`;
        const meta = document.createElement("div");
        meta.style.fontSize = "10px";
        meta.style.color = "var(--chrome-muted)";
        meta.textContent = `${tx.transactionId} · ${tx.purpose}${tx.memo ? ` · ${tx.memo}` : ""}`;
        item.appendChild(top);
        item.appendChild(meta);
        elWalletTxList.appendChild(item);
      }
    }
  }

  function showNextPermPrompt() {
    if (state.activePermPrompt || state.permPromptQueue.length === 0) return;
    const next = state.permPromptQueue.shift();
    state.activePermPrompt = next;
    const appId = (state.manifest && state.manifest.id) || "app";
    elPermAppId.textContent = appId;
    elPermDesc.textContent = `Allow "${appId}" to access ${PERM_SCOPE_LABEL[next.scope] || next.scope}?`;
    elPermReason.textContent = next.reason ? `Reason: ${next.reason}` : "";
    elPermModal.hidden = false;
  }

  function closePermPrompt(decision) {
    const p = state.activePermPrompt;
    state.activePermPrompt = null;
    elPermModal.hidden = true;
    if (p) p.resolve(decision);
    showNextPermPrompt();
  }

  function promptPermissionModal(scope, reason, reqId) {
    return new Promise((resolve) => {
      state.permPromptQueue.push({ scope, reason, reqId: reqId ?? null, resolve });
      showNextPermPrompt();
    });
  }

  function showNextWalletPrompt() {
    if (state.activeWalletPrompt || state.walletPromptQueue.length === 0) return;
    const next = state.walletPromptQueue.shift();
    state.activeWalletPrompt = next;
    const req = next.req;
    const appId = (state.manifest && state.manifest.id) || "app";
    elWalletAppId.textContent = appId;
    elWalletDetails.textContent = "";
    const rows = [
      ["Recipient", req.recipientId],
      ["Amount", `${req.amount} ${req.token}`],
      ["Purpose", req.purpose],
      ...(req.memo ? [["Memo", req.memo]] : []),
      ["Idempotency", req.idempotencyKey],
    ];
    for (const [k, v] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      elWalletDetails.appendChild(dt);
      elWalletDetails.appendChild(dd);
    }
    elWalletModalStatus.textContent = req.token === "MEZON"
      ? `Available balance: ${state.walletBalance.toLocaleString("en-US")} MEZON`
      : `Mock emulator balance tracking applies to MEZON (sending ${req.token})`;
    elWalletModal.hidden = false;
  }

  function closeWalletPrompt(approved) {
    const p = state.activeWalletPrompt;
    state.activeWalletPrompt = null;
    elWalletModal.hidden = true;
    if (p) p.resolve(approved);
    showNextWalletPrompt();
  }

  function promptWalletConfirmModal(req, reqId) {
    return new Promise((resolve) => {
      state.walletPromptQueue.push({ req, reqId: reqId ?? null, resolve });
      showNextWalletPrompt();
    });
  }

  function cancelPendingPromptsForReq(reqId) {
    if (state.activeCameraSession && state.activeCameraSession.reqId === reqId) {
      const sess = state.activeCameraSession;
      state.activeCameraSession = null;
      if (sess.stream) {
        try {
          for (const tr of sess.stream.getTracks()) tr.stop();
        } catch {}
      }
      if (elCamVideo) elCamVideo.srcObject = null;
      if (elCamModal) elCamModal.hidden = true;
      if (sess.reject) {
        sess.reject(Object.assign(new Error("Camera capture cancelled"), { cancelled: true }));
      }
    }
    state.permPromptQueue = state.permPromptQueue.filter((item) => {
      if (item.reqId === reqId) {
        item.resolve({ granted: false, mode: "denied", cancelled: true });
        return false;
      }
      return true;
    });
    if (state.activePermPrompt && state.activePermPrompt.reqId === reqId) {
      closePermPrompt({ granted: false, mode: "denied", cancelled: true });
    }
    state.walletPromptQueue = state.walletPromptQueue.filter((item) => {
      if (item.reqId === reqId) {
        item.resolve({ approved: false, cancelled: true });
        return false;
      }
      return true;
    });
    if (state.activeWalletPrompt && state.activeWalletPrompt.reqId === reqId) {
      closeWalletPrompt({ approved: false, cancelled: true });
    }
  }

  elPermBtnDeny.addEventListener("click", () => closePermPrompt({ granted: false, mode: "denied" }));
  elPermBtnOnce.addEventListener("click", () => closePermPrompt({ granted: true, mode: "once" }));
  elPermBtnAlways.addEventListener("click", () => closePermPrompt({ granted: true, mode: "always" }));
  elWalletBtnCancel.addEventListener("click", () => closeWalletPrompt(false));
  elWalletBtnApprove.addEventListener("click", () => closeWalletPrompt(true));
  elBtnResetPerms.addEventListener("click", () => {
    state.permissionGrants.clear();
    savePersistedPermissions();
    renderPermissionsInspector();
    addLog("info", "HOST", "Cleared all permission grants");
  });
  elBtnResetWallet.addEventListener("click", () => {
    state.walletBalance = 1000000n;
    state.walletTxs = [];
    state.walletReceipts.clear();
    renderPermissionsInspector();
    addLog("info", "HOST", "Reset mock wallet balance to 1,000,000 MEZON");
  });

  // ---------------------------------------------------------------------------
  // Lifecycle & Boot
  // ---------------------------------------------------------------------------
  function buildMountConfig() {
    const manifest = state.manifest;
    const caps = (manifest && manifest.capabilities) || {};
    const supported = [];
    if (caps.chat_card_post) supported.push("chat_card_post");
    if (caps.sfu_audio_meter) supported.push("sfu_audio_meter");
    if (caps.sfu_remote_video) supported.push("sfu_remote_video");
    if (caps.sfu_voice_room) supported.push("sfu_voice_room");
    if (caps.payments) supported.push("payments");
    if (caps.camera || caps.sfu_voice_room) supported.push("camera");
    if (caps.audio || caps.sfu_audio_meter || caps.sfu_voice_room) supported.push("audio");
    if (caps.wallet_send_token) supported.push("wallet_send_token");
    const displayName = elUserName.value.trim() || "Alice";
    const scopedId = `user_${displayName.toLowerCase().replace(/[^a-z0-9]/g, "_") || "alice"}`;
    return {
      instanceId: `emu_${Date.now()}`,
      platform: "web",
      hostVersion: "2.4.0",
      supportedFeatures: supported,
      user: { scopedId, displayName },
      channel: { scopedId: "chan_emu_1", type: "text" },
    };
  }

  function sendWasmInitIfReady() {
    if (!state.sandboxReady || !state.pendingWasmBytes) return;
    const wasmBytes = state.pendingWasmBytes;
    state.pendingWasmBytes = null;
    postToSandboxRaw({
      type: "mezon:wasm-init",
      wasmBytes,
      maxHeapBytes: state.limits.maxHeapBytes,
      config: buildMountConfig(),
    }, [wasmBytes]);
  }

  function resetAndReloadSandbox() {
    state.sandboxReady = false;
    state.pendingWasmBytes = null;
    const sep = SANDBOX_BASE_URL.includes("?") ? "&" : "?";
    elSandbox.src = `${SANDBOX_BASE_URL}/${sep}hostOrigin=${encodeURIComponent(window.location.origin)}&t=${Date.now()}`;
  }

  async function boot() {
    stopActiveCamera("Host remounted");
    while (state.permPromptQueue.length > 0) {
      state.permPromptQueue.shift().resolve({ granted: false, mode: "denied", cancelled: true });
    }
    if (state.activePermPrompt) closePermPrompt({ granted: false, mode: "denied", cancelled: true });
    while (state.walletPromptQueue.length > 0) {
      state.walletPromptQueue.shift().resolve(false);
    }
    if (state.activeWalletPrompt) closeWalletPrompt(false);
    state.inFlightWalletTransfers.clear();
    state.mediaAssets.clear();
    showError("");
    setStatus("loading", "building / loading");
    state.suspended = false;
    elBtnSuspend.textContent = "Suspend";
    state.remoteVideoSubs.clear();
    state.voiceSubs.clear();
    state.audioMeterSubs.clear();
    state.commitHistory = [];
    state.lastOps = 0;
    state.lastCommitBytes = 0;
    state.lastApplyUs = 0;

    try {
      const mResp = await fetch("/manifest.json", { cache: "no-store" });
      if (!mResp.ok) throw new Error(`manifest.json failed (${mResp.status}): ${await mResp.text()}`);
      const manifest = await mResp.json();
      state.manifest = manifest;
      state.limits = limitsForTier(manifest.requested_tier);
      state.tree = new HostTree(state.limits);

      elAppBadge.textContent = `${manifest.id}@${manifest.version}`;
      elModeBadge.textContent = `${manifest.ui_mode} · ${manifest.requested_tier}`;
      elStageLabel.textContent = `Channel Panel · ${manifest.id}`;
      elManifestView.textContent = JSON.stringify(manifest, null, 2);
      document.title = `Mezon Host Emulator — ${manifest.id}`;
      loadPersistedPermissions();
      renderPermissionsInspector();
      renderKvInspector();
      renderTreeInspector();
      await probeHostSessionMode();

      initShadowMount();
      const wResp = await fetch("/app.wasm", { cache: "no-store" });
      if (!wResp.ok) throw new Error(`app.wasm failed (${wResp.status}): ${await wResp.text()}`);
      const wasmBytes = await wResp.arrayBuffer();
      addLog("info", "HOST", `Loaded app.wasm (${formatBytes(wasmBytes.byteLength)})`);
      resetAndReloadSandbox();
      state.pendingWasmBytes = wasmBytes;
      sendWasmInitIfReady();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatus("error", "error");
      showError(msg);
      addLog("error", "HOST", msg);
    }
  }

  // ---------------------------------------------------------------------------
  // Sandbox postMessage Listener
  // ---------------------------------------------------------------------------
  window.addEventListener("message", (ev) => {
    if (ev.source !== elSandbox.contentWindow) return;
    if (ev.origin !== "null" && (!SANDBOX_ORIGIN || ev.origin !== SANDBOX_ORIGIN)) return;
    const data = ev.data;
    if (!data || typeof data.type !== "string") return;

    switch (data.type) {
      case "mezon:sandbox-ready":
        state.sandboxReady = true;
        sendWasmInitIfReady();
        break;
      case "mezon:ready":
        setStatus("mounted", "mounted");
        addLog("info", "SANDBOX", "Guest mounted cleanly");
        emitHostUpdate();
        break;
      case "mezon:error":
        setStatus("error", "error");
        showError(String(data.payload || "Sandbox error"));
        addLog("error", "SANDBOX", String(data.payload || "Sandbox error"));
        break;
      case "mezon:log": {
        const entry = data.payload || {};
        const lv = entry.level === 0 ? "debug" : entry.level === 2 ? "warn" : entry.level === 3 ? "error" : "info";
        addLog(lv, "GUEST", String(entry.message ?? ""));
        break;
      }
      case "mezon:commit": {
        try {
          applyCommit(new Uint8Array(data.payload));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showError(`Commit rejected: ${msg}`);
          addLog("error", "WIRE", `Commit rejected: ${msg}`);
        }
        break;
      }
      case "mezon:cap-call":
        handleCapCall(new Uint8Array(data.payload));
        break;
      case "mezon:surface2d": {
        try {
          applySurfaceFrame(new Uint8Array(data.payload));
        } catch (err) {
          addLog("error", "MZ2D", String(err));
        }
        break;
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Toolbar & Tab Events
  // ---------------------------------------------------------------------------
  elTheme.addEventListener("change", () => {
    const t = elTheme.value;
    elMount.setAttribute("data-theme", t);
    elStageWrap.dataset.mountTheme = t;
    emitHostUpdate();
  });

  elVp.addEventListener("change", () => {
    elStageWrap.dataset.viewport = elVp.value;
    emitHostUpdate();
  });

  elDir.addEventListener("change", () => {
    const d = elDir.value;
    elMount.setAttribute("dir", d);
    const root = state.elements.get(0);
    if (root) root.dir = d;
    emitHostUpdate();
  });

  $("user-alice").addEventListener("click", () => { elUserName.value = "Alice"; });
  $("user-bob").addEventListener("click", () => { elUserName.value = "Bob"; });
  elRemoteCam.addEventListener("change", () => { syncRemoteVideoState(); });

  elBtnRemount.addEventListener("click", () => { boot(); });
  elBtnSuspend.addEventListener("click", () => {
    state.suspended = !state.suspended;
    elBtnSuspend.textContent = state.suspended ? "Resume" : "Suspend";
    setStatus(state.suspended ? "suspended" : "mounted", state.suspended ? "suspended" : "mounted");
    postToSandboxRaw({ type: "mezon:lifecycle", action: state.suspended ? "suspend" : "resume" });
    emitHostUpdate();
    addLog("info", "HOST", state.suspended ? "Guest suspended" : "Guest resumed");
  });
  elBtnClearKv.addEventListener("click", () => { kvClearAll(); });
  if (elBtnKvSet) {
    elBtnKvSet.addEventListener("click", () => {
      const k = elKvEditKey ? elKvEditKey.value.trim() : "";
      const v = elKvEditVal ? elKvEditVal.value : "";
      if (!k) return;
      try {
        kvSet(k, v);
        addLog("info", "KV", `Set ${k} (${formatBytes(utf8Enc.encode(v).byteLength)})`);
        if (elKvEditVal) elKvEditVal.value = "";
      } catch (err) {
        addLog("error", "KV", err instanceof Error ? err.message : String(err));
      }
    });
  }
  if (elBtnApplyAuth) {
    elBtnApplyAuth.addEventListener("click", () => {
      state.customWebAppData = elAuthWebAppData ? elAuthWebAppData.value.trim() : "";
      addLog(
        "info",
        "AUTH",
        state.customWebAppData
          ? "Applied in-memory web_app_data override; remounting"
          : "Using CLI / default host session; remounting"
      );
      boot();
    });
  }
  if (elBtnClearAuth) {
    elBtnClearAuth.addEventListener("click", () => {
      state.customWebAppData = "";
      if (elAuthWebAppData) elAuthWebAppData.value = "";
      probeHostSessionMode();
      addLog("info", "AUTH", "Cleared custom web_app_data override");
    });
  }
  elBtnClearChat.addEventListener("click", () => {
    elChatFeed.textContent = "";
    const empty = document.createElement("div");
    empty.className = "empty-hint";
    empty.textContent = "No cards posted yet. Trigger a gesture-gated chat card action inside the app.";
    elChatFeed.appendChild(empty);
  });
  elBtnClearLogs.addEventListener("click", () => {
    state.logs = [];
    elLogsList.textContent = "";
    elLogsCount.textContent = "0 entries";
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (state.activeWalletPrompt) {
      closeWalletPrompt(false);
      return;
    }
    if (state.activePermPrompt) {
      closePermPrompt({ granted: false, mode: "denied" });
      return;
    }
    if (state.activeCameraSession) {
      stopActiveCamera("Camera capture cancelled");
      return;
    }
    for (const [id, node] of state.tree.nodes) {
      if (node.kind === NodeKind.MODAL) {
        const el = state.elements.get(id);
        if (el && !el.hidden) {
          const hid = node.handlers.get(EventKind.DISMISS);
          if (hid) emitUiEvent(hid, id, EventKind.DISMISS, mintGestureToken(), []);
        }
      }
    }
  });

  for (const btn of document.querySelectorAll(".tab-btn")) {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      for (const b of document.querySelectorAll(".tab-btn")) {
        b.classList.toggle("active", b === btn);
      }
      for (const pane of document.querySelectorAll(".tab-pane")) {
        pane.classList.toggle("active", pane.id === `tab-${target}`);
      }
    });
  }

  window.addEventListener("resize", () => { emitHostUpdate(); });

  boot();
})();
