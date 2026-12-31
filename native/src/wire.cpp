#include "wire.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <unordered_set>

namespace mezon::capp {

namespace prop_id {

bool is_known(uint16_t id) {
    switch (id) {
        case WIDTH: case HEIGHT: case WEIGHT: case GAP: case PADDING:
        case PADDING_X: case PADDING_Y: case PADDING_START: case PADDING_END:
        case PADDING_TOP: case PADDING_BOTTOM: case ALIGN: case JUSTIFY:
        case OVERFLOW: case MIN_WIDTH: case MAX_WIDTH: case MIN_HEIGHT: case MAX_HEIGHT:
        case SURFACE: case TONE: case BORDER: case RADIUS: case VARIANT:
        case LABEL: case PLACEHOLDER: case DISABLED: case CHECKED:
        case MAX_LENGTH: case SRC: case ICON_NAME: case OPEN:
        case ITEM_COUNT: case ESTIMATED_ITEM_SIZE: case OVERSCAN_COUNT:
        case INCLUDE_COMPOSING: case TRACK_ID: case VIDEO_FIT: case MIRROR:
        case VIDEO_QUALITY: case ROLE: case ACCESSIBILITY_LABEL:
        case ACCESSIBILITY_HINT: case LIVE_REGION: case FOCUS_ORDER:
        case ENTER_MOTION: case TRANSITION_MOTION:
            return true;
        default:
            return false;
    }
}

bool is_non_negative_float(uint16_t id) {
    switch (id) {
        case WEIGHT: case GAP: case PADDING: case PADDING_X: case PADDING_Y:
        case PADDING_START: case PADDING_END: case PADDING_TOP: case PADDING_BOTTOM:
        case MIN_WIDTH: case MAX_WIDTH: case MIN_HEIGHT: case MAX_HEIGHT:
        case ESTIMATED_ITEM_SIZE:
            return true;
        default:
            return false;
    }
}

}  // namespace prop_id

namespace token_id {

std::optional<float> space_dp(uint16_t id) {
    switch (id) {
        case SPACE_XS: return 4.0f;
        case SPACE_SM: return 8.0f;
        case SPACE_MD: return 12.0f;
        case SPACE_LG: return 16.0f;
        case SPACE_XL: return 24.0f;
        default: return std::nullopt;
    }
}

}  // namespace token_id

bool is_valid_utf8(const uint8_t* data, size_t len) {
    size_t i = 0;
    while (i < len) {
        uint8_t b = data[i];
        if (b <= 0x7F) {
            ++i;
        } else if ((b & 0xE0) == 0xC0) {
            if (i + 1 >= len || b < 0xC2 || (data[i + 1] & 0xC0) != 0x80) return false;
            i += 2;
        } else if ((b & 0xF0) == 0xE0) {
            if (i + 2 >= len) return false;
            uint8_t b1 = data[i + 1], b2 = data[i + 2];
            if ((b1 & 0xC0) != 0x80 || (b2 & 0xC0) != 0x80) return false;
            if (b == 0xE0 && b1 < 0xA0) return false;
            if (b == 0xED && b1 >= 0xA0) return false;
            i += 3;
        } else if ((b & 0xF8) == 0xF0) {
            if (i + 3 >= len) return false;
            uint8_t b1 = data[i + 1], b2 = data[i + 2], b3 = data[i + 3];
            if ((b1 & 0xC0) != 0x80 || (b2 & 0xC0) != 0x80 || (b3 & 0xC0) != 0x80) return false;
            if (b == 0xF0 && b1 < 0x90) return false;
            if (b > 0xF4 || (b == 0xF4 && b1 > 0x8F)) return false;
            i += 4;
        } else {
            return false;
        }
    }
    return true;
}

// TlvValue special members out-of-line after DecodedTlv is complete.
TlvValue::TlvValue() = default;
TlvValue::~TlvValue() = default;
TlvValue::TlvValue(const TlvValue&) = default;
TlvValue::TlvValue(TlvValue&&) noexcept = default;
TlvValue& TlvValue::operator=(const TlvValue&) = default;
TlvValue& TlvValue::operator=(TlvValue&&) noexcept = default;

bool TlvValue::operator==(const TlvValue& o) const {
    if (kind != o.kind) return false;
    switch (kind) {
        case Kind::Unset: return true;
        case Kind::Bool: return bool_val == o.bool_val;
        case Kind::I32: return i32_val == o.i32_val;
        case Kind::U32: return u32_val == o.u32_val;
        case Kind::F32: return f32_val == o.f32_val;
        case Kind::StringRef: return string_index == o.string_index && text == o.text;
        case Kind::TokenId: return token_id_val == o.token_id_val;
        case Kind::SizeSpec: return size_mode_val == o.size_mode_val && size_dp == o.size_dp;
        case Kind::InlineUtf8: return text == o.text;
        case Kind::TlvStruct: return struct_fields == o.struct_fields;
        case Kind::Unknown: return unknown_tag == o.unknown_tag && raw_bytes == o.raw_bytes;
    }
    return false;
}

TlvValue TlvValue::make_unset() {
    TlvValue v;
    v.kind = Kind::Unset;
    return v;
}
TlvValue TlvValue::make_bool(bool b) {
    TlvValue v;
    v.kind = Kind::Bool;
    v.bool_val = b;
    return v;
}
TlvValue TlvValue::make_i32(int32_t x) {
    TlvValue v;
    v.kind = Kind::I32;
    v.i32_val = x;
    return v;
}
TlvValue TlvValue::make_u32(uint32_t x) {
    TlvValue v;
    v.kind = Kind::U32;
    v.u32_val = x;
    return v;
}
TlvValue TlvValue::make_f32(float x) {
    TlvValue v;
    v.kind = Kind::F32;
    v.f32_val = x;
    return v;
}
TlvValue TlvValue::make_string_ref(uint32_t idx, std::string s) {
    TlvValue v;
    v.kind = Kind::StringRef;
    v.string_index = idx;
    v.text = std::move(s);
    return v;
}
TlvValue TlvValue::make_token_id(uint16_t id) {
    TlvValue v;
    v.kind = Kind::TokenId;
    v.token_id_val = id;
    return v;
}
TlvValue TlvValue::make_size_spec(uint8_t mode, std::optional<float> dp) {
    TlvValue v;
    v.kind = Kind::SizeSpec;
    v.size_mode_val = mode;
    v.size_dp = dp;
    return v;
}
TlvValue TlvValue::make_inline_utf8(std::string s) {
    TlvValue v;
    v.kind = Kind::InlineUtf8;
    v.text = std::move(s);
    return v;
}
TlvValue TlvValue::make_struct(std::vector<DecodedTlv> fields) {
    TlvValue v;
    v.kind = Kind::TlvStruct;
    v.struct_fields = std::move(fields);
    return v;
}
TlvValue TlvValue::make_unknown(uint8_t tag, std::vector<uint8_t> raw) {
    TlvValue v;
    v.kind = Kind::Unknown;
    v.unknown_tag = tag;
    v.raw_bytes = std::move(raw);
    return v;
}

PatchOp PatchOp::create_node(uint32_t node_id, uint16_t kind, uint32_t parent_id, uint32_t index) {
    PatchOp p;
    p.kind = Kind::CreateNode;
    p.node_id = node_id;
    p.node_kind_val = kind;
    p.parent_id = parent_id;
    p.index = index;
    return p;
}
PatchOp PatchOp::patch_props(uint32_t node_id, std::vector<DecodedTlv> props) {
    PatchOp p;
    p.kind = Kind::PatchProps;
    p.node_id = node_id;
    p.props = std::move(props);
    return p;
}
PatchOp PatchOp::set_text(uint32_t node_id, uint32_t run_table_ref, std::string text, uint32_t expected_revision) {
    PatchOp p;
    p.kind = Kind::SetText;
    p.node_id = node_id;
    p.run_table_ref = run_table_ref;
    p.text = std::move(text);
    p.expected_revision = expected_revision;
    return p;
}
PatchOp PatchOp::reorder_children(uint32_t parent_id, std::vector<uint32_t> child_ids) {
    PatchOp p;
    p.kind = Kind::ReorderChildren;
    p.parent_id = parent_id;
    p.child_ids = std::move(child_ids);
    return p;
}
PatchOp PatchOp::move_node(uint32_t node_id, uint32_t new_parent_id, uint32_t new_index) {
    PatchOp p;
    p.kind = Kind::MoveNode;
    p.node_id = node_id;
    p.parent_id = new_parent_id;
    p.index = new_index;
    return p;
}
PatchOp PatchOp::destroy_subtree(uint32_t node_id) {
    PatchOp p;
    p.kind = Kind::DestroySubtree;
    p.node_id = node_id;
    return p;
}
PatchOp PatchOp::bind_handler(uint32_t node_id, uint16_t event_kind, uint32_t handler_id) {
    PatchOp p;
    p.kind = Kind::BindHandler;
    p.node_id = node_id;
    p.event_kind = event_kind;
    p.handler_id = handler_id;
    return p;
}
PatchOp PatchOp::unbind_handler(uint32_t node_id, uint16_t event_kind) {
    PatchOp p;
    p.kind = Kind::UnbindHandler;
    p.node_id = node_id;
    p.event_kind = event_kind;
    return p;
}

ControlMessage ControlMessage::ui_event(
    uint32_t handler_id, uint32_t node_id, uint16_t event_kind,
    uint32_t event_seq, uint64_t user_gesture_token, std::vector<DecodedTlv> fields) {
    ControlMessage m;
    m.kind = Kind::UiEvent;
    m.handler_id = handler_id;
    m.node_id = node_id;
    m.event_kind = event_kind;
    m.event_seq = event_seq;
    m.user_gesture_token = user_gesture_token;
    m.fields = std::move(fields);
    return m;
}
ControlMessage ControlMessage::host_update(
    uint8_t viewport_class, float width_dp, float height_dp,
    float safe_top, float safe_right, float safe_bottom, float safe_left,
    uint8_t theme_token_set, uint8_t dir, uint8_t visibility_state, std::string locale) {
    ControlMessage m;
    m.kind = Kind::HostUpdate;
    m.viewport_class = viewport_class;
    m.width_dp = width_dp;
    m.height_dp = height_dp;
    m.safe_top = safe_top;
    m.safe_right = safe_right;
    m.safe_bottom = safe_bottom;
    m.safe_left = safe_left;
    m.theme_token_set = theme_token_set;
    m.dir = dir;
    m.visibility_state = visibility_state;
    m.locale = std::move(locale);
    return m;
}
ControlMessage ControlMessage::ack_commit(uint32_t commit_seq, uint8_t granted_credits, uint32_t apply_duration_us) {
    ControlMessage m;
    m.kind = Kind::AckCommit;
    m.commit_seq = commit_seq;
    m.granted_credits = granted_credits;
    m.apply_duration_us = apply_duration_us;
    return m;
}
ControlMessage ControlMessage::cap_call(uint32_t req_id, uint16_t cap_id, uint16_t method_id, uint64_t token, std::string payload) {
    ControlMessage m;
    m.kind = Kind::CapCall;
    m.req_id = req_id;
    m.cap_id = cap_id;
    m.method_id = method_id;
    m.user_gesture_token = token;
    m.payload = std::move(payload);
    return m;
}
ControlMessage ControlMessage::cap_result(uint32_t req_id, uint16_t status, std::string payload) {
    ControlMessage m;
    m.kind = Kind::CapResult;
    m.req_id = req_id;
    m.status = status;
    m.payload = std::move(payload);
    return m;
}
ControlMessage ControlMessage::cap_stream_chunk(uint32_t req_id, uint32_t seq, bool is_final, std::string payload) {
    ControlMessage m;
    m.kind = Kind::CapStreamChunk;
    m.req_id = req_id;
    m.seq = seq;
    m.is_final = is_final;
    m.payload = std::move(payload);
    return m;
}
ControlMessage ControlMessage::cap_cancel(uint32_t req_id) {
    ControlMessage m;
    m.kind = Kind::CapCancel;
    m.req_id = req_id;
    return m;
}
ControlMessage ControlMessage::surface_frame_tick(uint32_t node_id, uint32_t frame_seq, double timestamp_ms, float width_dp, float height_dp) {
    ControlMessage m;
    m.kind = Kind::SurfaceFrameTick;
    m.node_id = node_id;
    m.frame_seq = frame_seq;
    m.timestamp_ms = timestamp_ms;
    m.width_dp = width_dp;
    m.height_dp = height_dp;
    return m;
}

bool ControlMessage::operator==(const ControlMessage& o) const {
    if (kind != o.kind) return false;
    switch (kind) {
        case Kind::UiEvent:
            return handler_id == o.handler_id && node_id == o.node_id &&
                   event_kind == o.event_kind && event_seq == o.event_seq &&
                   user_gesture_token == o.user_gesture_token && fields == o.fields;
        case Kind::HostUpdate:
            return viewport_class == o.viewport_class && width_dp == o.width_dp &&
                   height_dp == o.height_dp && safe_top == o.safe_top &&
                   safe_right == o.safe_right && safe_bottom == o.safe_bottom &&
                   safe_left == o.safe_left && theme_token_set == o.theme_token_set &&
                   dir == o.dir && visibility_state == o.visibility_state && locale == o.locale;
        case Kind::AckCommit:
            return commit_seq == o.commit_seq && granted_credits == o.granted_credits &&
                   apply_duration_us == o.apply_duration_us;
        case Kind::CapCall:
            return req_id == o.req_id && cap_id == o.cap_id && method_id == o.method_id &&
                   user_gesture_token == o.user_gesture_token && payload == o.payload;
        case Kind::CapResult:
            return req_id == o.req_id && status == o.status && payload == o.payload;
        case Kind::CapStreamChunk:
            return req_id == o.req_id && seq == o.seq && is_final == o.is_final && payload == o.payload;
        case Kind::CapCancel:
            return req_id == o.req_id;
        case Kind::SurfaceFrameTick:
            return node_id == o.node_id && frame_seq == o.frame_seq &&
                   timestamp_ms == o.timestamp_ms && width_dp == o.width_dp && height_dp == o.height_dp;
    }
    return false;
}

namespace {

class ByteReader {
public:
    ByteReader(const uint8_t* buf, size_t len) : buf_(buf), len_(len), pos_(0) {}

    size_t remaining() const { return len_ - pos_; }

    const uint8_t* read_slice(size_t n) {
        if (n > len_ - pos_) {
            throw WireError("Unexpected EOF reading wire packet");
        }
        const uint8_t* p = buf_ + pos_;
        pos_ += n;
        return p;
    }

    uint8_t read_u8() { return read_slice(1)[0]; }

    uint16_t read_u16() {
        const uint8_t* s = read_slice(2);
        return static_cast<uint16_t>(s[0]) | (static_cast<uint16_t>(s[1]) << 8);
    }

    uint32_t read_u32() {
        const uint8_t* s = read_slice(4);
        return static_cast<uint32_t>(s[0]) |
               (static_cast<uint32_t>(s[1]) << 8) |
               (static_cast<uint32_t>(s[2]) << 16) |
               (static_cast<uint32_t>(s[3]) << 24);
    }

    int32_t read_i32() {
        uint32_t u = read_u32();
        int32_t v;
        std::memcpy(&v, &u, sizeof(v));
        return v;
    }

    uint64_t read_u64() {
        const uint8_t* s = read_slice(8);
        uint64_t v = 0;
        for (int i = 0; i < 8; ++i) {
            v |= static_cast<uint64_t>(s[i]) << (i * 8);
        }
        return v;
    }

    float read_f32() {
        uint32_t u = read_u32();
        float f;
        std::memcpy(&f, &u, sizeof(f));
        return f;
    }

    double read_f64() {
        uint64_t u = read_u64();
        double d;
        std::memcpy(&d, &u, sizeof(d));
        return d;
    }

    std::string read_utf8(size_t n) {
        const uint8_t* s = read_slice(n);
        if (!is_valid_utf8(s, n)) {
            throw WireError("Invalid UTF-8 string in wire packet");
        }
        return std::string(reinterpret_cast<const char*>(s), n);
    }

private:
    const uint8_t* buf_;
    size_t len_;
    size_t pos_;
};

void write_u8(std::vector<uint8_t>& out, uint8_t v) { out.push_back(v); }

void write_u16(std::vector<uint8_t>& out, uint16_t v) {
    out.push_back(static_cast<uint8_t>(v & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
}

void write_u32(std::vector<uint8_t>& out, uint32_t v) {
    out.push_back(static_cast<uint8_t>(v & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 16) & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 24) & 0xFF));
}

void write_i32(std::vector<uint8_t>& out, int32_t v) {
    uint32_t u;
    std::memcpy(&u, &v, sizeof(u));
    write_u32(out, u);
}

void write_u64(std::vector<uint8_t>& out, uint64_t v) {
    for (int i = 0; i < 8; ++i) {
        out.push_back(static_cast<uint8_t>((v >> (i * 8)) & 0xFF));
    }
}

void write_f32(std::vector<uint8_t>& out, float f) {
    uint32_t u;
    std::memcpy(&u, &f, sizeof(u));
    write_u32(out, u);
}

void write_f64(std::vector<uint8_t>& out, double d) {
    uint64_t u;
    std::memcpy(&u, &d, sizeof(u));
    write_u64(out, u);
}

void patch_u16(std::vector<uint8_t>& out, size_t pos, uint16_t v) {
    out[pos] = static_cast<uint8_t>(v & 0xFF);
    out[pos + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
}

void patch_u32(std::vector<uint8_t>& out, size_t pos, uint32_t v) {
    out[pos] = static_cast<uint8_t>(v & 0xFF);
    out[pos + 1] = static_cast<uint8_t>((v >> 8) & 0xFF);
    out[pos + 2] = static_cast<uint8_t>((v >> 16) & 0xFF);
    out[pos + 3] = static_cast<uint8_t>((v >> 24) & 0xFF);
}

std::vector<DecodedTlv> decode_tlv_list(
    ByteReader& r, uint16_t count, const std::vector<std::string>& strings, int depth = 0) {
    if (depth > 16) throw WireError("TLV_STRUCT nesting exceeded");
    std::vector<DecodedTlv> out;
    out.reserve(count);
    for (uint16_t i = 0; i < count; ++i) {
        uint16_t pid = r.read_u16();
        uint8_t tag = r.read_u8();
        uint16_t byte_len = r.read_u16();
        const uint8_t* raw_ptr = r.read_slice(byte_len);
        std::vector<uint8_t> raw(raw_ptr, raw_ptr + byte_len);
        ByteReader sub(raw_ptr, byte_len);

        TlvValue val;
        switch (tag) {
            case type_tag::UNSET:
                if (byte_len != 0) throw WireError("UNSET TLV must have byte_len 0");
                val = TlvValue::make_unset();
                break;
            case type_tag::BOOL:
                if (byte_len != 1) throw WireError("BOOL TLV must be 1 byte");
                val = TlvValue::make_bool(sub.read_u8() != 0);
                break;
            case type_tag::I32:
                if (byte_len != 4) throw WireError("I32 TLV must be 4 bytes");
                val = TlvValue::make_i32(sub.read_i32());
                break;
            case type_tag::U32:
                if (byte_len != 4) throw WireError("U32 TLV must be 4 bytes");
                val = TlvValue::make_u32(sub.read_u32());
                break;
            case type_tag::F32:
                if (byte_len != 4) throw WireError("F32 TLV must be 4 bytes");
                val = TlvValue::make_f32(sub.read_f32());
                break;
            case type_tag::STRING_REF: {
                if (byte_len != 4) throw WireError("STRING_REF TLV must be 4 bytes");
                uint32_t idx = sub.read_u32();
                if (idx >= strings.size()) throw WireError("String ref out of bounds");
                val = TlvValue::make_string_ref(idx, strings[idx]);
                break;
            }
            case type_tag::TOKEN_ID:
                if (byte_len != 2) throw WireError("TOKEN_ID TLV must be 2 bytes");
                val = TlvValue::make_token_id(sub.read_u16());
                break;
            case type_tag::SIZE_SPEC: {
                if (byte_len < 1) throw WireError("SIZE_SPEC truncated");
                uint8_t mode = sub.read_u8();
                if (mode == size_mode::HUG || mode == size_mode::FILL) {
                    if (byte_len != 1) throw WireError("SIZE_SPEC hug/fill must be 1B");
                    val = TlvValue::make_size_spec(mode, std::nullopt);
                } else if (mode == size_mode::DP) {
                    if (byte_len != 5) throw WireError("SIZE_SPEC dp must be 5B");
                    val = TlvValue::make_size_spec(mode, sub.read_f32());
                } else {
                    throw WireError("Invalid SIZE_SPEC mode");
                }
                break;
            }
            case type_tag::INLINE_UTF8:
                val = TlvValue::make_inline_utf8(sub.read_utf8(byte_len));
                break;
            case type_tag::TLV_STRUCT: {
                uint16_t nested_count = sub.read_u16();
                auto fields = decode_tlv_list(sub, nested_count, strings, depth + 1);
                if (sub.remaining() != 0) throw WireError("Trailing bytes in TLV_STRUCT");
                val = TlvValue::make_struct(std::move(fields));
                break;
            }
            default:
                val = TlvValue::make_unknown(tag, raw);
                break;
        }
        out.push_back(DecodedTlv{pid, tag, std::move(raw), std::move(val)});
    }
    return out;
}

uint32_t intern_string(
    const std::string& s,
    std::unordered_map<std::string, uint32_t>& map,
    std::vector<std::string>& list) {
    auto it = map.find(s);
    if (it != map.end()) return it->second;
    uint32_t idx = static_cast<uint32_t>(list.size());
    list.push_back(s);
    map.emplace(s, idx);
    return idx;
}

void encode_tlv_entry(
    std::vector<uint8_t>& out,
    const DecodedTlv& tlv,
    std::unordered_map<std::string, uint32_t>* intern,
    std::vector<std::string>* strings) {
    write_u16(out, tlv.prop_id);
    write_u8(out, tlv.type_tag);
    size_t len_pos = out.size();
    write_u16(out, 0);
    size_t start = out.size();

    switch (tlv.value.kind) {
        case TlvValue::Kind::Unset:
            break;
        case TlvValue::Kind::Bool:
            write_u8(out, tlv.value.bool_val ? 1 : 0);
            break;
        case TlvValue::Kind::I32:
            write_i32(out, tlv.value.i32_val);
            break;
        case TlvValue::Kind::U32:
            write_u32(out, tlv.value.u32_val);
            break;
        case TlvValue::Kind::F32:
            write_f32(out, tlv.value.f32_val);
            break;
        case TlvValue::Kind::StringRef:
            if (intern && strings) {
                write_u32(out, intern_string(tlv.value.text, *intern, *strings));
            } else {
                out.insert(out.end(), tlv.raw_bytes.begin(), tlv.raw_bytes.end());
            }
            break;
        case TlvValue::Kind::TokenId:
            write_u16(out, tlv.value.token_id_val);
            break;
        case TlvValue::Kind::SizeSpec:
            write_u8(out, tlv.value.size_mode_val);
            if (tlv.value.size_mode_val == size_mode::DP) {
                write_f32(out, tlv.value.size_dp.value_or(0.0f));
            }
            break;
        case TlvValue::Kind::InlineUtf8:
            out.insert(out.end(), tlv.value.text.begin(), tlv.value.text.end());
            break;
        case TlvValue::Kind::TlvStruct: {
            if (tlv.value.struct_fields.size() > 0xFFFFu) {
                throw WireError("TLV_STRUCT field count exceeds uint16 limit");
            }
            write_u16(out, static_cast<uint16_t>(tlv.value.struct_fields.size()));
            for (const auto& f : tlv.value.struct_fields) {
                encode_tlv_entry(out, f, intern, strings);
            }
            break;
        }
        case TlvValue::Kind::Unknown:
            out.insert(out.end(), tlv.value.raw_bytes.begin(), tlv.value.raw_bytes.end());
            break;
    }

    size_t tlv_len = out.size() - start;
    if (tlv_len > 0xFFFFu) {
        throw WireError("TLV entry byte length exceeds uint16 limit");
    }
    patch_u16(out, len_pos, static_cast<uint16_t>(tlv_len));
}

void validate_tlv(const DecodedTlv& tlv) {
    if (!prop_id::is_known(tlv.prop_id)) return;
    if (tlv.value.kind == TlvValue::Kind::F32) {
        if (!std::isfinite(tlv.value.f32_val)) {
            throw HostValidationError("Non-finite float in prop");
        }
        if (prop_id::is_non_negative_float(tlv.prop_id) && tlv.value.f32_val < 0.0f) {
            throw HostValidationError("Negative float in prop");
        }
    } else if (tlv.value.kind == TlvValue::Kind::SizeSpec) {
        if (tlv.value.size_mode_val == size_mode::DP) {
            if (!tlv.value.size_dp.has_value() || !std::isfinite(*tlv.value.size_dp) ||
                *tlv.value.size_dp < 0.0f) {
                throw HostValidationError("Invalid SIZE_SPEC dp in prop");
            }
        }
    } else if (tlv.value.kind == TlvValue::Kind::I32) {
        uint16_t p = tlv.prop_id;
        if ((p == prop_id::ITEM_COUNT || p == prop_id::OVERSCAN_COUNT ||
             p == prop_id::MAX_LENGTH || p == prop_id::VIDEO_FIT ||
             p == prop_id::VIDEO_QUALITY) &&
            tlv.value.i32_val < 0) {
            throw HostValidationError("Negative integer in prop");
        }
    }
}

size_t depth_of(const std::unordered_map<uint32_t, HostNode>& map, uint32_t node_id, size_t max_depth) {
    size_t depth = 0;
    std::optional<uint32_t> cur = node_id;
    while (cur.has_value()) {
        uint32_t id = *cur;
        if (id == 0) break;
        ++depth;
        if (depth > max_depth) {
            throw HostValidationError("Tree depth exceeds max_tree_depth");
        }
        auto it = map.find(id);
        if (it == map.end()) break;
        cur = it->second.parent_id;
    }
    return depth;
}

void validate_subtree_depths(
    const std::unordered_map<uint32_t, HostNode>& map,
    uint32_t node_id,
    size_t base_depth,
    size_t max_depth) {
    if (base_depth > max_depth) {
        throw HostValidationError("Tree depth exceeds max_tree_depth");
    }
    auto it = map.find(node_id);
    if (it != map.end()) {
        for (uint32_t cid : it->second.children) {
            validate_subtree_depths(map, cid, base_depth + 1, max_depth);
        }
    }
}

}  // namespace

CommitPacket decode_commit(const uint8_t* bytes, size_t len, const WireLimits& limits) {
    if (len > limits.max_patch_bytes_per_commit) {
        throw WireError("Commit size exceeds limit");
    }
    if (len < COMMIT_HEADER_SIZE) {
        throw WireError("Commit shorter than 24-byte header");
    }

    ByteReader r(bytes, len);
    uint32_t magic = r.read_u32();
    if (magic != COMMIT_MAGIC) {
        throw WireError("Invalid commit magic");
    }
    uint16_t protocol_version = r.read_u16();
    if (protocol_version != PROTOCOL_VERSION) {
        throw WireError("Unsupported protocol version");
    }
    uint16_t flags = r.read_u16();
    uint32_t commit_seq = r.read_u32();
    uint32_t ack_event_seq = r.read_u32();
    uint32_t string_table_offset = r.read_u32();
    uint32_t op_count = r.read_u32();

    if (string_table_offset < COMMIT_HEADER_SIZE || string_table_offset > len) {
        throw WireError("Invalid string_table_offset");
    }

    std::vector<std::string> strings;
    if ((flags & FLAG_HAS_STRING_TABLE) != 0) {
        size_t str_table_bytes = len - string_table_offset;
        if (str_table_bytes > limits.max_string_table_bytes) {
            throw WireError("String table size exceeds limit");
        }
        ByteReader sr(bytes + string_table_offset, str_table_bytes);
        uint32_t entry_count = sr.read_u32();
        for (uint32_t i = 0; i < entry_count; ++i) {
            uint32_t slen = sr.read_u32();
            if (slen > limits.max_string_bytes) {
                throw WireError("String entry exceeds limit");
            }
            strings.push_back(sr.read_utf8(slen));
        }
        if (sr.remaining() != 0) {
            throw WireError("Trailing bytes in string table");
        }
    } else if (string_table_offset != len) {
        throw WireError("Expected string_table_offset == len when flag unset");
    }

    ByteReader op_outer(bytes + COMMIT_HEADER_SIZE, string_table_offset - COMMIT_HEADER_SIZE);
    std::vector<PatchOp> ops;
    ops.reserve(std::min<size_t>(op_count, 4096));

    for (uint32_t i = 0; i < op_count; ++i) {
        if (op_outer.remaining() == 0) {
            throw WireError("op_count exceeds opcode section length");
        }
        uint8_t code = op_outer.read_u8();
        uint16_t op_byte_len = op_outer.read_u16();
        const uint8_t* op_slice = op_outer.read_slice(op_byte_len);
        ByteReader op_r(op_slice, op_byte_len);

        switch (code) {
            case opcode::CREATE_NODE: {
                if (op_byte_len != 14) throw WireError("Invalid CREATE_NODE length");
                uint32_t nid = op_r.read_u32();
                uint16_t kind = op_r.read_u16();
                uint32_t pid = op_r.read_u32();
                uint32_t idx = op_r.read_u32();
                ops.push_back(PatchOp::create_node(nid, kind, pid, idx));
                break;
            }
            case opcode::PATCH_PROPS: {
                uint32_t nid = op_r.read_u32();
                uint16_t prop_count = op_r.read_u16();
                auto props = decode_tlv_list(op_r, prop_count, strings);
                if (op_r.remaining() != 0) throw WireError("Trailing bytes in PATCH_PROPS");
                ops.push_back(PatchOp::patch_props(nid, std::move(props)));
                break;
            }
            case opcode::SET_TEXT: {
                if (op_byte_len != 12) throw WireError("Invalid SET_TEXT length");
                uint32_t nid = op_r.read_u32();
                uint32_t ref = op_r.read_u32();
                uint32_t exp_rev = op_r.read_u32();
                if (ref >= strings.size()) throw WireError("SET_TEXT string ref OOB");
                ops.push_back(PatchOp::set_text(nid, ref, strings[ref], exp_rev));
                break;
            }
            case opcode::REORDER_CHILDREN: {
                uint32_t pid = op_r.read_u32();
                uint32_t cnt = op_r.read_u32();
                if (op_r.remaining() != static_cast<size_t>(cnt) * 4) {
                    throw WireError("REORDER_CHILDREN length mismatch");
                }
                std::vector<uint32_t> cids;
                cids.reserve(cnt);
                for (uint32_t j = 0; j < cnt; ++j) cids.push_back(op_r.read_u32());
                ops.push_back(PatchOp::reorder_children(pid, std::move(cids)));
                break;
            }
            case opcode::MOVE_NODE: {
                if (op_byte_len != 12) throw WireError("Invalid MOVE_NODE length");
                uint32_t nid = op_r.read_u32();
                uint32_t np = op_r.read_u32();
                uint32_t nidx = op_r.read_u32();
                ops.push_back(PatchOp::move_node(nid, np, nidx));
                break;
            }
            case opcode::DESTROY_SUBTREE: {
                if (op_byte_len != 4) throw WireError("Invalid DESTROY_SUBTREE length");
                ops.push_back(PatchOp::destroy_subtree(op_r.read_u32()));
                break;
            }
            case opcode::BIND_HANDLER: {
                if (op_byte_len != 10) throw WireError("Invalid BIND_HANDLER length");
                uint32_t nid = op_r.read_u32();
                uint16_t ek = op_r.read_u16();
                uint32_t hid = op_r.read_u32();
                ops.push_back(PatchOp::bind_handler(nid, ek, hid));
                break;
            }
            case opcode::UNBIND_HANDLER: {
                if (op_byte_len != 6) throw WireError("Invalid UNBIND_HANDLER length");
                uint32_t nid = op_r.read_u32();
                uint16_t ek = op_r.read_u16();
                ops.push_back(PatchOp::unbind_handler(nid, ek));
                break;
            }
            default:
                throw WireError("Unknown commit opcode");
        }
    }

    if (op_outer.remaining() != 0) {
        throw WireError("Trailing bytes in opcode section");
    }

    return CommitPacket{protocol_version, flags, commit_seq, ack_event_seq, std::move(ops), std::move(strings)};
}

std::vector<uint8_t> encode_commit(uint32_t commit_seq, uint32_t ack_event_seq, const std::vector<PatchOp>& ops) {
    std::vector<std::string> strings;
    std::unordered_map<std::string, uint32_t> str_map;
    std::vector<uint8_t> out;
    out.reserve(256);

    write_u32(out, COMMIT_MAGIC);
    write_u16(out, PROTOCOL_VERSION);
    size_t flags_pos = out.size();
    write_u16(out, 0);
    write_u32(out, commit_seq);
    write_u32(out, ack_event_seq);
    size_t str_off_pos = out.size();
    write_u32(out, 0);
    write_u32(out, static_cast<uint32_t>(ops.size()));

    for (const auto& op : ops) {
        uint8_t code = 0;
        switch (op.kind) {
            case PatchOp::Kind::CreateNode: code = opcode::CREATE_NODE; break;
            case PatchOp::Kind::PatchProps: code = opcode::PATCH_PROPS; break;
            case PatchOp::Kind::SetText: code = opcode::SET_TEXT; break;
            case PatchOp::Kind::ReorderChildren: code = opcode::REORDER_CHILDREN; break;
            case PatchOp::Kind::MoveNode: code = opcode::MOVE_NODE; break;
            case PatchOp::Kind::DestroySubtree: code = opcode::DESTROY_SUBTREE; break;
            case PatchOp::Kind::BindHandler: code = opcode::BIND_HANDLER; break;
            case PatchOp::Kind::UnbindHandler: code = opcode::UNBIND_HANDLER; break;
        }
        write_u8(out, code);
        size_t len_pos = out.size();
        write_u16(out, 0);
        size_t start = out.size();

        switch (op.kind) {
            case PatchOp::Kind::CreateNode:
                write_u32(out, op.node_id);
                write_u16(out, op.node_kind_val);
                write_u32(out, op.parent_id);
                write_u32(out, op.index);
                break;
            case PatchOp::Kind::PatchProps:
                write_u32(out, op.node_id);
                write_u16(out, static_cast<uint16_t>(op.props.size()));
                for (const auto& p : op.props) {
                    encode_tlv_entry(out, p, &str_map, &strings);
                }
                break;
            case PatchOp::Kind::SetText: {
                uint32_t idx = intern_string(op.text, str_map, strings);
                write_u32(out, op.node_id);
                write_u32(out, idx);
                write_u32(out, op.expected_revision);
                break;
            }
            case PatchOp::Kind::ReorderChildren:
                write_u32(out, op.parent_id);
                write_u32(out, static_cast<uint32_t>(op.child_ids.size()));
                for (uint32_t cid : op.child_ids) write_u32(out, cid);
                break;
            case PatchOp::Kind::MoveNode:
                write_u32(out, op.node_id);
                write_u32(out, op.parent_id);
                write_u32(out, op.index);
                break;
            case PatchOp::Kind::DestroySubtree:
                write_u32(out, op.node_id);
                break;
            case PatchOp::Kind::BindHandler:
                write_u32(out, op.node_id);
                write_u16(out, op.event_kind);
                write_u32(out, op.handler_id);
                break;
            case PatchOp::Kind::UnbindHandler:
                write_u32(out, op.node_id);
                write_u16(out, op.event_kind);
                break;
        }
        patch_u16(out, len_pos, static_cast<uint16_t>(out.size() - start));
    }

    patch_u32(out, str_off_pos, static_cast<uint32_t>(out.size()));
    if (!strings.empty()) {
        patch_u16(out, flags_pos, FLAG_HAS_STRING_TABLE);
        write_u32(out, static_cast<uint32_t>(strings.size()));
        for (const auto& s : strings) {
            write_u32(out, static_cast<uint32_t>(s.size()));
            out.insert(out.end(), s.begin(), s.end());
        }
    }
    return out;
}

std::vector<uint8_t> encode_control_message(const ControlMessage& msg) {
    std::vector<uint8_t> out;
    out.reserve(64);
    write_u32(out, CONTROL_MAGIC);

    switch (msg.kind) {
        case ControlMessage::Kind::UiEvent:
            write_u8(out, control_msg::UI_EVENT);
            write_u32(out, msg.handler_id);
            write_u32(out, msg.node_id);
            write_u16(out, msg.event_kind);
            write_u32(out, msg.event_seq);
            write_u64(out, msg.user_gesture_token);
            write_u16(out, static_cast<uint16_t>(msg.fields.size()));
            for (const auto& f : msg.fields) {
                encode_tlv_entry(out, f, nullptr, nullptr);
            }
            break;
        case ControlMessage::Kind::HostUpdate:
            write_u8(out, control_msg::HOST_UPDATE);
            write_u8(out, msg.viewport_class);
            write_f32(out, msg.width_dp);
            write_f32(out, msg.height_dp);
            write_f32(out, msg.safe_top);
            write_f32(out, msg.safe_right);
            write_f32(out, msg.safe_bottom);
            write_f32(out, msg.safe_left);
            write_u8(out, msg.theme_token_set);
            write_u8(out, msg.dir);
            write_u8(out, msg.visibility_state);
            write_u16(out, static_cast<uint16_t>(msg.locale.size()));
            out.insert(out.end(), msg.locale.begin(), msg.locale.end());
            break;
        case ControlMessage::Kind::AckCommit:
            write_u8(out, control_msg::ACK_COMMIT);
            write_u32(out, msg.commit_seq);
            write_u8(out, msg.granted_credits);
            write_u32(out, msg.apply_duration_us);
            break;
        case ControlMessage::Kind::CapCall:
            write_u8(out, control_msg::CAP_CALL);
            write_u32(out, msg.req_id);
            write_u16(out, msg.cap_id);
            write_u16(out, msg.method_id);
            write_u64(out, msg.user_gesture_token);
            write_u32(out, static_cast<uint32_t>(msg.payload.size()));
            out.insert(out.end(), msg.payload.begin(), msg.payload.end());
            break;
        case ControlMessage::Kind::CapResult:
            write_u8(out, control_msg::CAP_RESULT);
            write_u32(out, msg.req_id);
            write_u16(out, msg.status);
            write_u32(out, static_cast<uint32_t>(msg.payload.size()));
            out.insert(out.end(), msg.payload.begin(), msg.payload.end());
            break;
        case ControlMessage::Kind::CapStreamChunk:
            write_u8(out, control_msg::CAP_STREAM_CHUNK);
            write_u32(out, msg.req_id);
            write_u32(out, msg.seq);
            write_u8(out, msg.is_final ? 1 : 0);
            write_u32(out, static_cast<uint32_t>(msg.payload.size()));
            out.insert(out.end(), msg.payload.begin(), msg.payload.end());
            break;
        case ControlMessage::Kind::CapCancel:
            write_u8(out, control_msg::CAP_CANCEL);
            write_u32(out, msg.req_id);
            break;
        case ControlMessage::Kind::SurfaceFrameTick:
            write_u8(out, control_msg::SURFACE_FRAME_TICK);
            write_u32(out, msg.node_id);
            write_u32(out, msg.frame_seq);
            write_f64(out, msg.timestamp_ms);
            write_f32(out, msg.width_dp);
            write_f32(out, msg.height_dp);
            break;
    }
    return out;
}

ControlMessage decode_control_message(const uint8_t* bytes, size_t len) {
    ByteReader r(bytes, len);
    if (r.read_u32() != CONTROL_MAGIC) {
        throw WireError("Invalid control magic");
    }
    uint8_t msg_type = r.read_u8();
    ControlMessage msg;

    switch (msg_type) {
        case control_msg::UI_EVENT: {
            uint32_t hid = r.read_u32();
            uint32_t nid = r.read_u32();
            uint16_t ek = r.read_u16();
            uint32_t es = r.read_u32();
            uint64_t tok = r.read_u64();
            uint16_t cnt = r.read_u16();
            auto fields = decode_tlv_list(r, cnt, {});
            msg = ControlMessage::ui_event(hid, nid, ek, es, tok, std::move(fields));
            break;
        }
        case control_msg::HOST_UPDATE: {
            uint8_t vc = r.read_u8();
            float wd = r.read_f32(), hd = r.read_f32();
            float st = r.read_f32(), sr = r.read_f32(), sb = r.read_f32(), sl = r.read_f32();
            uint8_t th = r.read_u8(), dir = r.read_u8(), vis = r.read_u8();
            uint16_t llen = r.read_u16();
            std::string loc = r.read_utf8(llen);
            msg = ControlMessage::host_update(vc, wd, hd, st, sr, sb, sl, th, dir, vis, std::move(loc));
            break;
        }
        case control_msg::ACK_COMMIT: {
            uint32_t cs = r.read_u32();
            uint8_t gc = r.read_u8();
            uint32_t ad = r.read_u32();
            msg = ControlMessage::ack_commit(cs, gc, ad);
            break;
        }
        case control_msg::CAP_CALL: {
            uint32_t rid = r.read_u32();
            uint16_t cid = r.read_u16();
            uint16_t mid = r.read_u16();
            uint64_t tok = r.read_u64();
            uint32_t plen = r.read_u32();
            std::string pay = r.read_utf8(plen);
            msg = ControlMessage::cap_call(rid, cid, mid, tok, std::move(pay));
            break;
        }
        case control_msg::CAP_RESULT: {
            uint32_t rid = r.read_u32();
            uint16_t st = r.read_u16();
            uint32_t plen = r.read_u32();
            std::string pay = r.read_utf8(plen);
            msg = ControlMessage::cap_result(rid, st, std::move(pay));
            break;
        }
        case control_msg::CAP_STREAM_CHUNK: {
            uint32_t rid = r.read_u32();
            uint32_t seq = r.read_u32();
            bool fin = r.read_u8() != 0;
            uint32_t plen = r.read_u32();
            std::string pay = r.read_utf8(plen);
            msg = ControlMessage::cap_stream_chunk(rid, seq, fin, std::move(pay));
            break;
        }
        case control_msg::CAP_CANCEL:
            msg = ControlMessage::cap_cancel(r.read_u32());
            break;
        case control_msg::SURFACE_FRAME_TICK: {
            uint32_t nid = r.read_u32();
            uint32_t fseq = r.read_u32();
            double ts = r.read_f64();
            float wd = r.read_f32(), hd = r.read_f32();
            msg = ControlMessage::surface_frame_tick(nid, fseq, ts, wd, hd);
            break;
        }
        default:
            throw WireError("Unknown control msg");
    }

    if (r.remaining() != 0) {
        throw WireError("Trailing bytes in control message");
    }
    return msg;
}

HostTree::HostTree(WireLimits lim) : limits(lim) {
    HostNode root;
    root.id = 0;
    root.kind = node_kind::ROOT;
    nodes_.emplace(0, std::move(root));
}

const HostNode* HostTree::get_node(uint32_t id) const {
    auto it = nodes_.find(id);
    return it == nodes_.end() ? nullptr : &it->second;
}

void HostTree::set_input_state(uint32_t node_id, std::string text, uint32_t revision, bool ime_composing) {
    auto it = nodes_.find(node_id);
    if (it != nodes_.end() && it->second.kind == node_kind::INPUT) {
        it->second.text = std::move(text);
        it->second.input_revision = revision;
        it->second.ime_composing = ime_composing;
    }
}

CommitDiff HostTree::apply_commit_bytes(const uint8_t* bytes, size_t len) {
    if (quarantined_) {
        throw HostValidationError("HostTree quarantined after repeated invalid commits");
    }
    try {
        CommitDiff diff = try_apply_commit(bytes, len);
        consecutive_failures_ = 0;
        return diff;
    } catch (...) {
        ++consecutive_failures_;
        if (consecutive_failures_ >= 3) {
            quarantined_ = true;
        }
        throw;
    }
}

CommitDiff HostTree::try_apply_commit(const uint8_t* bytes, size_t len) {
    CommitPacket packet = decode_commit(bytes, len, limits);
    if (packet.commit_seq != last_commit_seq_ + 1) {
        throw HostValidationError("Unexpected commit_seq");
    }

    auto staged = nodes_;
    size_t handler_count = 0;
    size_t video_tile_count = 0;
    for (const auto& kv : staged) {
        handler_count += kv.second.handlers.size();
        if (kv.second.kind == node_kind::VIDEO_TILE) {
            ++video_tile_count;
        }
    }

    CommitDiff diff;
    for (const auto& op : packet.ops) {
        switch (op.kind) {
            case PatchOp::Kind::CreateNode: {
                if (op.node_id == 0) throw HostValidationError("Cannot create root node 0");
                if (staged.count(op.node_id) > 0) throw HostValidationError("Duplicate node_id");
                if (op.node_kind_val < node_kind::COLUMN || op.node_kind_val > node_kind::VIDEO_TILE) {
                    throw HostValidationError("Unknown node kind");
                }
                if (staged.size() >= limits.max_nodes) {
                    throw HostValidationError("max_nodes limit exceeded");
                }
                if (op.node_kind_val == node_kind::VIDEO_TILE) {
                    if (video_tile_count >= limits.max_video_tiles) {
                        throw HostValidationError("max_video_tiles limit exceeded");
                    }
                    ++video_tile_count;
                }
                size_t parent_depth = depth_of(staged, op.parent_id, limits.max_tree_depth);
                if (parent_depth + 1 > limits.max_tree_depth) {
                    throw HostValidationError("max_tree_depth exceeded");
                }
                auto pit = staged.find(op.parent_id);
                if (pit == staged.end()) throw HostValidationError("Missing parent");
                size_t idx = op.index;
                if (idx > pit->second.children.size()) {
                    throw HostValidationError("CREATE_NODE index out of bounds");
                }
                pit->second.children.insert(pit->second.children.begin() + static_cast<ptrdiff_t>(idx), op.node_id);
                HostNode n;
                n.id = op.node_id;
                n.kind = op.node_kind_val;
                n.parent_id = op.parent_id;
                staged.emplace(op.node_id, std::move(n));
                diff.created.push_back(op.node_id);
                break;
            }
            case PatchOp::Kind::PatchProps: {
                auto nit = staged.find(op.node_id);
                if (nit == staged.end()) throw HostValidationError("PATCH_PROPS missing node");
                for (const auto& tlv : op.props) {
                    validate_tlv(tlv);
                    if (!prop_id::is_known(tlv.prop_id)) continue;
                    if (tlv.value.kind == TlvValue::Kind::Unset) {
                        nit->second.props.erase(tlv.prop_id);
                    } else {
                        nit->second.props[tlv.prop_id] = tlv;
                    }
                }
                diff.updated_props.push_back(op.node_id);
                break;
            }
            case PatchOp::Kind::SetText: {
                auto nit = staged.find(op.node_id);
                if (nit == staged.end()) throw HostValidationError("SET_TEXT missing node");
                if (nit->second.kind == node_kind::INPUT &&
                    (nit->second.ime_composing || nit->second.input_revision != op.expected_revision)) {
                    continue;
                }
                nit->second.text = op.text;
                diff.updated_text.push_back(op.node_id);
                break;
            }
            case PatchOp::Kind::ReorderChildren: {
                auto pit = staged.find(op.parent_id);
                if (pit == staged.end()) throw HostValidationError("REORDER missing parent");
                if (op.child_ids.size() != pit->second.children.size()) {
                    throw HostValidationError("REORDER_CHILDREN length mismatch");
                }
                std::unordered_set<uint32_t> existing(pit->second.children.begin(), pit->second.children.end());
                std::unordered_set<uint32_t> seen;
                seen.reserve(op.child_ids.size());
                for (uint32_t cid : op.child_ids) {
                    if (existing.count(cid) == 0 || !seen.insert(cid).second) {
                        throw HostValidationError("REORDER_CHILDREN must be an exact permutation");
                    }
                }
                pit->second.children = op.child_ids;
                diff.reordered_parents.push_back(op.parent_id);
                break;
            }
            case PatchOp::Kind::MoveNode: {
                if (op.node_id == 0) throw HostValidationError("Cannot move root 0");
                auto nit = staged.find(op.node_id);
                if (nit == staged.end() || !nit->second.parent_id.has_value()) {
                    throw HostValidationError("MOVE_NODE missing node");
                }
                uint32_t old_parent_id = *nit->second.parent_id;
                if (staged.count(op.parent_id) == 0) {
                    throw HostValidationError("MOVE_NODE missing new_parent");
                }
                std::optional<uint32_t> walk = op.parent_id;
                while (walk.has_value()) {
                    if (*walk == op.node_id) {
                        throw HostValidationError("MOVE_NODE cycle detected");
                    }
                    auto wit = staged.find(*walk);
                    walk = (wit != staged.end()) ? wit->second.parent_id : std::nullopt;
                }
                auto opit = staged.find(old_parent_id);
                if (opit != staged.end()) {
                    auto& c = opit->second.children;
                    c.erase(std::remove(c.begin(), c.end(), op.node_id), c.end());
                }
                auto npit = staged.find(op.parent_id);
                size_t idx = op.index;
                if (idx > npit->second.children.size()) {
                    throw HostValidationError("MOVE_NODE index out of bounds");
                }
                npit->second.children.insert(npit->second.children.begin() + static_cast<ptrdiff_t>(idx), op.node_id);
                staged.at(op.node_id).parent_id = op.parent_id;
                size_t new_depth = depth_of(staged, op.node_id, limits.max_tree_depth);
                validate_subtree_depths(staged, op.node_id, new_depth, limits.max_tree_depth);
                diff.moved.push_back(MovedNode{op.node_id, old_parent_id, op.parent_id});
                break;
            }
            case PatchOp::Kind::DestroySubtree: {
                if (op.node_id == 0) throw HostValidationError("Cannot destroy root node 0");
                auto nit = staged.find(op.node_id);
                if (nit == staged.end()) throw HostValidationError("DESTROY_SUBTREE missing node");
                if (nit->second.parent_id.has_value()) {
                    auto pit = staged.find(*nit->second.parent_id);
                    if (pit != staged.end()) {
                        auto& c = pit->second.children;
                        c.erase(std::remove(c.begin(), c.end(), op.node_id), c.end());
                    }
                }
                std::vector<uint32_t> stack{op.node_id};
                while (!stack.empty()) {
                    uint32_t cur_id = stack.back();
                    stack.pop_back();
                    auto cit = staged.find(cur_id);
                    if (cit != staged.end()) {
                        handler_count -= std::min(handler_count, cit->second.handlers.size());
                        if (cit->second.kind == node_kind::VIDEO_TILE && video_tile_count > 0) {
                            --video_tile_count;
                        }
                        for (uint32_t child_id : cit->second.children) {
                            stack.push_back(child_id);
                        }
                        staged.erase(cit);
                        diff.destroyed.push_back(cur_id);
                    }
                }
                break;
            }
            case PatchOp::Kind::BindHandler: {
                auto nit = staged.find(op.node_id);
                if (nit == staged.end()) throw HostValidationError("BIND_HANDLER missing node");
                if (nit->second.handlers.count(op.event_kind) == 0) {
                    if (handler_count >= limits.max_handlers) {
                        throw HostValidationError("max_handlers limit exceeded");
                    }
                    ++handler_count;
                }
                nit->second.handlers[op.event_kind] = op.handler_id;
                break;
            }
            case PatchOp::Kind::UnbindHandler: {
                auto nit = staged.find(op.node_id);
                if (nit == staged.end()) throw HostValidationError("UNBIND_HANDLER missing node");
                if (nit->second.handlers.erase(op.event_kind) > 0 && handler_count > 0) {
                    --handler_count;
                }
                break;
            }
        }
    }

    nodes_ = std::move(staged);
    last_commit_seq_ = packet.commit_seq;
    return diff;
}

// Surface2D

Surface2dCommand Surface2dCommand::clear(uint32_t color_rgba) {
    Surface2dCommand c;
    c.kind = Kind::Clear;
    c.color_rgba = color_rgba;
    return c;
}
Surface2dCommand Surface2dCommand::save() {
    Surface2dCommand c;
    c.kind = Kind::Save;
    return c;
}
Surface2dCommand Surface2dCommand::restore() {
    Surface2dCommand c;
    c.kind = Kind::Restore;
    return c;
}
Surface2dCommand Surface2dCommand::transform(float a, float b, float c, float d, float tx, float ty) {
    Surface2dCommand cmd;
    cmd.kind = Kind::Transform;
    cmd.a = a; cmd.b = b; cmd.c = c; cmd.d = d; cmd.tx = tx; cmd.ty = ty;
    return cmd;
}
Surface2dCommand Surface2dCommand::clip_rect(float x, float y, float w, float h) {
    Surface2dCommand c;
    c.kind = Kind::ClipRect;
    c.x = x; c.y = y; c.w = w; c.h = h;
    return c;
}
Surface2dCommand Surface2dCommand::fill_rect(float x, float y, float w, float h, float radius, uint32_t color_rgba) {
    Surface2dCommand c;
    c.kind = Kind::FillRect;
    c.x = x; c.y = y; c.w = w; c.h = h; c.radius = radius; c.color_rgba = color_rgba;
    return c;
}
Surface2dCommand Surface2dCommand::stroke_path(
    float stroke_width, uint8_t cap_join, uint32_t color_rgba,
    std::vector<uint8_t> verbs, std::vector<float> points) {
    Surface2dCommand c;
    c.kind = Kind::StrokePath;
    c.stroke_width = stroke_width;
    c.cap_join = cap_join;
    c.color_rgba = color_rgba;
    c.verbs = std::move(verbs);
    c.points = std::move(points);
    return c;
}
Surface2dCommand Surface2dCommand::draw_text(float x, float y, float size_dp, uint32_t color_rgba, std::string text) {
    Surface2dCommand c;
    c.kind = Kind::DrawText;
    c.x = x; c.y = y; c.size_dp = size_dp; c.color_rgba = color_rgba; c.text = std::move(text);
    return c;
}
Surface2dCommand Surface2dCommand::blit_asset(
    uint16_t asset_id, float sx, float sy, float sw, float sh,
    float dx, float dy, float dw, float dh, float alpha) {
    Surface2dCommand c;
    c.kind = Kind::BlitAsset;
    c.asset_id = asset_id;
    c.sx = sx; c.sy = sy; c.sw = sw; c.sh = sh;
    c.dx = dx; c.dy = dy; c.dw = dw; c.dh = dh; c.alpha = alpha;
    return c;
}

bool Surface2dCommand::operator==(const Surface2dCommand& o) const {
    if (kind != o.kind) return false;
    switch (kind) {
        case Kind::Clear: return color_rgba == o.color_rgba;
        case Kind::Save:
        case Kind::Restore: return true;
        case Kind::Transform: return a == o.a && b == o.b && c == o.c && d == o.d && tx == o.tx && ty == o.ty;
        case Kind::ClipRect: return x == o.x && y == o.y && w == o.w && h == o.h;
        case Kind::FillRect: return x == o.x && y == o.y && w == o.w && h == o.h && radius == o.radius && color_rgba == o.color_rgba;
        case Kind::StrokePath:
            return stroke_width == o.stroke_width && cap_join == o.cap_join && color_rgba == o.color_rgba &&
                   verbs == o.verbs && points == o.points;
        case Kind::DrawText:
            return x == o.x && y == o.y && size_dp == o.size_dp && color_rgba == o.color_rgba && text == o.text;
        case Kind::BlitAsset:
            return asset_id == o.asset_id && sx == o.sx && sy == o.sy && sw == o.sw && sh == o.sh &&
                   dx == o.dx && dy == o.dy && dw == o.dw && dh == o.dh && alpha == o.alpha;
    }
    return false;
}

static void check_finite_floats(std::initializer_list<float> vals, const char* ctx) {
    for (float v : vals) {
        if (!std::isfinite(v)) {
            throw WireError(std::string("Non-finite float in surface2d ") + ctx);
        }
    }
}

void validate_surface2d_commands(const std::vector<Surface2dCommand>& commands) {
    if (commands.size() > MAX_SURFACE2D_COMMANDS) {
        throw WireError("surface2d command count exceeds MAX_SURFACE2D_COMMANDS");
    }
    size_t stack_depth = 0;
    for (const auto& cmd : commands) {
        switch (cmd.kind) {
            case Surface2dCommand::Kind::Clear:
                break;
            case Surface2dCommand::Kind::Save:
                ++stack_depth;
                if (stack_depth > MAX_SURFACE2D_STACK_DEPTH) {
                    throw WireError("surface2d stack depth exceeds MAX_SURFACE2D_STACK_DEPTH");
                }
                break;
            case Surface2dCommand::Kind::Restore:
                if (stack_depth == 0) {
                    throw WireError("surface2d RESTORE underflow");
                }
                --stack_depth;
                break;
            case Surface2dCommand::Kind::Transform:
                check_finite_floats({cmd.a, cmd.b, cmd.c, cmd.d, cmd.tx, cmd.ty}, "Transform");
                break;
            case Surface2dCommand::Kind::ClipRect:
                check_finite_floats({cmd.x, cmd.y, cmd.w, cmd.h}, "ClipRect");
                if (cmd.w < 0.0f || cmd.h < 0.0f) {
                    throw WireError("surface2d ClipRect negative dimension");
                }
                break;
            case Surface2dCommand::Kind::FillRect:
                check_finite_floats({cmd.x, cmd.y, cmd.w, cmd.h, cmd.radius}, "FillRect");
                if (cmd.w < 0.0f || cmd.h < 0.0f || cmd.radius < 0.0f) {
                    throw WireError("surface2d FillRect negative dimension");
                }
                break;
            case Surface2dCommand::Kind::StrokePath:
                check_finite_floats({cmd.stroke_width}, "StrokePath");
                for (float p : cmd.points) {
                    if (!std::isfinite(p)) throw WireError("Non-finite float in StrokePath points");
                }
                if (cmd.stroke_width < 0.0f || (cmd.points.size() % 2 != 0)) {
                    throw WireError("Invalid surface2d StrokePath geometry");
                }
                {
                    size_t need_coords = 0;
                    for (uint8_t v : cmd.verbs) {
                        switch (v) {
                            case path_verb::MOVE_TO:
                            case path_verb::LINE_TO:
                                need_coords += 2;
                                break;
                            case path_verb::QUAD_TO:
                                need_coords += 4;
                                break;
                            case path_verb::CUBIC_TO:
                                need_coords += 6;
                                break;
                            case path_verb::CLOSE:
                                break;
                            default:
                                throw WireError("Unknown surface2d StrokePath verb");
                        }
                    }
                    if (need_coords != cmd.points.size()) {
                        throw WireError("surface2d StrokePath coordinate count mismatch");
                    }
                }
                break;
            case Surface2dCommand::Kind::DrawText:
                check_finite_floats({cmd.x, cmd.y, cmd.size_dp}, "DrawText");
                if (cmd.size_dp <= 0.0f) {
                    throw WireError("surface2d DrawText size_dp must be > 0");
                }
                break;
            case Surface2dCommand::Kind::BlitAsset:
                check_finite_floats({cmd.sx, cmd.sy, cmd.sw, cmd.sh, cmd.dx, cmd.dy, cmd.dw, cmd.dh, cmd.alpha}, "BlitAsset");
                if (cmd.sw < 0.0f || cmd.sh < 0.0f || cmd.dw < 0.0f || cmd.dh < 0.0f) {
                    throw WireError("surface2d BlitAsset negative rect");
                }
                break;
        }
    }
    if (stack_depth != 0) {
        throw WireError("Unbalanced surface2d SAVE without RESTORE");
    }
}

std::vector<uint8_t> encode_surface2d_frame(const Surface2dFrame& frame) {
    validate_surface2d_commands(frame.commands);
    std::vector<std::string> strings;
    std::unordered_map<std::string, uint32_t> str_map;
    std::vector<uint8_t> out;
    out.reserve(256);

    write_u32(out, SURFACE2D_MAGIC);
    write_u16(out, PROTOCOL_VERSION);
    size_t flags_pos = out.size();
    write_u16(out, 0);
    write_u32(out, frame.node_id);
    write_u32(out, frame.frame_seq);
    write_u32(out, static_cast<uint32_t>(frame.commands.size()));
    size_t str_off_pos = out.size();
    write_u32(out, 0);

    for (const auto& cmd : frame.commands) {
        switch (cmd.kind) {
            case Surface2dCommand::Kind::Clear:
                write_u8(out, surface2d_op::CLEAR);
                write_u32(out, cmd.color_rgba);
                break;
            case Surface2dCommand::Kind::Save:
                write_u8(out, surface2d_op::SAVE);
                break;
            case Surface2dCommand::Kind::Restore:
                write_u8(out, surface2d_op::RESTORE);
                break;
            case Surface2dCommand::Kind::Transform:
                write_u8(out, surface2d_op::TRANSFORM);
                write_f32(out, cmd.a); write_f32(out, cmd.b); write_f32(out, cmd.c);
                write_f32(out, cmd.d); write_f32(out, cmd.tx); write_f32(out, cmd.ty);
                break;
            case Surface2dCommand::Kind::ClipRect:
                write_u8(out, surface2d_op::CLIP_RECT);
                write_f32(out, cmd.x); write_f32(out, cmd.y); write_f32(out, cmd.w); write_f32(out, cmd.h);
                break;
            case Surface2dCommand::Kind::FillRect:
                write_u8(out, surface2d_op::FILL_RECT);
                write_f32(out, cmd.x); write_f32(out, cmd.y); write_f32(out, cmd.w);
                write_f32(out, cmd.h); write_f32(out, cmd.radius);
                write_u32(out, cmd.color_rgba);
                break;
            case Surface2dCommand::Kind::StrokePath:
                write_u8(out, surface2d_op::STROKE_PATH);
                write_f32(out, cmd.stroke_width);
                write_u8(out, cmd.cap_join);
                write_u32(out, cmd.color_rgba);
                write_u16(out, static_cast<uint16_t>(cmd.verbs.size()));
                out.insert(out.end(), cmd.verbs.begin(), cmd.verbs.end());
                write_u16(out, static_cast<uint16_t>(cmd.points.size()));
                for (float p : cmd.points) write_f32(out, p);
                break;
            case Surface2dCommand::Kind::DrawText: {
                uint32_t idx = intern_string(cmd.text, str_map, strings);
                write_u8(out, surface2d_op::DRAW_TEXT);
                write_f32(out, cmd.x);
                write_f32(out, cmd.y);
                write_f32(out, cmd.size_dp);
                write_u32(out, cmd.color_rgba);
                write_u32(out, idx);
                break;
            }
            case Surface2dCommand::Kind::BlitAsset:
                write_u8(out, surface2d_op::BLIT_ASSET);
                write_u16(out, cmd.asset_id);
                write_f32(out, cmd.sx); write_f32(out, cmd.sy); write_f32(out, cmd.sw); write_f32(out, cmd.sh);
                write_f32(out, cmd.dx); write_f32(out, cmd.dy); write_f32(out, cmd.dw); write_f32(out, cmd.dh);
                write_f32(out, cmd.alpha);
                break;
        }
    }

    patch_u32(out, str_off_pos, static_cast<uint32_t>(out.size()));
    if (!strings.empty()) {
        patch_u16(out, flags_pos, FLAG_HAS_STRING_TABLE);
        write_u32(out, static_cast<uint32_t>(strings.size()));
        for (const auto& s : strings) {
            write_u32(out, static_cast<uint32_t>(s.size()));
            out.insert(out.end(), s.begin(), s.end());
        }
    }
    if (out.size() > MAX_SURFACE2D_BYTES) {
        throw WireError("surface2d frame exceeds byte limit");
    }
    return out;
}

Surface2dFrame decode_surface2d_frame(const uint8_t* bytes, size_t len) {
    if (len < SURFACE2D_HEADER_SIZE || len > MAX_SURFACE2D_BYTES) {
        throw WireError("Invalid surface2d frame size");
    }
    ByteReader r(bytes, len);
    if (r.read_u32() != SURFACE2D_MAGIC || r.read_u16() != PROTOCOL_VERSION) {
        throw WireError("Invalid surface2d header");
    }
    uint16_t flags = r.read_u16();
    uint32_t node_id = r.read_u32();
    uint32_t frame_seq = r.read_u32();
    uint32_t cmd_count = r.read_u32();
    uint32_t str_offset = r.read_u32();

    if (cmd_count > MAX_SURFACE2D_COMMANDS || str_offset < SURFACE2D_HEADER_SIZE || str_offset > len) {
        throw WireError("Invalid surface2d header offsets/count");
    }

    std::vector<std::string> strings;
    if ((flags & FLAG_HAS_STRING_TABLE) != 0) {
        ByteReader sr(bytes + str_offset, len - str_offset);
        uint32_t scount = sr.read_u32();
        for (uint32_t i = 0; i < scount; ++i) {
            uint32_t slen = sr.read_u32();
            strings.push_back(sr.read_utf8(slen));
        }
        if (sr.remaining() != 0) {
            throw WireError("Trailing bytes in surface2d string table");
        }
    } else if (str_offset != len) {
        throw WireError("Unexpected bytes without surface2d string table");
    }

    ByteReader cr(bytes + SURFACE2D_HEADER_SIZE, str_offset - SURFACE2D_HEADER_SIZE);
    std::vector<Surface2dCommand> commands;
    commands.reserve(cmd_count);

    for (uint32_t i = 0; i < cmd_count; ++i) {
        if (cr.remaining() == 0) throw WireError("Truncated surface2d commands");
        uint8_t op = cr.read_u8();
        switch (op) {
            case surface2d_op::CLEAR:
                commands.push_back(Surface2dCommand::clear(cr.read_u32()));
                break;
            case surface2d_op::SAVE:
                commands.push_back(Surface2dCommand::save());
                break;
            case surface2d_op::RESTORE:
                commands.push_back(Surface2dCommand::restore());
                break;
            case surface2d_op::TRANSFORM: {
                float a = cr.read_f32(), b = cr.read_f32(), c = cr.read_f32(),
                      d = cr.read_f32(), tx = cr.read_f32(), ty = cr.read_f32();
                commands.push_back(Surface2dCommand::transform(a, b, c, d, tx, ty));
                break;
            }
            case surface2d_op::CLIP_RECT: {
                float x = cr.read_f32(), y = cr.read_f32(), w = cr.read_f32(), h = cr.read_f32();
                commands.push_back(Surface2dCommand::clip_rect(x, y, w, h));
                break;
            }
            case surface2d_op::FILL_RECT: {
                float x = cr.read_f32(), y = cr.read_f32(), w = cr.read_f32(),
                      h = cr.read_f32(), rad = cr.read_f32();
                uint32_t rgba = cr.read_u32();
                commands.push_back(Surface2dCommand::fill_rect(x, y, w, h, rad, rgba));
                break;
            }
            case surface2d_op::STROKE_PATH: {
                float sw = cr.read_f32();
                uint8_t cj = cr.read_u8();
                uint32_t rgba = cr.read_u32();
                uint16_t vc = cr.read_u16();
                const uint8_t* vp = cr.read_slice(vc);
                std::vector<uint8_t> verbs(vp, vp + vc);
                uint16_t pc = cr.read_u16();
                std::vector<float> points;
                points.reserve(pc);
                for (uint16_t j = 0; j < pc; ++j) points.push_back(cr.read_f32());
                commands.push_back(Surface2dCommand::stroke_path(sw, cj, rgba, std::move(verbs), std::move(points)));
                break;
            }
            case surface2d_op::DRAW_TEXT: {
                float x = cr.read_f32(), y = cr.read_f32(), sdp = cr.read_f32();
                uint32_t rgba = cr.read_u32();
                uint32_t sref = cr.read_u32();
                if (sref >= strings.size()) throw WireError("surface2d string ref OOB");
                commands.push_back(Surface2dCommand::draw_text(x, y, sdp, rgba, strings[sref]));
                break;
            }
            case surface2d_op::BLIT_ASSET: {
                uint16_t aid = cr.read_u16();
                float sx = cr.read_f32(), sy = cr.read_f32(), sw = cr.read_f32(), sh = cr.read_f32(),
                      dx = cr.read_f32(), dy = cr.read_f32(), dw = cr.read_f32(), dh = cr.read_f32(),
                      alpha = cr.read_f32();
                commands.push_back(Surface2dCommand::blit_asset(aid, sx, sy, sw, sh, dx, dy, dw, dh, alpha));
                break;
            }
            default:
                throw WireError("Unknown surface2d op");
        }
    }

    if (cr.remaining() != 0) {
        throw WireError("Unconsumed bytes in surface2d command buffer");
    }
    validate_surface2d_commands(commands);
    return Surface2dFrame{node_id, frame_seq, std::move(commands)};
}

JsonValue surface2d_frame_to_json(const Surface2dFrame& frame) {
    JsonValue obj = JsonValue::object();
    obj.set("node_id", JsonValue(frame.node_id));
    obj.set("frame_seq", JsonValue(frame.frame_seq));
    JsonValue arr = JsonValue::array();
    for (const auto& cmd : frame.commands) {
        JsonValue co = JsonValue::object();
        switch (cmd.kind) {
            case Surface2dCommand::Kind::Clear:
                co.set("op", JsonValue("Clear"));
                co.set("color_rgba", JsonValue(cmd.color_rgba));
                break;
            case Surface2dCommand::Kind::Save:
                co.set("op", JsonValue("Save"));
                break;
            case Surface2dCommand::Kind::Restore:
                co.set("op", JsonValue("Restore"));
                break;
            case Surface2dCommand::Kind::Transform:
                co.set("op", JsonValue("Transform"));
                co.set("a", JsonValue(static_cast<double>(cmd.a)));
                co.set("b", JsonValue(static_cast<double>(cmd.b)));
                co.set("c", JsonValue(static_cast<double>(cmd.c)));
                co.set("d", JsonValue(static_cast<double>(cmd.d)));
                co.set("tx", JsonValue(static_cast<double>(cmd.tx)));
                co.set("ty", JsonValue(static_cast<double>(cmd.ty)));
                break;
            case Surface2dCommand::Kind::ClipRect:
                co.set("op", JsonValue("ClipRect"));
                co.set("x", JsonValue(static_cast<double>(cmd.x)));
                co.set("y", JsonValue(static_cast<double>(cmd.y)));
                co.set("w", JsonValue(static_cast<double>(cmd.w)));
                co.set("h", JsonValue(static_cast<double>(cmd.h)));
                break;
            case Surface2dCommand::Kind::FillRect:
                co.set("op", JsonValue("FillRect"));
                co.set("x", JsonValue(static_cast<double>(cmd.x)));
                co.set("y", JsonValue(static_cast<double>(cmd.y)));
                co.set("w", JsonValue(static_cast<double>(cmd.w)));
                co.set("h", JsonValue(static_cast<double>(cmd.h)));
                co.set("radius", JsonValue(static_cast<double>(cmd.radius)));
                co.set("color_rgba", JsonValue(cmd.color_rgba));
                break;
            case Surface2dCommand::Kind::StrokePath: {
                co.set("op", JsonValue("StrokePath"));
                co.set("stroke_width", JsonValue(static_cast<double>(cmd.stroke_width)));
                co.set("cap_join", JsonValue(static_cast<uint32_t>(cmd.cap_join)));
                co.set("color_rgba", JsonValue(cmd.color_rgba));
                JsonValue va = JsonValue::array();
                for (uint8_t v : cmd.verbs) va.push_back(JsonValue(static_cast<uint32_t>(v)));
                co.set("verbs", std::move(va));
                JsonValue pa = JsonValue::array();
                for (float p : cmd.points) pa.push_back(JsonValue(static_cast<double>(p)));
                co.set("points", std::move(pa));
                break;
            }
            case Surface2dCommand::Kind::DrawText:
                co.set("op", JsonValue("DrawText"));
                co.set("x", JsonValue(static_cast<double>(cmd.x)));
                co.set("y", JsonValue(static_cast<double>(cmd.y)));
                co.set("size_dp", JsonValue(static_cast<double>(cmd.size_dp)));
                co.set("color_rgba", JsonValue(cmd.color_rgba));
                co.set("text", JsonValue(cmd.text));
                break;
            case Surface2dCommand::Kind::BlitAsset:
                co.set("op", JsonValue("BlitAsset"));
                co.set("asset_id", JsonValue(static_cast<uint32_t>(cmd.asset_id)));
                co.set("sx", JsonValue(static_cast<double>(cmd.sx)));
                co.set("sy", JsonValue(static_cast<double>(cmd.sy)));
                co.set("sw", JsonValue(static_cast<double>(cmd.sw)));
                co.set("sh", JsonValue(static_cast<double>(cmd.sh)));
                co.set("dx", JsonValue(static_cast<double>(cmd.dx)));
                co.set("dy", JsonValue(static_cast<double>(cmd.dy)));
                co.set("dw", JsonValue(static_cast<double>(cmd.dw)));
                co.set("dh", JsonValue(static_cast<double>(cmd.dh)));
                co.set("alpha", JsonValue(static_cast<double>(cmd.alpha)));
                break;
        }
        arr.push_back(std::move(co));
    }
    obj.set("commands", std::move(arr));
    return obj;
}

}  // namespace mezon::capp
