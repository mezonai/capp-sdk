#pragma once

#include "json.hpp"

#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace mezon::capp {

inline constexpr uint32_t COMMIT_MAGIC = 0x4D5A5549u;    // "MZUI"
inline constexpr uint32_t CONTROL_MAGIC = 0x4D5A4D53u;   // "MZMS"
inline constexpr uint32_t SURFACE2D_MAGIC = 0x4D5A3244u; // "MZ2D"
inline constexpr uint16_t PROTOCOL_VERSION = 1;
inline constexpr size_t COMMIT_HEADER_SIZE = 24;
inline constexpr size_t SURFACE2D_HEADER_SIZE = 24;
inline constexpr size_t MAX_SURFACE2D_STACK_DEPTH = 32;
inline constexpr size_t MAX_SURFACE2D_COMMANDS = 4096;
inline constexpr size_t MAX_SURFACE2D_BYTES = 256 * 1024;
inline constexpr uint16_t FLAG_HAS_STRING_TABLE = 0x0001;

namespace opcode {
inline constexpr uint8_t CREATE_NODE = 0x01;
inline constexpr uint8_t PATCH_PROPS = 0x02;
inline constexpr uint8_t SET_TEXT = 0x03;
inline constexpr uint8_t REORDER_CHILDREN = 0x04;
inline constexpr uint8_t MOVE_NODE = 0x05;
inline constexpr uint8_t DESTROY_SUBTREE = 0x06;
inline constexpr uint8_t BIND_HANDLER = 0x07;
inline constexpr uint8_t UNBIND_HANDLER = 0x08;
}  // namespace opcode

namespace control_msg {
inline constexpr uint8_t UI_EVENT = 0x10;
inline constexpr uint8_t HOST_UPDATE = 0x11;
inline constexpr uint8_t ACK_COMMIT = 0x12;
inline constexpr uint8_t SURFACE_FRAME_TICK = 0x13;
inline constexpr uint8_t CAP_CALL = 0x20;
inline constexpr uint8_t CAP_RESULT = 0x21;
inline constexpr uint8_t CAP_STREAM_CHUNK = 0x22;
inline constexpr uint8_t CAP_CANCEL = 0x23;
}  // namespace control_msg

namespace node_kind {
inline constexpr uint16_t ROOT = 0;
inline constexpr uint16_t COLUMN = 1;
inline constexpr uint16_t ROW = 2;
inline constexpr uint16_t STACK = 3;
inline constexpr uint16_t SPACER = 4;
inline constexpr uint16_t DIVIDER = 5;
inline constexpr uint16_t SCROLL_LIST = 6;
inline constexpr uint16_t TEXT = 7;
inline constexpr uint16_t RICH_TEXT = 8;
inline constexpr uint16_t IMAGE = 9;
inline constexpr uint16_t ICON = 10;
inline constexpr uint16_t BUTTON = 11;
inline constexpr uint16_t INPUT = 12;
inline constexpr uint16_t SWITCH = 13;
inline constexpr uint16_t MODAL = 14;
inline constexpr uint16_t POPOVER = 15;
inline constexpr uint16_t SURFACE_2D = 16;
inline constexpr uint16_t VIDEO_TILE = 17;
}  // namespace node_kind

namespace surface2d_op {
inline constexpr uint8_t CLEAR = 1;
inline constexpr uint8_t SAVE = 2;
inline constexpr uint8_t RESTORE = 3;
inline constexpr uint8_t TRANSFORM = 4;
inline constexpr uint8_t CLIP_RECT = 5;
inline constexpr uint8_t FILL_RECT = 6;
inline constexpr uint8_t STROKE_PATH = 7;
inline constexpr uint8_t DRAW_TEXT = 8;
inline constexpr uint8_t BLIT_ASSET = 9;
}  // namespace surface2d_op

namespace path_verb {
inline constexpr uint8_t MOVE_TO = 0;
inline constexpr uint8_t LINE_TO = 1;
inline constexpr uint8_t QUAD_TO = 2;
inline constexpr uint8_t CUBIC_TO = 3;
inline constexpr uint8_t CLOSE = 4;
}  // namespace path_verb

namespace type_tag {
inline constexpr uint8_t UNSET = 0x00;
inline constexpr uint8_t BOOL = 0x01;
inline constexpr uint8_t I32 = 0x02;
inline constexpr uint8_t F32 = 0x03;
inline constexpr uint8_t STRING_REF = 0x04;
inline constexpr uint8_t TOKEN_ID = 0x05;
inline constexpr uint8_t SIZE_SPEC = 0x06;
inline constexpr uint8_t TLV_STRUCT = 0x07;
inline constexpr uint8_t INLINE_UTF8 = 0x08;
inline constexpr uint8_t U32 = 0x09;
}  // namespace type_tag

namespace size_mode {
inline constexpr uint8_t HUG = 0;
inline constexpr uint8_t FILL = 1;
inline constexpr uint8_t DP = 2;
}  // namespace size_mode

namespace video_fit {
inline constexpr int32_t COVER = 0;
inline constexpr int32_t CONTAIN = 1;
}  // namespace video_fit

namespace video_quality {
inline constexpr int32_t AUTO = 0;
inline constexpr int32_t LOW = 1;
inline constexpr int32_t MEDIUM = 2;
inline constexpr int32_t HIGH = 3;
}  // namespace video_quality

namespace prop_id {
inline constexpr uint16_t WIDTH = 1;
inline constexpr uint16_t HEIGHT = 2;
inline constexpr uint16_t WEIGHT = 3;
inline constexpr uint16_t GAP = 4;
inline constexpr uint16_t PADDING = 5;
inline constexpr uint16_t PADDING_X = 6;
inline constexpr uint16_t PADDING_Y = 7;
inline constexpr uint16_t PADDING_START = 8;
inline constexpr uint16_t PADDING_END = 9;
inline constexpr uint16_t PADDING_TOP = 10;
inline constexpr uint16_t PADDING_BOTTOM = 11;
inline constexpr uint16_t ALIGN = 12;
inline constexpr uint16_t JUSTIFY = 13;
inline constexpr uint16_t OVERFLOW = 14;
inline constexpr uint16_t MIN_WIDTH = 15;
inline constexpr uint16_t MAX_WIDTH = 16;
inline constexpr uint16_t MIN_HEIGHT = 17;
inline constexpr uint16_t MAX_HEIGHT = 18;
inline constexpr uint16_t SURFACE = 20;
inline constexpr uint16_t TONE = 21;
inline constexpr uint16_t BORDER = 22;
inline constexpr uint16_t RADIUS = 23;
inline constexpr uint16_t VARIANT = 24;
inline constexpr uint16_t LABEL = 30;
inline constexpr uint16_t PLACEHOLDER = 31;
inline constexpr uint16_t DISABLED = 32;
inline constexpr uint16_t CHECKED = 33;
inline constexpr uint16_t MAX_LENGTH = 34;
inline constexpr uint16_t SRC = 35;
inline constexpr uint16_t ICON_NAME = 36;
inline constexpr uint16_t OPEN = 37;
inline constexpr uint16_t ITEM_COUNT = 38;
inline constexpr uint16_t ESTIMATED_ITEM_SIZE = 39;
inline constexpr uint16_t OVERSCAN_COUNT = 40;
inline constexpr uint16_t INCLUDE_COMPOSING = 41;
inline constexpr uint16_t TRACK_ID = 42;
inline constexpr uint16_t VIDEO_FIT = 43;
inline constexpr uint16_t MIRROR = 44;
inline constexpr uint16_t VIDEO_QUALITY = 45;
inline constexpr uint16_t ROLE = 50;
inline constexpr uint16_t ACCESSIBILITY_LABEL = 51;
inline constexpr uint16_t ACCESSIBILITY_HINT = 52;
inline constexpr uint16_t LIVE_REGION = 53;
inline constexpr uint16_t FOCUS_ORDER = 54;
inline constexpr uint16_t ENTER_MOTION = 55;
inline constexpr uint16_t TRANSITION_MOTION = 56;

bool is_known(uint16_t id);
bool is_non_negative_float(uint16_t id);
}  // namespace prop_id

namespace token_id {
inline constexpr uint16_t SURFACE_CANVAS = 1;
inline constexpr uint16_t SURFACE_CARD = 2;
inline constexpr uint16_t SURFACE_ELEVATED = 3;
inline constexpr uint16_t SURFACE_SUBTLE = 4;
inline constexpr uint16_t TEXT_PRIMARY = 10;
inline constexpr uint16_t TEXT_SECONDARY = 11;
inline constexpr uint16_t TEXT_MUTED = 12;
inline constexpr uint16_t TEXT_ON_ACCENT = 13;
inline constexpr uint16_t TEXT_DANGER = 14;
inline constexpr uint16_t BORDER_SUBTLE = 20;
inline constexpr uint16_t BORDER_STRONG = 21;
inline constexpr uint16_t BORDER_FOCUS = 22;
inline constexpr uint16_t ACCENT_PRIMARY = 30;
inline constexpr uint16_t ACCENT_SECONDARY = 31;
inline constexpr uint16_t ACCENT_SOFT = 32;
inline constexpr uint16_t STATUS_SUCCESS = 40;
inline constexpr uint16_t STATUS_WARNING = 41;
inline constexpr uint16_t STATUS_DANGER = 42;
inline constexpr uint16_t STATUS_INFO = 43;
inline constexpr uint16_t SPACE_XS = 50;
inline constexpr uint16_t SPACE_SM = 51;
inline constexpr uint16_t SPACE_MD = 52;
inline constexpr uint16_t SPACE_LG = 53;
inline constexpr uint16_t SPACE_XL = 54;
inline constexpr uint16_t RADIUS_XS = 60;
inline constexpr uint16_t RADIUS_SM = 61;
inline constexpr uint16_t RADIUS_MD = 62;
inline constexpr uint16_t RADIUS_LG = 63;
inline constexpr uint16_t RADIUS_XL = 64;
inline constexpr uint16_t TYPE_TITLE = 70;
inline constexpr uint16_t TYPE_SUBTITLE = 71;
inline constexpr uint16_t TYPE_BODY = 72;
inline constexpr uint16_t TYPE_CAPTION = 73;
inline constexpr uint16_t TYPE_MONO = 74;

std::optional<float> space_dp(uint16_t id);
}  // namespace token_id

namespace event_kind {
inline constexpr uint16_t PRESS = 1;
inline constexpr uint16_t CHANGE = 2;
inline constexpr uint16_t SUBMIT = 3;
inline constexpr uint16_t VISIBLE_RANGE_CHANGE = 4;
inline constexpr uint16_t FOCUS = 5;
inline constexpr uint16_t BLUR = 6;
inline constexpr uint16_t KEY = 7;
inline constexpr uint16_t DISMISS = 8;
}  // namespace event_kind

namespace event_field_id {
inline constexpr uint16_t VALUE = 1;
inline constexpr uint16_t REVISION = 2;
inline constexpr uint16_t CHECKED = 3;
inline constexpr uint16_t START_INDEX = 4;
inline constexpr uint16_t END_INDEX = 5;
inline constexpr uint16_t ANCHOR_KEY = 6;
inline constexpr uint16_t KEY = 7;
}  // namespace event_field_id

namespace cap_id {
inline constexpr uint16_t KV = 1;
inline constexpr uint16_t AUTH = 2;
inline constexpr uint16_t NET = 3;
inline constexpr uint16_t CHAT = 4;
inline constexpr uint16_t MEDIA = 5;
inline constexpr uint16_t PAYMENTS = 6;
inline constexpr uint16_t LOG = 7;
inline constexpr uint16_t COMPUTE = 8;
inline constexpr uint16_t PERMISSIONS = 9;
inline constexpr uint16_t WALLET = 10;
}  // namespace cap_id

namespace cap_status {
inline constexpr uint16_t OK = 0;
inline constexpr uint16_t PERMISSION_DENIED = 1;
inline constexpr uint16_t GESTURE_REQUIRED = 2;
inline constexpr uint16_t QUOTA_EXCEEDED = 3;
inline constexpr uint16_t RATE_LIMITED = 4;
inline constexpr uint16_t SSRF_BLOCKED = 5;
inline constexpr uint16_t INVALID_ARGS = 6;
inline constexpr uint16_t HOST_ERROR = 7;
}  // namespace cap_status

struct WireLimits {
    size_t max_nodes;
    size_t max_tree_depth;
    size_t max_patch_bytes_per_commit;
    size_t max_string_bytes;
    size_t max_string_table_bytes;
    size_t max_handlers;
    size_t max_video_tiles;
};

inline constexpr WireLimits STANDARD_LIMITS{
    3000,
    64,
    256 * 1024,
    64 * 1024,
    128 * 1024,
    4096,
    4,
};

inline constexpr WireLimits ELEVATED_LIMITS{
    8000,
    96,
    512 * 1024,
    64 * 1024,
    256 * 1024,
    8192,
    9,
};

class WireError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

class HostValidationError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

struct DecodedTlv;

struct TlvValue {
    enum class Kind {
        Unset,
        Bool,
        I32,
        U32,
        F32,
        StringRef,
        TokenId,
        SizeSpec,
        InlineUtf8,
        TlvStruct,
        Unknown,
    };

    Kind kind = Kind::Unset;
    bool bool_val = false;
    int32_t i32_val = 0;
    uint32_t u32_val = 0;
    float f32_val = 0.0f;
    uint16_t token_id_val = 0;
    uint8_t size_mode_val = 0;
    std::optional<float> size_dp;
    uint32_t string_index = 0;
    std::string text;
    uint8_t unknown_tag = 0;
    std::vector<uint8_t> raw_bytes;
    std::vector<DecodedTlv> struct_fields;

    TlvValue();
    ~TlvValue();
    TlvValue(const TlvValue&);
    TlvValue(TlvValue&&) noexcept;
    TlvValue& operator=(const TlvValue&);
    TlvValue& operator=(TlvValue&&) noexcept;

    bool operator==(const TlvValue& o) const;

    static TlvValue make_unset();
    static TlvValue make_bool(bool b);
    static TlvValue make_i32(int32_t v);
    static TlvValue make_u32(uint32_t v);
    static TlvValue make_f32(float v);
    static TlvValue make_string_ref(uint32_t idx, std::string s);
    static TlvValue make_token_id(uint16_t id);
    static TlvValue make_size_spec(uint8_t mode, std::optional<float> dp);
    static TlvValue make_inline_utf8(std::string s);
    static TlvValue make_struct(std::vector<DecodedTlv> fields);
    static TlvValue make_unknown(uint8_t tag, std::vector<uint8_t> raw);
};

struct DecodedTlv {
    uint16_t prop_id = 0;
    uint8_t type_tag = 0;
    std::vector<uint8_t> raw_bytes;
    TlvValue value;

    bool operator==(const DecodedTlv& o) const {
        return prop_id == o.prop_id && type_tag == o.type_tag &&
               raw_bytes == o.raw_bytes && value == o.value;
    }
};

struct PatchOp {
    enum class Kind {
        CreateNode,
        PatchProps,
        SetText,
        ReorderChildren,
        MoveNode,
        DestroySubtree,
        BindHandler,
        UnbindHandler,
    };

    Kind kind = Kind::CreateNode;
    uint32_t node_id = 0;
    uint16_t node_kind_val = 0;
    uint32_t parent_id = 0;
    uint32_t index = 0;
    std::vector<DecodedTlv> props;
    uint32_t run_table_ref = 0;
    std::string text;
    uint32_t expected_revision = 0;
    std::vector<uint32_t> child_ids;
    uint16_t event_kind = 0;
    uint32_t handler_id = 0;

    static PatchOp create_node(uint32_t node_id, uint16_t kind, uint32_t parent_id, uint32_t index);
    static PatchOp patch_props(uint32_t node_id, std::vector<DecodedTlv> props);
    static PatchOp set_text(uint32_t node_id, uint32_t run_table_ref, std::string text, uint32_t expected_revision);
    static PatchOp reorder_children(uint32_t parent_id, std::vector<uint32_t> child_ids);
    static PatchOp move_node(uint32_t node_id, uint32_t new_parent_id, uint32_t new_index);
    static PatchOp destroy_subtree(uint32_t node_id);
    static PatchOp bind_handler(uint32_t node_id, uint16_t event_kind, uint32_t handler_id);
    static PatchOp unbind_handler(uint32_t node_id, uint16_t event_kind);
};

struct CommitPacket {
    uint16_t protocol_version = PROTOCOL_VERSION;
    uint16_t flags = 0;
    uint32_t commit_seq = 0;
    uint32_t ack_event_seq = 0;
    std::vector<PatchOp> ops;
    std::vector<std::string> strings;
};

struct ControlMessage {
    enum class Kind {
        UiEvent,
        HostUpdate,
        AckCommit,
        CapCall,
        CapResult,
        CapStreamChunk,
        CapCancel,
        SurfaceFrameTick,
    };

    Kind kind = Kind::AckCommit;

    // UiEvent
    uint32_t handler_id = 0;
    uint32_t node_id = 0;
    uint16_t event_kind = 0;
    uint32_t event_seq = 0;
    uint64_t user_gesture_token = 0;
    std::vector<DecodedTlv> fields;

    // HostUpdate
    uint8_t viewport_class = 0;
    float width_dp = 0;
    float height_dp = 0;
    float safe_top = 0;
    float safe_right = 0;
    float safe_bottom = 0;
    float safe_left = 0;
    uint8_t theme_token_set = 0;
    uint8_t dir = 0;
    uint8_t visibility_state = 0;
    std::string locale;

    // AckCommit
    uint32_t commit_seq = 0;
    uint8_t granted_credits = 0;
    uint32_t apply_duration_us = 0;

    // CapCall / CapResult / CapStreamChunk / CapCancel
    uint32_t req_id = 0;
    uint16_t cap_id = 0;
    uint16_t method_id = 0;
    uint16_t status = 0;
    uint32_t seq = 0;
    bool is_final = false;
    std::string payload;

    // SurfaceFrameTick
    uint32_t frame_seq = 0;
    double timestamp_ms = 0;

    static ControlMessage ui_event(
        uint32_t handler_id, uint32_t node_id, uint16_t event_kind,
        uint32_t event_seq, uint64_t user_gesture_token, std::vector<DecodedTlv> fields);
    static ControlMessage host_update(
        uint8_t viewport_class, float width_dp, float height_dp,
        float safe_top, float safe_right, float safe_bottom, float safe_left,
        uint8_t theme_token_set, uint8_t dir, uint8_t visibility_state, std::string locale);
    static ControlMessage ack_commit(uint32_t commit_seq, uint8_t granted_credits, uint32_t apply_duration_us);
    static ControlMessage cap_call(uint32_t req_id, uint16_t cap_id, uint16_t method_id, uint64_t token, std::string payload);
    static ControlMessage cap_result(uint32_t req_id, uint16_t status, std::string payload);
    static ControlMessage cap_stream_chunk(uint32_t req_id, uint32_t seq, bool is_final, std::string payload);
    static ControlMessage cap_cancel(uint32_t req_id);
    static ControlMessage surface_frame_tick(uint32_t node_id, uint32_t frame_seq, double timestamp_ms, float width_dp, float height_dp);

    bool operator==(const ControlMessage& o) const;
};

CommitPacket decode_commit(const uint8_t* bytes, size_t len, const WireLimits& limits);
std::vector<uint8_t> encode_commit(uint32_t commit_seq, uint32_t ack_event_seq, const std::vector<PatchOp>& ops);
std::vector<uint8_t> encode_control_message(const ControlMessage& msg);
ControlMessage decode_control_message(const uint8_t* bytes, size_t len);

struct HostNode {
    uint32_t id = 0;
    uint16_t kind = node_kind::ROOT;
    std::optional<uint32_t> parent_id;
    std::vector<uint32_t> children;
    std::unordered_map<uint16_t, DecodedTlv> props;
    std::string text;
    uint32_t input_revision = 0;
    bool ime_composing = false;
    std::unordered_map<uint16_t, uint32_t> handlers;
};

struct MovedNode {
    uint32_t node_id = 0;
    uint32_t old_parent_id = 0;
    uint32_t new_parent_id = 0;
};

struct CommitDiff {
    std::vector<uint32_t> created;
    std::vector<uint32_t> updated_props;
    std::vector<uint32_t> updated_text;
    std::vector<uint32_t> reordered_parents;
    std::vector<MovedNode> moved;
    std::vector<uint32_t> destroyed;
};

class HostTree {
public:
    WireLimits limits;

    explicit HostTree(WireLimits limits = STANDARD_LIMITS);

    bool is_quarantined() const { return quarantined_; }
    size_t node_count() const { return nodes_.size(); }
    uint32_t commit_seq() const { return last_commit_seq_; }
    const HostNode* get_node(uint32_t id) const;
    void set_input_state(uint32_t node_id, std::string text, uint32_t revision, bool ime_composing);
    CommitDiff apply_commit_bytes(const uint8_t* bytes, size_t len);
    CommitDiff apply_commit_bytes(const std::vector<uint8_t>& bytes) {
        return apply_commit_bytes(bytes.data(), bytes.size());
    }

private:
    std::unordered_map<uint32_t, HostNode> nodes_;
    uint32_t last_commit_seq_ = 0;
    uint32_t consecutive_failures_ = 0;
    bool quarantined_ = false;

    CommitDiff try_apply_commit(const uint8_t* bytes, size_t len);
};

struct Surface2dCommand {
    enum class Kind {
        Clear,
        Save,
        Restore,
        Transform,
        ClipRect,
        FillRect,
        StrokePath,
        DrawText,
        BlitAsset,
    };

    Kind kind = Kind::Clear;
    uint32_t color_rgba = 0;
    float a = 1, b = 0, c = 0, d = 1, tx = 0, ty = 0;
    float x = 0, y = 0, w = 0, h = 0, radius = 0;
    float stroke_width = 0;
    uint8_t cap_join = 0;
    std::vector<uint8_t> verbs;
    std::vector<float> points;
    float size_dp = 14;
    std::string text;
    uint16_t asset_id = 0;
    float sx = 0, sy = 0, sw = 0, sh = 0, dx = 0, dy = 0, dw = 0, dh = 0, alpha = 1;

    static Surface2dCommand clear(uint32_t color_rgba);
    static Surface2dCommand save();
    static Surface2dCommand restore();
    static Surface2dCommand transform(float a, float b, float c, float d, float tx, float ty);
    static Surface2dCommand clip_rect(float x, float y, float w, float h);
    static Surface2dCommand fill_rect(float x, float y, float w, float h, float radius, uint32_t color_rgba);
    static Surface2dCommand stroke_path(float stroke_width, uint8_t cap_join, uint32_t color_rgba,
                                        std::vector<uint8_t> verbs, std::vector<float> points);
    static Surface2dCommand draw_text(float x, float y, float size_dp, uint32_t color_rgba, std::string text);
    static Surface2dCommand blit_asset(uint16_t asset_id, float sx, float sy, float sw, float sh,
                                       float dx, float dy, float dw, float dh, float alpha);

    bool operator==(const Surface2dCommand& o) const;
};

struct Surface2dFrame {
    uint32_t node_id = 0;
    uint32_t frame_seq = 0;
    std::vector<Surface2dCommand> commands;

    bool operator==(const Surface2dFrame& o) const {
        return node_id == o.node_id && frame_seq == o.frame_seq && commands == o.commands;
    }
};

void validate_surface2d_commands(const std::vector<Surface2dCommand>& commands);
std::vector<uint8_t> encode_surface2d_frame(const Surface2dFrame& frame);
Surface2dFrame decode_surface2d_frame(const uint8_t* bytes, size_t len);
JsonValue surface2d_frame_to_json(const Surface2dFrame& frame);

bool is_valid_utf8(const uint8_t* data, size_t len);

}  // namespace mezon::capp
