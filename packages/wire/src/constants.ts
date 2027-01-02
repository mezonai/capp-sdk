export const COMMIT_MAGIC = 0x4d5a5549; // "MZUI"
export const CONTROL_MAGIC = 0x4d5a4d53; // "MZMS"
export const SURFACE2D_MAGIC = 0x4d5a3244; // "MZ2D"
export const PROTOCOL_VERSION = 1;
export const COMMIT_HEADER_SIZE = 24;
export const SURFACE2D_HEADER_SIZE = 24;
export const MAX_SURFACE2D_STACK_DEPTH = 32;
export const MAX_SURFACE2D_COMMANDS = 4_096;
export const MAX_SURFACE2D_BYTES = 256 * 1024;

export const FLAG_HAS_STRING_TABLE = 0x0001;

export const Opcode = {
  CREATE_NODE: 0x01,
  PATCH_PROPS: 0x02,
  SET_TEXT: 0x03,
  REORDER_CHILDREN: 0x04,
  MOVE_NODE: 0x05,
  DESTROY_SUBTREE: 0x06,
  BIND_HANDLER: 0x07,
  UNBIND_HANDLER: 0x08,
} as const;
export type Opcode = (typeof Opcode)[keyof typeof Opcode];

export const ControlMsgType = {
  UI_EVENT: 0x10,
  HOST_UPDATE: 0x11,
  ACK_COMMIT: 0x12,
  SURFACE_FRAME_TICK: 0x13,
  CAP_CALL: 0x20,
  CAP_RESULT: 0x21,
  CAP_STREAM_CHUNK: 0x22,
  CAP_CANCEL: 0x23,
} as const;
export type ControlMsgType = (typeof ControlMsgType)[keyof typeof ControlMsgType];

export const NodeKind = {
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
} as const;
export type NodeKind = (typeof NodeKind)[keyof typeof NodeKind];

export const Surface2dOp = {
  CLEAR: 1,
  SAVE: 2,
  RESTORE: 3,
  TRANSFORM: 4,
  CLIP_RECT: 5,
  FILL_RECT: 6,
  STROKE_PATH: 7,
  DRAW_TEXT: 8,
  BLIT_ASSET: 9,
} as const;
export type Surface2dOp = (typeof Surface2dOp)[keyof typeof Surface2dOp];

export const PathVerb = {
  MOVE_TO: 0,
  LINE_TO: 1,
  QUAD_TO: 2,
  CUBIC_TO: 3,
  CLOSE: 4,
} as const;
export type PathVerb = (typeof PathVerb)[keyof typeof PathVerb];

export const TypeTag = {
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
} as const;
export type TypeTag = (typeof TypeTag)[keyof typeof TypeTag];

export const SizeMode = {
  HUG: 0,
  FILL: 1,
  DP: 2,
} as const;
export type SizeMode = (typeof SizeMode)[keyof typeof SizeMode];

export const VideoFit = {
  COVER: 0,
  CONTAIN: 1,
} as const;
export type VideoFit = (typeof VideoFit)[keyof typeof VideoFit];

export const VideoQuality = {
  AUTO: 0,
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
} as const;
export type VideoQuality = (typeof VideoQuality)[keyof typeof VideoQuality];

export const PropId = {
  WIDTH: 1,
  HEIGHT: 2,
  WEIGHT: 3,
  GAP: 4,
  PADDING: 5,
  PADDING_X: 6,
  PADDING_Y: 7,
  PADDING_START: 8,
  PADDING_END: 9,
  PADDING_TOP: 10,
  PADDING_BOTTOM: 11,
  ALIGN: 12,
  JUSTIFY: 13,
  OVERFLOW: 14,
  MIN_WIDTH: 15,
  MAX_WIDTH: 16,
  MIN_HEIGHT: 17,
  MAX_HEIGHT: 18,
  SURFACE: 20,
  TONE: 21,
  BORDER: 22,
  RADIUS: 23,
  VARIANT: 24,
  LABEL: 30,
  PLACEHOLDER: 31,
  DISABLED: 32,
  CHECKED: 33,
  MAX_LENGTH: 34,
  SRC: 35,
  ICON_NAME: 36,
  OPEN: 37,
  ITEM_COUNT: 38,
  ESTIMATED_ITEM_SIZE: 39,
  OVERSCAN_COUNT: 40,
  INCLUDE_COMPOSING: 41,
  TRACK_ID: 42,
  VIDEO_FIT: 43,
  MIRROR: 44,
  VIDEO_QUALITY: 45,
  ROLE: 50,
  ACCESSIBILITY_LABEL: 51,
  ACCESSIBILITY_HINT: 52,
  LIVE_REGION: 53,
  FOCUS_ORDER: 54,
  ENTER_MOTION: 55,
  TRANSITION_MOTION: 56,
} as const;
export type PropId = (typeof PropId)[keyof typeof PropId];

export const TokenId = {
  SURFACE_CANVAS: 1,
  SURFACE_CARD: 2,
  SURFACE_ELEVATED: 3,
  SURFACE_SUBTLE: 4,
  TEXT_PRIMARY: 10,
  TEXT_SECONDARY: 11,
  TEXT_MUTED: 12,
  TEXT_ON_ACCENT: 13,
  TEXT_DANGER: 14,
  BORDER_SUBTLE: 20,
  BORDER_STRONG: 21,
  BORDER_FOCUS: 22,
  ACCENT_PRIMARY: 30,
  ACCENT_SECONDARY: 31,
  ACCENT_SOFT: 32,
  STATUS_SUCCESS: 40,
  STATUS_WARNING: 41,
  STATUS_DANGER: 42,
  STATUS_INFO: 43,
  SPACE_XS: 50,
  SPACE_SM: 51,
  SPACE_MD: 52,
  SPACE_LG: 53,
  SPACE_XL: 54,
  RADIUS_XS: 60,
  RADIUS_SM: 61,
  RADIUS_MD: 62,
  RADIUS_LG: 63,
  RADIUS_XL: 64,
  TYPE_TITLE: 70,
  TYPE_SUBTITLE: 71,
  TYPE_BODY: 72,
  TYPE_CAPTION: 73,
  TYPE_MONO: 74,
} as const;
export type TokenId = (typeof TokenId)[keyof typeof TokenId];

export const TOKEN_NAME_TO_ID: Record<string, number> = {
  "surface.canvas": TokenId.SURFACE_CANVAS,
  "surface.card": TokenId.SURFACE_CARD,
  "surface.elevated": TokenId.SURFACE_ELEVATED,
  "surface.subtle": TokenId.SURFACE_SUBTLE,
  "canvas": TokenId.SURFACE_CANVAS,
  "card": TokenId.SURFACE_CARD,
  "elevated": TokenId.SURFACE_ELEVATED,
  "subtle": TokenId.SURFACE_SUBTLE,
  "text.primary": TokenId.TEXT_PRIMARY,
  "text.secondary": TokenId.TEXT_SECONDARY,
  "text.muted": TokenId.TEXT_MUTED,
  "text.onAccent": TokenId.TEXT_ON_ACCENT,
  "text.danger": TokenId.TEXT_DANGER,
  "primary": TokenId.TEXT_PRIMARY,
  "secondary": TokenId.TEXT_SECONDARY,
  "muted": TokenId.TEXT_MUTED,
  "onAccent": TokenId.TEXT_ON_ACCENT,
  "danger": TokenId.TEXT_DANGER,
  "border.subtle": TokenId.BORDER_SUBTLE,
  "border.strong": TokenId.BORDER_STRONG,
  "border.focus": TokenId.BORDER_FOCUS,
  "accent.primary": TokenId.ACCENT_PRIMARY,
  "accent.secondary": TokenId.ACCENT_SECONDARY,
  "accent.soft": TokenId.ACCENT_SOFT,
  "status.success": TokenId.STATUS_SUCCESS,
  "status.warning": TokenId.STATUS_WARNING,
  "status.danger": TokenId.STATUS_DANGER,
  "status.info": TokenId.STATUS_INFO,
  "space.xs": TokenId.SPACE_XS,
  "space.sm": TokenId.SPACE_SM,
  "space.md": TokenId.SPACE_MD,
  "space.lg": TokenId.SPACE_LG,
  "space.xl": TokenId.SPACE_XL,
  "xs": TokenId.SPACE_XS,
  "sm": TokenId.SPACE_SM,
  "md": TokenId.SPACE_MD,
  "lg": TokenId.SPACE_LG,
  "xl": TokenId.SPACE_XL,
  "radius.xs": TokenId.RADIUS_XS,
  "radius.sm": TokenId.RADIUS_SM,
  "radius.md": TokenId.RADIUS_MD,
  "radius.lg": TokenId.RADIUS_LG,
  "radius.xl": TokenId.RADIUS_XL,
  "type.title": TokenId.TYPE_TITLE,
  "type.subtitle": TokenId.TYPE_SUBTITLE,
  "type.body": TokenId.TYPE_BODY,
  "type.caption": TokenId.TYPE_CAPTION,
  "type.mono": TokenId.TYPE_MONO,
  "title": TokenId.TYPE_TITLE,
  "subtitle": TokenId.TYPE_SUBTITLE,
  "body": TokenId.TYPE_BODY,
  "caption": TokenId.TYPE_CAPTION,
  "mono": TokenId.TYPE_MONO,
};

export function tokenSpaceDp(id: number): number | undefined {
  switch (id) {
    case TokenId.SPACE_XS: return 4;
    case TokenId.SPACE_SM: return 8;
    case TokenId.SPACE_MD: return 12;
    case TokenId.SPACE_LG: return 16;
    case TokenId.SPACE_XL: return 24;
    default: return undefined;
  }
}

export function tokenRadiusDp(id: number): number | undefined {
  switch (id) {
    case TokenId.RADIUS_XS: return 2;
    case TokenId.RADIUS_SM: return 4;
    case TokenId.RADIUS_MD: return 8;
    case TokenId.RADIUS_LG: return 12;
    case TokenId.RADIUS_XL: return 16;
    case TokenId.SPACE_XS: return 2;
    case TokenId.SPACE_SM: return 4;
    case TokenId.SPACE_MD: return 8;
    case TokenId.SPACE_LG: return 12;
    case TokenId.SPACE_XL: return 16;
    default: return undefined;
  }
}

export const EventKind = {
  PRESS: 1,
  CHANGE: 2,
  SUBMIT: 3,
  VISIBLE_RANGE_CHANGE: 4,
  FOCUS: 5,
  BLUR: 6,
  KEY: 7,
  DISMISS: 8,
} as const;
export type EventKind = (typeof EventKind)[keyof typeof EventKind];

export const EventFieldId = {
  VALUE: 1,
  REVISION: 2,
  CHECKED: 3,
  START_INDEX: 4,
  END_INDEX: 5,
  ANCHOR_KEY: 6,
  KEY: 7,
} as const;

export const CapId = {
  KV: 1,
  AUTH: 2,
  NET: 3,
  CHAT: 4,
  MEDIA: 5,
  PAYMENTS: 6,
  LOG: 7,
  COMPUTE: 8,
  PERMISSIONS: 9,
  WALLET: 10,
} as const;
export type CapId = (typeof CapId)[keyof typeof CapId];

export const CapStatus = {
  OK: 0,
  PERMISSION_DENIED: 1,
  GESTURE_REQUIRED: 2,
  QUOTA_EXCEEDED: 3,
  RATE_LIMITED: 4,
  SSRF_BLOCKED: 5,
  INVALID_ARGS: 6,
  HOST_ERROR: 7,
} as const;
export type CapStatus = (typeof CapStatus)[keyof typeof CapStatus];

export interface WireLimits {
  maxNodes: number;
  maxTreeDepth: number;
  maxPatchBytesPerCommit: number;
  maxStringBytes: number;
  maxStringTableBytes: number;
  maxHandlers: number;
  maxVideoTiles: number;
}

export const STANDARD_LIMITS: WireLimits = {
  maxNodes: 3_000,
  maxTreeDepth: 64,
  maxPatchBytesPerCommit: 256 * 1024,
  maxStringBytes: 64 * 1024,
  maxStringTableBytes: 128 * 1024,
  maxHandlers: 4_096,
  maxVideoTiles: 4,
};

export const ELEVATED_LIMITS: WireLimits = {
  maxNodes: 8_000,
  maxTreeDepth: 96,
  maxPatchBytesPerCommit: 512 * 1024,
  maxStringBytes: 64 * 1024,
  maxStringTableBytes: 256 * 1024,
  maxHandlers: 8_192,
  maxVideoTiles: 9,
};

export const ViewportClass = {
  COMPACT: 0,
  REGULAR: 1,
} as const;

export const ThemeTokenSet = {
  LIGHT: 0,
  DARK: 1,
  HIGH_CONTRAST: 2,
} as const;

export const Direction = {
  LTR: 0,
  RTL: 1,
} as const;

export const VisibilityState = {
  VISIBLE: 0,
  HIDDEN: 1,
  SUSPENDED: 2,
} as const;
