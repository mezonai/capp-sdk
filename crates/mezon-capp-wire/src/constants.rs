pub const COMMIT_MAGIC: u32 = 0x4D5A_5549; // "MZUI"
pub const CONTROL_MAGIC: u32 = 0x4D5A_4D53; // "MZMS"
pub const SURFACE2D_MAGIC: u32 = 0x4D5A_3244; // "MZ2D"
pub const PROTOCOL_VERSION: u16 = 1;
pub const COMMIT_HEADER_SIZE: usize = 24;
pub const SURFACE2D_HEADER_SIZE: usize = 24;
pub const MAX_SURFACE2D_STACK_DEPTH: usize = 32;
pub const MAX_SURFACE2D_COMMANDS: usize = 4_096;
pub const MAX_SURFACE2D_BYTES: usize = 256 * 1024;
pub const FLAG_HAS_STRING_TABLE: u16 = 0x0001;

pub mod opcode {
    pub const CREATE_NODE: u8 = 0x01;
    pub const PATCH_PROPS: u8 = 0x02;
    pub const SET_TEXT: u8 = 0x03;
    pub const REORDER_CHILDREN: u8 = 0x04;
    pub const MOVE_NODE: u8 = 0x05;
    pub const DESTROY_SUBTREE: u8 = 0x06;
    pub const BIND_HANDLER: u8 = 0x07;
    pub const UNBIND_HANDLER: u8 = 0x08;
}

pub mod control_msg {
    pub const UI_EVENT: u8 = 0x10;
    pub const HOST_UPDATE: u8 = 0x11;
    pub const ACK_COMMIT: u8 = 0x12;
    pub const SURFACE_FRAME_TICK: u8 = 0x13;
    pub const CAP_CALL: u8 = 0x20;
    pub const CAP_RESULT: u8 = 0x21;
    pub const CAP_STREAM_CHUNK: u8 = 0x22;
    pub const CAP_CANCEL: u8 = 0x23;
}

pub mod node_kind {
    pub const ROOT: u16 = 0;
    pub const COLUMN: u16 = 1;
    pub const ROW: u16 = 2;
    pub const STACK: u16 = 3;
    pub const SPACER: u16 = 4;
    pub const DIVIDER: u16 = 5;
    pub const SCROLL_LIST: u16 = 6;
    pub const TEXT: u16 = 7;
    pub const RICH_TEXT: u16 = 8;
    pub const IMAGE: u16 = 9;
    pub const ICON: u16 = 10;
    pub const BUTTON: u16 = 11;
    pub const INPUT: u16 = 12;
    pub const SWITCH: u16 = 13;
    pub const MODAL: u16 = 14;
    pub const POPOVER: u16 = 15;
    pub const SURFACE_2D: u16 = 16;
    pub const VIDEO_TILE: u16 = 17;
}

pub mod surface2d_op {
    pub const CLEAR: u8 = 1;
    pub const SAVE: u8 = 2;
    pub const RESTORE: u8 = 3;
    pub const TRANSFORM: u8 = 4;
    pub const CLIP_RECT: u8 = 5;
    pub const FILL_RECT: u8 = 6;
    pub const STROKE_PATH: u8 = 7;
    pub const DRAW_TEXT: u8 = 8;
    pub const BLIT_ASSET: u8 = 9;
}

pub mod path_verb {
    pub const MOVE_TO: u8 = 0;
    pub const LINE_TO: u8 = 1;
    pub const QUAD_TO: u8 = 2;
    pub const CUBIC_TO: u8 = 3;
    pub const CLOSE: u8 = 4;
}

pub mod type_tag {
    pub const UNSET: u8 = 0x00;
    pub const BOOL: u8 = 0x01;
    pub const I32: u8 = 0x02;
    pub const F32: u8 = 0x03;
    pub const STRING_REF: u8 = 0x04;
    pub const TOKEN_ID: u8 = 0x05;
    pub const SIZE_SPEC: u8 = 0x06;
    pub const TLV_STRUCT: u8 = 0x07;
    pub const INLINE_UTF8: u8 = 0x08;
    pub const U32: u8 = 0x09;
}

pub mod size_mode {
    pub const HUG: u8 = 0;
    pub const FILL: u8 = 1;
    pub const DP: u8 = 2;
}

pub mod video_fit {
    pub const COVER: i32 = 0;
    pub const CONTAIN: i32 = 1;
}

pub mod video_quality {
    pub const AUTO: i32 = 0;
    pub const LOW: i32 = 1;
    pub const MEDIUM: i32 = 2;
    pub const HIGH: i32 = 3;
}

pub mod prop_id {
    pub const WIDTH: u16 = 1;
    pub const HEIGHT: u16 = 2;
    pub const WEIGHT: u16 = 3;
    pub const GAP: u16 = 4;
    pub const PADDING: u16 = 5;
    pub const PADDING_X: u16 = 6;
    pub const PADDING_Y: u16 = 7;
    pub const PADDING_START: u16 = 8;
    pub const PADDING_END: u16 = 9;
    pub const PADDING_TOP: u16 = 10;
    pub const PADDING_BOTTOM: u16 = 11;
    pub const ALIGN: u16 = 12;
    pub const JUSTIFY: u16 = 13;
    pub const OVERFLOW: u16 = 14;
    pub const MIN_WIDTH: u16 = 15;
    pub const MAX_WIDTH: u16 = 16;
    pub const MIN_HEIGHT: u16 = 17;
    pub const MAX_HEIGHT: u16 = 18;
    pub const SURFACE: u16 = 20;
    pub const TONE: u16 = 21;
    pub const BORDER: u16 = 22;
    pub const RADIUS: u16 = 23;
    pub const VARIANT: u16 = 24;
    pub const LABEL: u16 = 30;
    pub const PLACEHOLDER: u16 = 31;
    pub const DISABLED: u16 = 32;
    pub const CHECKED: u16 = 33;
    pub const MAX_LENGTH: u16 = 34;
    pub const SRC: u16 = 35;
    pub const ICON_NAME: u16 = 36;
    pub const OPEN: u16 = 37;
    pub const ITEM_COUNT: u16 = 38;
    pub const ESTIMATED_ITEM_SIZE: u16 = 39;
    pub const OVERSCAN_COUNT: u16 = 40;
    pub const INCLUDE_COMPOSING: u16 = 41;
    pub const TRACK_ID: u16 = 42;
    pub const VIDEO_FIT: u16 = 43;
    pub const MIRROR: u16 = 44;
    pub const VIDEO_QUALITY: u16 = 45;
    pub const ROLE: u16 = 50;
    pub const ACCESSIBILITY_LABEL: u16 = 51;
    pub const ACCESSIBILITY_HINT: u16 = 52;
    pub const LIVE_REGION: u16 = 53;
    pub const FOCUS_ORDER: u16 = 54;
    pub const ENTER_MOTION: u16 = 55;
    pub const TRANSITION_MOTION: u16 = 56;

    pub fn is_known(id: u16) -> bool {
        matches!(
            id,
            WIDTH
                | HEIGHT
                | WEIGHT
                | GAP
                | PADDING
                | PADDING_X
                | PADDING_Y
                | PADDING_START
                | PADDING_END
                | PADDING_TOP
                | PADDING_BOTTOM
                | ALIGN
                | JUSTIFY
                | OVERFLOW
                | MIN_WIDTH
                | MAX_WIDTH
                | MIN_HEIGHT
                | MAX_HEIGHT
                | SURFACE
                | TONE
                | BORDER
                | RADIUS
                | VARIANT
                | LABEL
                | PLACEHOLDER
                | DISABLED
                | CHECKED
                | MAX_LENGTH
                | SRC
                | ICON_NAME
                | OPEN
                | ITEM_COUNT
                | ESTIMATED_ITEM_SIZE
                | OVERSCAN_COUNT
                | INCLUDE_COMPOSING
                | TRACK_ID
                | VIDEO_FIT
                | MIRROR
                | VIDEO_QUALITY
                | ROLE
                | ACCESSIBILITY_LABEL
                | ACCESSIBILITY_HINT
                | LIVE_REGION
                | FOCUS_ORDER
                | ENTER_MOTION
                | TRANSITION_MOTION
        )
    }

    pub fn is_non_negative_float(id: u16) -> bool {
        matches!(
            id,
            WEIGHT
                | GAP
                | PADDING
                | PADDING_X
                | PADDING_Y
                | PADDING_START
                | PADDING_END
                | PADDING_TOP
                | PADDING_BOTTOM
                | MIN_WIDTH
                | MAX_WIDTH
                | MIN_HEIGHT
                | MAX_HEIGHT
                | ESTIMATED_ITEM_SIZE
        )
    }
}

pub mod token_id {
    pub const SURFACE_CANVAS: u16 = 1;
    pub const SURFACE_CARD: u16 = 2;
    pub const SURFACE_ELEVATED: u16 = 3;
    pub const SURFACE_SUBTLE: u16 = 4;
    pub const TEXT_PRIMARY: u16 = 10;
    pub const TEXT_SECONDARY: u16 = 11;
    pub const TEXT_MUTED: u16 = 12;
    pub const TEXT_ON_ACCENT: u16 = 13;
    pub const TEXT_DANGER: u16 = 14;
    pub const BORDER_SUBTLE: u16 = 20;
    pub const BORDER_STRONG: u16 = 21;
    pub const BORDER_FOCUS: u16 = 22;
    pub const ACCENT_PRIMARY: u16 = 30;
    pub const ACCENT_SECONDARY: u16 = 31;
    pub const ACCENT_SOFT: u16 = 32;
    pub const STATUS_SUCCESS: u16 = 40;
    pub const STATUS_WARNING: u16 = 41;
    pub const STATUS_DANGER: u16 = 42;
    pub const STATUS_INFO: u16 = 43;
    pub const SPACE_XS: u16 = 50;
    pub const SPACE_SM: u16 = 51;
    pub const SPACE_MD: u16 = 52;
    pub const SPACE_LG: u16 = 53;
    pub const SPACE_XL: u16 = 54;
    pub const RADIUS_XS: u16 = 60;
    pub const RADIUS_SM: u16 = 61;
    pub const RADIUS_MD: u16 = 62;
    pub const RADIUS_LG: u16 = 63;
    pub const RADIUS_XL: u16 = 64;
    pub const TYPE_TITLE: u16 = 70;
    pub const TYPE_SUBTITLE: u16 = 71;
    pub const TYPE_BODY: u16 = 72;
    pub const TYPE_CAPTION: u16 = 73;
    pub const TYPE_MONO: u16 = 74;

    pub fn space_dp(id: u16) -> Option<f32> {
        match id {
            SPACE_XS => Some(4.0),
            SPACE_SM => Some(8.0),
            SPACE_MD => Some(12.0),
            SPACE_LG => Some(16.0),
            SPACE_XL => Some(24.0),
            _ => None,
        }
    }
}

pub mod event_kind {
    pub const PRESS: u16 = 1;
    pub const CHANGE: u16 = 2;
    pub const SUBMIT: u16 = 3;
    pub const VISIBLE_RANGE_CHANGE: u16 = 4;
    pub const FOCUS: u16 = 5;
    pub const BLUR: u16 = 6;
    pub const KEY: u16 = 7;
    pub const DISMISS: u16 = 8;
}

pub mod event_field_id {
    pub const VALUE: u16 = 1;
    pub const REVISION: u16 = 2;
    pub const CHECKED: u16 = 3;
    pub const START_INDEX: u16 = 4;
    pub const END_INDEX: u16 = 5;
    pub const ANCHOR_KEY: u16 = 6;
    pub const KEY: u16 = 7;
}

pub mod cap_id {
    pub const KV: u16 = 1;
    pub const AUTH: u16 = 2;
    pub const NET: u16 = 3;
    pub const CHAT: u16 = 4;
    pub const MEDIA: u16 = 5;
    pub const PAYMENTS: u16 = 6;
    pub const LOG: u16 = 7;
    pub const COMPUTE: u16 = 8;
}

pub mod cap_status {
    pub const OK: u16 = 0;
    pub const PERMISSION_DENIED: u16 = 1;
    pub const GESTURE_REQUIRED: u16 = 2;
    pub const QUOTA_EXCEEDED: u16 = 3;
    pub const RATE_LIMITED: u16 = 4;
    pub const SSRF_BLOCKED: u16 = 5;
    pub const INVALID_ARGS: u16 = 6;
    pub const HOST_ERROR: u16 = 7;
}

#[derive(Debug, Clone, Copy)]
pub struct WireLimits {
    pub max_nodes: usize,
    pub max_tree_depth: usize,
    pub max_patch_bytes_per_commit: usize,
    pub max_string_bytes: usize,
    pub max_string_table_bytes: usize,
    pub max_handlers: usize,
    pub max_video_tiles: usize,
}

pub const STANDARD_LIMITS: WireLimits = WireLimits {
    max_nodes: 3_000,
    max_tree_depth: 64,
    max_patch_bytes_per_commit: 256 * 1024,
    max_string_bytes: 64 * 1024,
    max_string_table_bytes: 128 * 1024,
    max_handlers: 4_096,
    max_video_tiles: 4,
};

pub const ELEVATED_LIMITS: WireLimits = WireLimits {
    max_nodes: 8_000,
    max_tree_depth: 96,
    max_patch_bytes_per_commit: 512 * 1024,
    max_string_bytes: 64 * 1024,
    max_string_table_bytes: 256 * 1024,
    max_handlers: 8_192,
    max_video_tiles: 9,
};
