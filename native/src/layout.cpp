#include "layout.hpp"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstring>

namespace mezon::capp {

namespace {

size_t utf8_char_count(const std::string& s) {
    size_t cnt = 0;
    for (unsigned char b : s) {
        if ((b & 0xC0) != 0x80) ++cnt;
    }
    return cnt;
}

std::optional<float> resolve_space(const HostNode& node, uint16_t pid) {
    auto it = node.props.find(pid);
    if (it == node.props.end()) return std::nullopt;
    const auto& v = it->second.value;
    if (v.kind == TlvValue::Kind::TokenId) return token_id::space_dp(v.token_id_val);
    if (v.kind == TlvValue::Kind::F32) return v.f32_val;
    return std::nullopt;
}

struct DimSpec {
    enum class Kind { Auto, Length, Percent };
    Kind kind = Kind::Auto;
    float value = 0.0f;

    bool is_auto() const { return kind == Kind::Auto; }
    std::optional<float> resolve(float parent_size) const {
        if (kind == Kind::Length) return value;
        if (kind == Kind::Percent) return value * parent_size;
        return std::nullopt;
    }
};

std::optional<DimSpec> resolve_size_dim(const HostNode& node, uint16_t pid) {
    auto it = node.props.find(pid);
    if (it == node.props.end()) return std::nullopt;
    const auto& v = it->second.value;
    if (v.kind != TlvValue::Kind::SizeSpec) return std::nullopt;
    switch (v.size_mode_val) {
        case size_mode::HUG: return DimSpec{DimSpec::Kind::Auto, 0.0f};
        case size_mode::FILL: return DimSpec{DimSpec::Kind::Percent, 1.0f};
        case size_mode::DP: return DimSpec{DimSpec::Kind::Length, v.size_dp.value_or(0.0f)};
        default: return std::nullopt;
    }
}

enum class FlexDir { Column, Row, RowReverse, Stack };
enum class FlexAlign { Stretch, FlexStart, Center, FlexEnd };
enum class FlexJustify { FlexStart, Center, FlexEnd, SpaceBetween };

struct NodeStyle {
    bool display_none = false;
    FlexDir flex_dir = FlexDir::Column;
    bool is_container = false;
    FlexAlign align_items = FlexAlign::Stretch;
    FlexJustify justify_content = FlexJustify::FlexStart;
    DimSpec width{DimSpec::Kind::Auto, 0.0f};
    DimSpec height{DimSpec::Kind::Auto, 0.0f};
    std::optional<DimSpec> min_width;
    std::optional<DimSpec> max_width;
    std::optional<DimSpec> min_height;
    std::optional<DimSpec> max_height;
    float flex_grow = 0.0f;
    std::optional<float> flex_basis;
    float gap = 0.0f;
    float pad_left = 0.0f;
    float pad_right = 0.0f;
    float pad_top = 0.0f;
    float pad_bottom = 0.0f;
};

NodeStyle build_style(const HostNode& node, LayoutDir dir, float viewport_width) {
    NodeStyle st;
    switch (node.kind) {
        case node_kind::ROOT:
        case node_kind::COLUMN:
        case node_kind::SCROLL_LIST:
            st.flex_dir = FlexDir::Column;
            st.is_container = true;
            break;
        case node_kind::STACK:
            st.flex_dir = FlexDir::Stack;
            st.is_container = true;
            break;
        case node_kind::ROW:
            st.flex_dir = (dir == LayoutDir::Rtl) ? FlexDir::RowReverse : FlexDir::Row;
            st.is_container = true;
            break;
        case node_kind::SPACER:
            st.flex_grow = 1.0f;
            break;
        case node_kind::DIVIDER:
            st.width = DimSpec{DimSpec::Kind::Percent, 1.0f};
            st.height = DimSpec{DimSpec::Kind::Length, 1.0f};
            break;
        case node_kind::TEXT:
        case node_kind::RICH_TEXT: {
            float approx_w = std::clamp(static_cast<float>(utf8_char_count(node.text)) * 8.0f, 20.0f, 360.0f);
            st.width = DimSpec{DimSpec::Kind::Length, approx_w};
            st.height = DimSpec{DimSpec::Kind::Length, 22.0f};
            break;
        }
        case node_kind::BUTTON: {
            std::string label = "Button";
            auto it = node.props.find(prop_id::LABEL);
            if (it != node.props.end() && it->second.value.kind == TlvValue::Kind::StringRef) {
                label = it->second.value.text;
            }
            float approx_w = std::max(static_cast<float>(utf8_char_count(label)) * 8.0f + 28.0f, 72.0f);
            st.width = DimSpec{DimSpec::Kind::Length, approx_w};
            st.height = DimSpec{DimSpec::Kind::Length, 38.0f};
            break;
        }
        case node_kind::INPUT:
            st.width = DimSpec{DimSpec::Kind::Percent, 1.0f};
            st.height = DimSpec{DimSpec::Kind::Length, 40.0f};
            break;
        case node_kind::SWITCH:
            st.width = DimSpec{DimSpec::Kind::Length, 44.0f};
            st.height = DimSpec{DimSpec::Kind::Length, 26.0f};
            break;
        case node_kind::IMAGE:
            st.width = DimSpec{DimSpec::Kind::Length, 64.0f};
            st.height = DimSpec{DimSpec::Kind::Length, 64.0f};
            break;
        case node_kind::ICON:
            st.width = DimSpec{DimSpec::Kind::Length, 20.0f};
            st.height = DimSpec{DimSpec::Kind::Length, 20.0f};
            break;
        case node_kind::SURFACE_2D:
            st.width = DimSpec{DimSpec::Kind::Percent, 1.0f};
            st.height = DimSpec{DimSpec::Kind::Length, 200.0f};
            break;
        case node_kind::VIDEO_TILE:
            st.width = DimSpec{DimSpec::Kind::Percent, 1.0f};
            st.height = DimSpec{DimSpec::Kind::Length, 180.0f};
            break;
        case node_kind::MODAL:
        case node_kind::POPOVER: {
            bool open = false;
            auto it = node.props.find(prop_id::OPEN);
            if (it != node.props.end() && it->second.value.kind == TlvValue::Kind::Bool) {
                open = it->second.value.bool_val;
            }
            if (!open) {
                st.display_none = true;
            } else {
                st.is_container = true;
            }
            break;
        }
        default:
            break;
    }

    if (auto d = resolve_size_dim(node, prop_id::WIDTH)) st.width = *d;
    if (auto d = resolve_size_dim(node, prop_id::HEIGHT)) st.height = *d;
    if (auto d = resolve_size_dim(node, prop_id::MIN_WIDTH)) st.min_width = d;
    if (auto d = resolve_size_dim(node, prop_id::MAX_WIDTH)) st.max_width = d;
    if (auto d = resolve_size_dim(node, prop_id::MIN_HEIGHT)) st.min_height = d;
    if (auto d = resolve_size_dim(node, prop_id::MAX_HEIGHT)) st.max_height = d;

    if (auto it = node.props.find(prop_id::WEIGHT);
        it != node.props.end() && it->second.value.kind == TlvValue::Kind::F32) {
        st.flex_grow = std::max(0.0f, it->second.value.f32_val);
        st.flex_basis = 0.0f;
    }

    if (auto g = resolve_space(node, prop_id::GAP)) st.gap = *g;
    if (auto p = resolve_space(node, prop_id::PADDING)) {
        st.pad_left = st.pad_right = st.pad_top = st.pad_bottom = *p;
    }
    if (auto px = resolve_space(node, prop_id::PADDING_X)) {
        st.pad_left = st.pad_right = *px;
    }
    if (auto py = resolve_space(node, prop_id::PADDING_Y)) {
        st.pad_top = st.pad_bottom = *py;
    }
    if (auto ps = resolve_space(node, prop_id::PADDING_START)) {
        if (dir == LayoutDir::Rtl) st.pad_right = *ps;
        else st.pad_left = *ps;
    }
    if (auto pe = resolve_space(node, prop_id::PADDING_END)) {
        if (dir == LayoutDir::Rtl) st.pad_left = *pe;
        else st.pad_right = *pe;
    }
    if (auto pt = resolve_space(node, prop_id::PADDING_TOP)) st.pad_top = *pt;
    if (auto pb = resolve_space(node, prop_id::PADDING_BOTTOM)) st.pad_bottom = *pb;

    if (auto it = node.props.find(prop_id::ALIGN);
        it != node.props.end() && it->second.value.kind == TlvValue::Kind::I32) {
        switch (it->second.value.i32_val) {
            case 0: st.align_items = FlexAlign::FlexStart; break;
            case 1: st.align_items = FlexAlign::Center; break;
            case 2: st.align_items = FlexAlign::FlexEnd; break;
            default: st.align_items = FlexAlign::Stretch; break;
        }
    }
    if (auto it = node.props.find(prop_id::JUSTIFY);
        it != node.props.end() && it->second.value.kind == TlvValue::Kind::I32) {
        switch (it->second.value.i32_val) {
            case 0: st.justify_content = FlexJustify::FlexStart; break;
            case 1: st.justify_content = FlexJustify::Center; break;
            case 2: st.justify_content = FlexJustify::FlexEnd; break;
            case 3: st.justify_content = FlexJustify::SpaceBetween; break;
            default: st.justify_content = FlexJustify::FlexStart; break;
        }
    }

    if (node.id == 0) {
        st.width = DimSpec{DimSpec::Kind::Length, viewport_width};
    }
    return st;
}

float clamp_dim(float val, const std::optional<DimSpec>& min_d, const std::optional<DimSpec>& max_d, float parent_sz) {
    if (max_d.has_value()) {
        if (auto m = max_d->resolve(parent_sz)) val = std::min(val, *m);
    }
    if (min_d.has_value()) {
        if (auto m = min_d->resolve(parent_sz)) val = std::max(val, *m);
    }
    return std::max(0.0f, val);
}

struct MeasuredSize {
    float width = 0.0f;
    float height = 0.0f;
};

class LayoutSolver {
public:
    LayoutSolver(const HostTree& tree, float vw, float vh, LayoutDir dir)
        : tree_(tree), vw_(vw), vh_(vh), dir_(dir) {}

    std::unordered_map<uint32_t, LayoutRect> solve() {
        if (!tree_.get_node(0)) {
            throw LayoutError("Missing host root node 0");
        }
        MeasuredSize root_sz = measure(0, vw_, vh_, true, false);
        layout_node(0, 0.0f, 0.0f, root_sz.width, root_sz.height);
        return std::move(out_);
    }

private:
    const HostTree& tree_;
    float vw_;
    float vh_;
    LayoutDir dir_;
    std::unordered_map<uint32_t, NodeStyle> styles_;
    std::unordered_map<uint64_t, MeasuredSize> measure_cache_;
    std::unordered_map<uint32_t, LayoutRect> out_;

    static uint64_t pack_measure_key(uint32_t id, float w, float h, bool dw, bool dh) {
        uint64_t h1 = static_cast<uint64_t>(id);
        uint32_t wu = 0, hu = 0;
        std::memcpy(&wu, &w, 4);
        std::memcpy(&hu, &h, 4);
        uint64_t mix = (h1 * 0x9E3779B97F4A7C15ULL) ^ (static_cast<uint64_t>(wu) << 32) ^ hu ^
                       (dw ? 1ULL : 0ULL) ^ (dh ? 2ULL : 0ULL);
        return mix;
    }

    const NodeStyle& get_style(uint32_t id) {
        auto it = styles_.find(id);
        if (it != styles_.end()) return it->second;
        const HostNode* node = tree_.get_node(id);
        if (!node) throw LayoutError("Missing host node during layout");
        return styles_.emplace(id, build_style(*node, dir_, vw_)).first->second;
    }

    MeasuredSize measure(
        uint32_t id, float avail_w, float avail_h,
        bool definite_w, bool definite_h) {
        const NodeStyle& st = get_style(id);
        if (st.display_none) return {0.0f, 0.0f};
        const HostNode* node = tree_.get_node(id);
        if (!node) throw LayoutError("Missing host node during measure");

        std::optional<float> expl_w = definite_w ? st.width.resolve(avail_w) :
            (st.width.kind == DimSpec::Kind::Length ? std::optional<float>(st.width.value) : std::nullopt);
        std::optional<float> expl_h = definite_h ? st.height.resolve(avail_h) :
            (st.height.kind == DimSpec::Kind::Length ? std::optional<float>(st.height.value) : std::nullopt);

        if (node->children.empty()) {
            float w = expl_w.value_or(0.0f);
            float h = expl_h.value_or(0.0f);
            w = clamp_dim(w, st.min_width, st.max_width, avail_w);
            h = clamp_dim(h, st.min_height, st.max_height, avail_h);
            return {w, h};
        }

        uint64_t cache_key = pack_measure_key(id, avail_w, avail_h, definite_w, definite_h);
        if (auto cit = measure_cache_.find(cache_key); cit != measure_cache_.end()) {
            return cit->second;
        }

        float inner_avail_w = std::max(0.0f, expl_w.value_or(avail_w) - st.pad_left - st.pad_right);
        float inner_avail_h = std::max(0.0f, expl_h.value_or(avail_h) - st.pad_top - st.pad_bottom);

        if (st.flex_dir == FlexDir::Stack) {
            float max_w = 0.0f;
            float max_h = 0.0f;
            for (uint32_t cid : node->children) {
                const NodeStyle& cst = get_style(cid);
                if (cst.display_none) continue;
                MeasuredSize cs = measure(
                    cid,
                    inner_avail_w,
                    inner_avail_h,
                    expl_w.has_value() || definite_w,
                    expl_h.has_value() || definite_h);
                max_w = std::max(max_w, cs.width);
                max_h = std::max(max_h, cs.height);
            }
            float total_w = clamp_dim(expl_w.value_or(max_w + st.pad_left + st.pad_right),
                                      st.min_width, st.max_width, avail_w);
            float total_h = clamp_dim(expl_h.value_or(max_h + st.pad_top + st.pad_bottom),
                                      st.min_height, st.max_height, avail_h);
            MeasuredSize res{total_w, total_h};
            measure_cache_.emplace(cache_key, res);
            return res;
        }

        bool is_row = (st.flex_dir == FlexDir::Row || st.flex_dir == FlexDir::RowReverse);

        float sum_main = 0.0f;
        float max_cross = 0.0f;
        size_t visible_children = 0;

        for (uint32_t cid : node->children) {
            const NodeStyle& cst = get_style(cid);
            if (cst.display_none) continue;
            ++visible_children;

            MeasuredSize cs = measure(
                cid,
                inner_avail_w,
                inner_avail_h,
                is_row ? false : (expl_w.has_value() || definite_w),
                is_row ? (expl_h.has_value() || definite_h) : false);

            if (is_row) {
                float cw = cst.flex_basis.has_value() ? *cst.flex_basis : cs.width;
                sum_main += cw;
                max_cross = std::max(max_cross, cs.height);
            } else {
                float ch = cst.flex_basis.has_value() ? *cst.flex_basis : cs.height;
                sum_main += ch;
                max_cross = std::max(max_cross, cs.width);
            }
        }
        if (visible_children > 1) {
            sum_main += st.gap * static_cast<float>(visible_children - 1);
        }

        float total_w = expl_w.value_or((is_row ? sum_main : max_cross) + st.pad_left + st.pad_right);
        float total_h = expl_h.value_or((is_row ? max_cross : sum_main) + st.pad_top + st.pad_bottom);
        total_w = clamp_dim(total_w, st.min_width, st.max_width, avail_w);
        total_h = clamp_dim(total_h, st.min_height, st.max_height, avail_h);
        MeasuredSize res{total_w, total_h};
        measure_cache_.emplace(cache_key, res);
        return res;
    }

    void zero_subtree(uint32_t id) {
        out_[id] = LayoutRect{0.0f, 0.0f, 0.0f, 0.0f};
        if (const HostNode* n = tree_.get_node(id)) {
            for (uint32_t cid : n->children) zero_subtree(cid);
        }
    }

    void layout_node(uint32_t id, float abs_x, float abs_y, float width, float height) {
        const HostNode* node = tree_.get_node(id);
        if (!node) throw LayoutError("Missing host node during layout");
        const NodeStyle& st = get_style(id);
        if (st.display_none) {
            zero_subtree(id);
            return;
        }

        out_[id] = LayoutRect{abs_x, abs_y, width, height};
        if (node->children.empty()) return;

        float inner_x = abs_x + st.pad_left;
        float inner_y = abs_y + st.pad_top;
        float inner_w = std::max(0.0f, width - st.pad_left - st.pad_right);
        float inner_h = std::max(0.0f, height - st.pad_top - st.pad_bottom);

        if (st.flex_dir == FlexDir::Stack) {
            for (uint32_t cid : node->children) {
                const NodeStyle& cst = get_style(cid);
                if (cst.display_none) {
                    zero_subtree(cid);
                    continue;
                }
                MeasuredSize ms = measure(cid, inner_w, inner_h, true, true);
                float cw = clamp_dim(cst.width.resolve(inner_w).value_or(ms.width),
                                     cst.min_width, cst.max_width, inner_w);
                float ch = clamp_dim(cst.height.resolve(inner_h).value_or(ms.height),
                                     cst.min_height, cst.max_height, inner_h);
                float cx = inner_x;
                float cy = inner_y;
                if (st.align_items == FlexAlign::Center) {
                    cx += std::max(0.0f, (inner_w - cw) * 0.5f);
                    cy += std::max(0.0f, (inner_h - ch) * 0.5f);
                } else if (st.align_items == FlexAlign::FlexEnd) {
                    cx += std::max(0.0f, inner_w - cw);
                    cy += std::max(0.0f, inner_h - ch);
                }
                layout_node(cid, cx, cy, cw, ch);
            }
            return;
        }

        bool is_row = (st.flex_dir == FlexDir::Row || st.flex_dir == FlexDir::RowReverse);
        bool reverse = (st.flex_dir == FlexDir::RowReverse);
        float main_space = is_row ? inner_w : inner_h;
        float cross_space = is_row ? inner_h : inner_w;

        struct ChildAlloc {
            uint32_t cid;
            float base_main;
            float final_main;
            float final_cross;
            float flex_grow;
            bool hidden;
        };

        std::vector<ChildAlloc> items;
        items.reserve(node->children.size());

        size_t visible_cnt = 0;
        float used_base_main = 0.0f;
        float total_grow = 0.0f;

        for (uint32_t cid : node->children) {
            const NodeStyle& cst = get_style(cid);
            if (cst.display_none) {
                items.push_back(ChildAlloc{cid, 0, 0, 0, 0, true});
                continue;
            }
            ++visible_cnt;
            MeasuredSize ms = measure(cid, inner_w, inner_h, true, true);
            float base_main = cst.flex_basis.has_value()
                ? *cst.flex_basis
                : (is_row ? ms.width : ms.height);

            float cross_sz = is_row ? ms.height : ms.width;
            bool child_auto_cross = is_row ? cst.height.is_auto() : cst.width.is_auto();
            if (child_auto_cross && st.align_items == FlexAlign::Stretch && !cst.is_container) {
                // Keep leaf intrinsic cross dimension unless Fill/Percent was set
            } else if (child_auto_cross && st.align_items == FlexAlign::Stretch && cst.is_container) {
                cross_sz = cross_space;
            }
            cross_sz = is_row
                ? clamp_dim(cross_sz, cst.min_height, cst.max_height, inner_h)
                : clamp_dim(cross_sz, cst.min_width, cst.max_width, inner_w);

            used_base_main += base_main;
            total_grow += cst.flex_grow;
            items.push_back(ChildAlloc{cid, base_main, base_main, cross_sz, cst.flex_grow, false});
        }

        float total_gap = (visible_cnt > 1) ? st.gap * static_cast<float>(visible_cnt - 1) : 0.0f;
        float free_main = std::max(0.0f, main_space - used_base_main - total_gap);

        if (total_grow > 0.0f && free_main > 0.0f) {
            for (auto& it : items) {
                if (it.hidden || it.flex_grow <= 0.0f) continue;
                const NodeStyle& cst = get_style(it.cid);
                float grown = it.base_main + free_main * (it.flex_grow / total_grow);
                it.final_main = is_row
                    ? clamp_dim(grown, cst.min_width, cst.max_width, inner_w)
                    : clamp_dim(grown, cst.min_height, cst.max_height, inner_h);
            }
        }

        // Handle justify-content offset & spacing
        float occupied = total_gap;
        for (const auto& it : items) {
            if (!it.hidden) occupied += it.final_main;
        }
        float leftover = std::max(0.0f, main_space - occupied);
        float start_offset = 0.0f;
        float extra_gap = 0.0f;

        switch (st.justify_content) {
            case FlexJustify::FlexStart: break;
            case FlexJustify::Center: start_offset = leftover * 0.5f; break;
            case FlexJustify::FlexEnd: start_offset = leftover; break;
            case FlexJustify::SpaceBetween:
                if (visible_cnt > 1) extra_gap = leftover / static_cast<float>(visible_cnt - 1);
                break;
        }

        float cursor = reverse ? (main_space - start_offset) : start_offset;
        for (const auto& it : items) {
            if (it.hidden) {
                zero_subtree(it.cid);
                continue;
            }
            float cross_offset = 0.0f;
            switch (st.align_items) {
                case FlexAlign::FlexStart:
                case FlexAlign::Stretch:
                    cross_offset = 0.0f;
                    break;
                case FlexAlign::Center:
                    cross_offset = std::max(0.0f, (cross_space - it.final_cross) * 0.5f);
                    break;
                case FlexAlign::FlexEnd:
                    cross_offset = std::max(0.0f, cross_space - it.final_cross);
                    break;
            }

            if (is_row) {
                float cx = reverse
                    ? (inner_x + cursor - it.final_main)
                    : (inner_x + cursor);
                float cy = inner_y + cross_offset;
                layout_node(it.cid, cx, cy, it.final_main, it.final_cross);
                if (reverse) cursor -= (it.final_main + st.gap + extra_gap);
                else cursor += (it.final_main + st.gap + extra_gap);
            } else {
                float cx = inner_x + cross_offset;
                float cy = inner_y + cursor;
                layout_node(it.cid, cx, cy, it.final_cross, it.final_main);
                cursor += (it.final_main + st.gap + extra_gap);
            }
        }
    }
};

}  // namespace

std::unordered_map<uint32_t, LayoutRect> FlexboxLayoutEngine::compute(
    const HostTree& tree,
    float viewport_width,
    float viewport_height,
    LayoutDir dir) {
    LayoutSolver solver(tree, viewport_width, viewport_height, dir);
    return solver.solve();
}

FocusScopeGuard::FocusScopeGuard() {
    reserved_shortcuts_ = {
        "cmd+k", "ctrl+k", "cmd+q", "ctrl+q",
        "cmd+w", "ctrl+w", "ctrl+tab", "alt+f4",
    };
}

bool FocusScopeGuard::can_capp_capture_key(std::string_view modifier, std::string_view key) const {
    std::string combo;
    combo.reserve(modifier.size() + 1 + key.size());
    for (char c : modifier) combo.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(c))));
    combo.push_back('+');
    for (char c : key) combo.push_back(static_cast<char>(std::tolower(static_cast<unsigned char>(c))));
    return reserved_shortcuts_.count(combo) == 0;
}

CappViewModel::CappViewModel(WireLimits limits, float viewport_w, float viewport_h)
    : tree(limits), viewport_width(viewport_w), viewport_height(viewport_h) {}

CommitDiff CappViewModel::apply_commit_and_layout(const uint8_t* bytes, size_t len) {
    CommitDiff diff = tree.apply_commit_bytes(bytes, len);
    recompute_layout();
    ++dirty_generation;
    return diff;
}

void CappViewModel::recompute_layout() {
    try {
        rects = FlexboxLayoutEngine::compute(tree, viewport_width, viewport_height, dir);
    } catch (...) {
    }
}

std::vector<ElementDescriptor> CappViewModel::descriptors() const {
    std::vector<uint32_t> ids;
    ids.reserve(rects.size());
    for (const auto& kv : rects) ids.push_back(kv.first);
    std::sort(ids.begin(), ids.end());

    std::vector<ElementDescriptor> out;
    out.reserve(ids.size());

    for (uint32_t id : ids) {
        const HostNode* node = tree.get_node(id);
        if (!node) continue;
        auto rit = rects.find(id);
        if (rit == rects.end()) continue;

        auto get_str = [&](uint16_t pid) -> std::optional<std::string> {
            auto it = node->props.find(pid);
            if (it != node->props.end() && it->second.value.kind == TlvValue::Kind::StringRef) {
                return it->second.value.text;
            }
            return std::nullopt;
        };
        auto get_tok = [&](uint16_t pid) -> std::optional<uint16_t> {
            auto it = node->props.find(pid);
            if (it != node->props.end() && it->second.value.kind == TlvValue::Kind::TokenId) {
                return it->second.value.token_id_val;
            }
            return std::nullopt;
        };
        auto get_bool = [&](uint16_t pid) -> bool {
            auto it = node->props.find(pid);
            return it != node->props.end() && it->second.value.kind == TlvValue::Kind::Bool &&
                   it->second.value.bool_val;
        };

        std::optional<float> radius_dp;
        if (auto it = node->props.find(prop_id::RADIUS); it != node->props.end()) {
            const auto& v = it->second.value;
            if (v.kind == TlvValue::Kind::F32) {
                radius_dp = v.f32_val;
            } else if (v.kind == TlvValue::Kind::TokenId) {
                switch (v.token_id_val) {
                    case token_id::RADIUS_XS: case token_id::SPACE_XS: radius_dp = 2.0f; break;
                    case token_id::RADIUS_SM: case token_id::SPACE_SM: radius_dp = 4.0f; break;
                    case token_id::RADIUS_MD: case token_id::SPACE_MD: radius_dp = 8.0f; break;
                    case token_id::RADIUS_LG: case token_id::SPACE_LG: radius_dp = 12.0f; break;
                    case token_id::RADIUS_XL: case token_id::SPACE_XL: radius_dp = 16.0f; break;
                    default: break;
                }
            }
        }

        std::optional<std::string> variant;
        if (auto it = node->props.find(prop_id::VARIANT); it != node->props.end()) {
            const auto& v = it->second.value;
            if (v.kind == TlvValue::Kind::StringRef) {
                variant = v.text;
            } else if (v.kind == TlvValue::Kind::TokenId) {
                switch (v.token_id_val) {
                    case token_id::TYPE_TITLE: variant = "title"; break;
                    case token_id::TYPE_SUBTITLE: variant = "subtitle"; break;
                    case token_id::TYPE_CAPTION: variant = "caption"; break;
                    case token_id::TYPE_MONO: variant = "mono"; break;
                    case token_id::TEXT_PRIMARY:
                        variant = (node->kind == node_kind::BUTTON) ? "primary" : "body";
                        break;
                    case token_id::TEXT_SECONDARY:
                        variant = (node->kind == node_kind::BUTTON) ? "secondary" : "body";
                        break;
                    case token_id::TEXT_DANGER:
                        variant = (node->kind == node_kind::BUTTON) ? "danger" : "body";
                        break;
                    default: variant = "body"; break;
                }
            }
        }

        std::optional<int32_t> item_count;
        if (auto it = node->props.find(prop_id::ITEM_COUNT);
            it != node->props.end() && it->second.value.kind == TlvValue::Kind::I32) {
            item_count = it->second.value.i32_val;
        }
        std::optional<float> est_item;
        if (auto it = node->props.find(prop_id::ESTIMATED_ITEM_SIZE);
            it != node->props.end() && it->second.value.kind == TlvValue::Kind::F32) {
            est_item = it->second.value.f32_val;
        }

        std::optional<std::string> video_fit_str;
        if (auto it = node->props.find(prop_id::VIDEO_FIT);
            it != node->props.end() && it->second.value.kind == TlvValue::Kind::I32) {
            if (it->second.value.i32_val == video_fit::CONTAIN) video_fit_str = "contain";
            else if (it->second.value.i32_val == video_fit::COVER) video_fit_str = "cover";
        }

        std::optional<std::string> video_quality_str;
        if (auto it = node->props.find(prop_id::VIDEO_QUALITY);
            it != node->props.end() && it->second.value.kind == TlvValue::Kind::I32) {
            switch (it->second.value.i32_val) {
                case video_quality::LOW: video_quality_str = "low"; break;
                case video_quality::MEDIUM: video_quality_str = "medium"; break;
                case video_quality::HIGH: video_quality_str = "high"; break;
                case video_quality::AUTO: video_quality_str = "auto"; break;
                default: break;
            }
        }

        ElementDescriptor d;
        d.node_id = id;
        d.kind = node->kind;
        d.rect = rit->second;
        d.text = node->text;
        d.children = node->children;
        d.label = get_str(prop_id::LABEL);
        d.placeholder = get_str(prop_id::PLACEHOLDER);
        d.disabled = get_bool(prop_id::DISABLED);
        d.checked = get_bool(prop_id::CHECKED);
        d.open = get_bool(prop_id::OPEN);
        d.surface_token = get_tok(prop_id::SURFACE);
        d.tone_token = get_tok(prop_id::TONE);
        d.border_token = get_tok(prop_id::BORDER);
        d.radius_dp = radius_dp;
        d.variant = std::move(variant);
        d.src = get_str(prop_id::SRC);
        d.icon_name = get_str(prop_id::ICON_NAME);
        d.track_id = get_str(prop_id::TRACK_ID);
        d.video_fit = std::move(video_fit_str);
        d.video_mirror = get_bool(prop_id::MIRROR);
        d.video_quality = std::move(video_quality_str);
        d.item_count = item_count;
        d.estimated_item_size = est_item;
        d.accessibility_label = get_str(prop_id::ACCESSIBILITY_LABEL);
        d.has_press_handler = node->handlers.count(event_kind::PRESS) > 0;
        d.has_change_handler = node->handlers.count(event_kind::CHANGE) > 0;
        d.has_submit_handler = node->handlers.count(event_kind::SUBMIT) > 0;
        d.has_dismiss_handler = node->handlers.count(event_kind::DISMISS) > 0;
        out.push_back(std::move(d));
    }
    return out;
}

JsonValue element_descriptor_to_json(const ElementDescriptor& d) {
    auto opt_s = [](const std::optional<std::string>& v) {
        return v ? JsonValue(*v) : JsonValue::null();
    };
    auto opt_u16 = [](const std::optional<uint16_t>& v) {
        return v ? JsonValue(static_cast<uint32_t>(*v)) : JsonValue::null();
    };
    auto opt_f32 = [](const std::optional<float>& v) {
        return v ? JsonValue(static_cast<double>(*v)) : JsonValue::null();
    };
    auto opt_i32 = [](const std::optional<int32_t>& v) {
        return v ? JsonValue(static_cast<int64_t>(*v)) : JsonValue::null();
    };

    JsonValue rect = JsonValue::object();
    rect.set("x", JsonValue(static_cast<double>(d.rect.x)));
    rect.set("y", JsonValue(static_cast<double>(d.rect.y)));
    rect.set("width", JsonValue(static_cast<double>(d.rect.width)));
    rect.set("height", JsonValue(static_cast<double>(d.rect.height)));

    JsonValue children = JsonValue::array();
    for (uint32_t cid : d.children) children.push_back(JsonValue(cid));

    JsonValue obj = JsonValue::object();
    obj.set("node_id", JsonValue(d.node_id));
    obj.set("kind", JsonValue(static_cast<uint32_t>(d.kind)));
    obj.set("rect", std::move(rect));
    obj.set("text", JsonValue(d.text));
    obj.set("children", std::move(children));
    obj.set("label", opt_s(d.label));
    obj.set("placeholder", opt_s(d.placeholder));
    obj.set("disabled", JsonValue(d.disabled));
    obj.set("checked", JsonValue(d.checked));
    obj.set("open", JsonValue(d.open));
    obj.set("surface_token", opt_u16(d.surface_token));
    obj.set("tone_token", opt_u16(d.tone_token));
    obj.set("border_token", opt_u16(d.border_token));
    obj.set("radius_dp", opt_f32(d.radius_dp));
    obj.set("variant", opt_s(d.variant));
    obj.set("src", opt_s(d.src));
    obj.set("icon_name", opt_s(d.icon_name));
    obj.set("track_id", opt_s(d.track_id));
    obj.set("video_fit", opt_s(d.video_fit));
    obj.set("video_mirror", JsonValue(d.video_mirror));
    obj.set("video_quality", opt_s(d.video_quality));
    obj.set("item_count", opt_i32(d.item_count));
    obj.set("estimated_item_size", opt_f32(d.estimated_item_size));
    obj.set("accessibility_label", opt_s(d.accessibility_label));
    obj.set("has_press_handler", JsonValue(d.has_press_handler));
    obj.set("has_change_handler", JsonValue(d.has_change_handler));
    obj.set("has_submit_handler", JsonValue(d.has_submit_handler));
    obj.set("has_dismiss_handler", JsonValue(d.has_dismiss_handler));
    return obj;
}

JsonValue CappViewModel::descriptors_json() const {
    JsonValue arr = JsonValue::array();
    for (const auto& d : descriptors()) {
        arr.push_back(element_descriptor_to_json(d));
    }
    return arr;
}

}  // namespace mezon::capp
