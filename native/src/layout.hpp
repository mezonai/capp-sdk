#pragma once

#include "json.hpp"
#include "wire.hpp"

#include <cstdint>
#include <optional>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace mezon::capp {

class LayoutError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

enum class LayoutDir { Ltr, Rtl };

struct LayoutRect {
    float x = 0.0f;
    float y = 0.0f;
    float width = 0.0f;
    float height = 0.0f;
};

class FlexboxLayoutEngine {
public:
    static std::unordered_map<uint32_t, LayoutRect> compute(
        const HostTree& tree,
        float viewport_width,
        float viewport_height,
        LayoutDir dir);
};

struct ElementDescriptor {
    uint32_t node_id = 0;
    uint16_t kind = 0;
    LayoutRect rect;
    std::string text;
    std::vector<uint32_t> children;
    std::optional<std::string> label;
    std::optional<std::string> placeholder;
    bool disabled = false;
    bool checked = false;
    bool open = false;
    std::optional<uint16_t> surface_token;
    std::optional<uint16_t> tone_token;
    std::optional<uint16_t> border_token;
    std::optional<float> radius_dp;
    std::optional<std::string> variant;
    std::optional<std::string> src;
    std::optional<std::string> icon_name;
    std::optional<std::string> track_id;
    std::optional<std::string> video_fit;
    bool video_mirror = false;
    std::optional<std::string> video_quality;
    std::optional<int32_t> item_count;
    std::optional<float> estimated_item_size;
    std::optional<std::string> accessibility_label;
    bool has_press_handler = false;
    bool has_change_handler = false;
    bool has_submit_handler = false;
    bool has_dismiss_handler = false;
};

JsonValue element_descriptor_to_json(const ElementDescriptor& d);

class FocusScopeGuard {
public:
    std::string key_context = "MezonCappPanel";

    FocusScopeGuard();
    bool can_capp_capture_key(std::string_view modifier, std::string_view key) const;

private:
    std::unordered_set<std::string> reserved_shortcuts_;
};

class CappViewModel {
public:
    HostTree tree;
    std::unordered_map<uint32_t, LayoutRect> rects;
    uint64_t dirty_generation = 0;
    FocusScopeGuard focus_guard;
    LayoutDir dir = LayoutDir::Ltr;
    float viewport_width = 0.0f;
    float viewport_height = 0.0f;

    CappViewModel(WireLimits limits, float viewport_w, float viewport_h);

    CommitDiff apply_commit_and_layout(const uint8_t* bytes, size_t len);
    CommitDiff apply_commit_and_layout(const std::vector<uint8_t>& packet) {
        return apply_commit_and_layout(packet.data(), packet.size());
    }

    void recompute_layout();
    std::vector<ElementDescriptor> descriptors() const;
    JsonValue descriptors_json() const;
};

}  // namespace mezon::capp
