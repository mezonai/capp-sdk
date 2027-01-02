#include "mezon_capp_ffi.h"

#include "host.hpp"
#include "json.hpp"
#include "policy.hpp"
#include "wamr_runtime.hpp"

#include <cstdlib>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

struct MzaHostHandle {
    mutable std::recursive_mutex mu;
    std::unique_ptr<mezon::capp::CappHost> host;
    std::optional<std::string> initial_web_app_data;
    std::optional<std::string> initial_permission_grants_json;
    mezon::capp::HostPlatformKind platform = mezon::capp::HostPlatformKind::Desktop;
    uint8_t require_developer_sig = 0;
    uint8_t require_registry_sig = 0;
    bool signature_policy_overridden = false;
    std::string last_error;
};

namespace {

char* alloc_c_string(const std::string& s) {
    char* ptr = static_cast<char*>(std::malloc(s.size() + 1));
    if (!ptr) return nullptr;
    if (!s.empty()) std::memcpy(ptr, s.data(), s.size());
    ptr[s.size()] = '\0';
    return ptr;
}

uint8_t* alloc_bytes(const std::vector<uint8_t>& buf, size_t* out_len) {
    *out_len = buf.size();
    uint8_t* ptr = static_cast<uint8_t*>(std::malloc(buf.empty() ? 1 : buf.size()));
    if (!ptr) {
        *out_len = 0;
        return nullptr;
    }
    if (!buf.empty()) std::memcpy(ptr, buf.data(), buf.size());
    return ptr;
}

bool parse_trusted_keys(
    const char* trusted_keys_json,
    std::map<std::string, std::string>& dev_keys,
    std::map<std::string, std::string>& reg_keys) {
    if (!trusted_keys_json) return true;
    try {
        auto val = mezon::capp::parse_json(trusted_keys_json);
        if (const auto* dev = val.get("developer"); dev && dev->is_object()) {
            for (const auto& kv : dev->as_object()) {
                if (kv.second.is_string()) dev_keys[kv.first] = kv.second.as_string();
            }
        }
        if (const auto* reg = val.get("registry"); reg && reg->is_object()) {
            for (const auto& kv : reg->as_object()) {
                if (kv.second.is_string()) reg_keys[kv.first] = kv.second.as_string();
            }
        }
        return true;
    } catch (...) {
        return false;
    }
}

int32_t load_bundle_impl(
    MzaHostHandle* handle,
    const uint8_t* mza_ptr,
    size_t mza_len,
    const char* instance_id,
    const char* user_id,
    const char* display_name,
    const char* channel_id,
    float viewport_width,
    float viewport_height,
    uint8_t require_signatures,
    const char* trusted_keys_json,
    const char* kv_db_path,
    const uint8_t* kv_dek_ptr,
    size_t kv_dek_len) {
    if (!handle || !mza_ptr) return -1;
    if (!instance_id || !mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(instance_id), std::strlen(instance_id))) {
        handle->last_error = "Invalid instance_id";
        return -1;
    }
    if (!user_id || !mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(user_id), std::strlen(user_id))) {
        handle->last_error = "Invalid user_id";
        return -1;
    }
    if (!display_name || !mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(display_name), std::strlen(display_name))) {
        handle->last_error = "Invalid display_name";
        return -1;
    }
    if (!channel_id || !mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(channel_id), std::strlen(channel_id))) {
        handle->last_error = "Invalid channel_id";
        return -1;
    }

    std::map<std::string, std::string> dev_keys;
    std::map<std::string, std::string> reg_keys;
    if (!parse_trusted_keys(trusted_keys_json, dev_keys, reg_keys)) {
        handle->last_error = "Invalid trusted_keys_json";
        return -1;
    }

    bool req_sig = (require_signatures != 0);
    bool req_dev = handle->signature_policy_overridden ? (handle->require_developer_sig != 0) : req_sig;
    bool req_reg = handle->signature_policy_overridden ? (handle->require_registry_sig != 0) : req_sig;
    mezon::capp::HostLaunchConfig cfg;
    cfg.instance_id = instance_id;
    cfg.user_id = user_id;
    cfg.display_name = display_name;
    cfg.channel_id = channel_id;
    cfg.viewport_width = viewport_width;
    cfg.viewport_height = viewport_height;
    cfg.require_developer_sig = req_dev;
    cfg.require_registry_sig = req_reg;
    cfg.trusted_developer_keys = req_dev ? &dev_keys : nullptr;
    cfg.trusted_registry_keys = req_reg ? &reg_keys : nullptr;
    cfg.initial_web_app_data = handle->initial_web_app_data;
    cfg.initial_permission_grants_json = handle->initial_permission_grants_json;
    cfg.platform = handle->platform;

    if (kv_db_path && *kv_db_path) {
        if (!kv_dek_ptr || kv_dek_len != 32) {
            handle->last_error = "kv_dek must be 32 bytes when kv_db_path is set";
            return -1;
        }
        std::array<uint8_t, 32> dek{};
        std::memcpy(dek.data(), kv_dek_ptr, 32);
        cfg.kv_db_path = std::string(kv_db_path);
        cfg.kv_dek = dek;
    }

    try {
        handle->host = mezon::capp::CappHost::from_mza_bytes(mza_ptr, mza_len, cfg);
        handle->last_error.clear();
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

}  // namespace

extern "C" {

MzaHostHandle* mza_host_create(void) {
    try {
        return new MzaHostHandle();
    } catch (...) {
        return nullptr;
    }
}

void mza_host_destroy(MzaHostHandle* handle) {
    delete handle;
}

int32_t mza_host_load_bundle(
    MzaHostHandle* handle,
    const uint8_t* mza_ptr,
    size_t mza_len,
    const char* instance_id,
    const char* user_id,
    const char* display_name,
    const char* channel_id,
    float viewport_width,
    float viewport_height,
    uint8_t require_signatures,
    const char* trusted_keys_json) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    return load_bundle_impl(
        handle, mza_ptr, mza_len, instance_id, user_id, display_name, channel_id,
        viewport_width, viewport_height, require_signatures, trusted_keys_json,
        nullptr, nullptr, 0);
}

int32_t mza_host_load_bundle_with_kv(
    MzaHostHandle* handle,
    const uint8_t* mza_ptr,
    size_t mza_len,
    const char* instance_id,
    const char* user_id,
    const char* display_name,
    const char* channel_id,
    float viewport_width,
    float viewport_height,
    uint8_t require_signatures,
    const char* trusted_keys_json,
    const char* kv_db_path,
    const uint8_t* kv_dek_ptr,
    size_t kv_dek_len) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    return load_bundle_impl(
        handle, mza_ptr, mza_len, instance_id, user_id, display_name, channel_id,
        viewport_width, viewport_height, require_signatures, trusted_keys_json,
        kv_db_path, kv_dek_ptr, kv_dek_len);
}

int32_t mza_host_dispatch_press(MzaHostHandle* handle, uint32_t node_id) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        handle->host->press_button(node_id);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_dispatch_switch(MzaHostHandle* handle, uint32_t node_id, uint8_t checked) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        handle->host->dispatch_switch_change(node_id, checked != 0);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_dispatch_submit(MzaHostHandle* handle, uint32_t node_id) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        handle->host->dispatch_submit(node_id);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_dispatch_visible_range(
    MzaHostHandle* handle,
    uint32_t node_id,
    int32_t start_index,
    int32_t end_index) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        handle->host->dispatch_visible_range(node_id, start_index, end_index);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_dispatch_dismiss(MzaHostHandle* handle, uint32_t node_id) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        handle->host->dispatch_dismiss(node_id);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_commit_input(
    MzaHostHandle* handle,
    uint32_t node_id,
    const char* text_utf8,
    uint8_t ime_composing) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!text_utf8 || !mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(text_utf8), std::strlen(text_utf8))) {
        handle->last_error = "Invalid input UTF-8";
        return -1;
    }
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        (void)handle->host->commit_input_text(node_id, text_utf8, ime_composing != 0);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_update_env(
    MzaHostHandle* handle,
    float viewport_width,
    float viewport_height,
    uint8_t is_rtl,
    uint8_t theme_token_set,
    const char* locale_utf8) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    const char* loc = "en-US";
    if (locale_utf8 && mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(locale_utf8), std::strlen(locale_utf8))) {
        loc = locale_utf8;
    }
    auto dir = (is_rtl != 0) ? mezon::capp::LayoutDir::Rtl : mezon::capp::LayoutDir::Ltr;
    try {
        handle->host->update_env(viewport_width, viewport_height, dir, theme_token_set, loc);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

char* mza_host_compute_layout_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        return alloc_c_string(handle->host->view_model.descriptors_json().dump(false));
    } catch (...) {
        return alloc_c_string("[]");
    }
}

char* mza_host_tree_snapshot_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        mezon::capp::JsonValue snap = mezon::capp::JsonValue::object();
        snap.set("app_id", mezon::capp::JsonValue(handle->host->manifest.id));
        snap.set("commit_seq", mezon::capp::JsonValue(handle->host->view_model.tree.commit_seq()));
        snap.set("node_count", mezon::capp::JsonValue(static_cast<uint64_t>(handle->host->view_model.tree.node_count())));
        snap.set("nodes", handle->host->view_model.descriptors_json());
        return alloc_c_string(snap.dump(false));
    } catch (...) {
        return nullptr;
    }
}

char* mza_host_take_posted_cards_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        auto cards = handle->host->take_posted_cards();
        mezon::capp::JsonValue arr = mezon::capp::JsonValue::array();
        for (auto& c : cards) arr.push_back(std::move(c));
        return alloc_c_string(arr.dump(false));
    } catch (...) {
        return alloc_c_string("[]");
    }
}

int32_t mza_host_set_remote_video_tracks_json(MzaHostHandle* handle, const char* snapshot_json) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!snapshot_json || !mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(snapshot_json), std::strlen(snapshot_json))) {
        handle->last_error = "Invalid snapshot_json UTF-8";
        return -1;
    }
    mezon::capp::RemoteVideoTracksSnapshot snap;
    try {
        snap = mezon::capp::remote_video_snapshot_from_json(mezon::capp::parse_json(snapshot_json));
    } catch (const std::exception& e) {
        handle->last_error = std::string("Invalid RemoteVideoTracksSnapshot JSON: ") + e.what();
        return -1;
    }
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        handle->host->set_remote_video_tracks(std::move(snap));
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

char* mza_host_video_tile_bindings_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        return alloc_c_string(handle->host->active_video_tile_bindings_json().dump(false));
    } catch (...) {
        return alloc_c_string("[]");
    }
}

int32_t mza_host_submit_surface2d(MzaHostHandle* handle, const uint8_t* packet_ptr, size_t packet_len) {
    if (!handle || !packet_ptr || packet_len == 0) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        (void)handle->host->submit_surface2d_packet(packet_ptr, packet_len);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

char* mza_host_take_surface2d_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        auto frames = handle->host->take_surface2d_frames();
        mezon::capp::JsonValue arr = mezon::capp::JsonValue::array();
        for (const auto& f : frames) arr.push_back(mezon::capp::surface2d_frame_to_json(f));
        return alloc_c_string(arr.dump(false));
    } catch (...) {
        return alloc_c_string("[]");
    }
}

char* mza_host_take_pending_net_requests_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        return alloc_c_string(handle->host->take_pending_net_requests_json().dump(false));
    } catch (...) {
        return alloc_c_string("[]");
    }
}

int32_t mza_host_resolve_net_response(
    MzaHostHandle* handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char* response_json) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    const char* raw = response_json ? response_json : "{}";
    if (!mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(raw), std::strlen(raw))) {
        handle->last_error = "Invalid response_json UTF-8";
        try {
            handle->host->resolve_net_response(
                req_id,
                mezon::capp::cap_status::HOST_ERROR,
                R"({"error":"invalid_response_encoding"})");
        } catch (...) {
        }
        return -1;
    }
    try {
        handle->host->resolve_net_response(req_id, cap_status, raw);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_set_host_session_data(MzaHostHandle* handle, const char* web_app_data_utf8) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    const char* raw = web_app_data_utf8 ? web_app_data_utf8 : "";
    if (!mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(raw), std::strlen(raw))) {
        handle->last_error = "Invalid web_app_data UTF-8";
        return -1;
    }
    try {
        if (*raw != '\0') {
            handle->initial_web_app_data = std::string(raw);
        } else {
            handle->initial_web_app_data.reset();
        }
        if (handle->host) {
            handle->host->set_host_session_web_app_data(raw);
        }
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

char* mza_host_take_pending_auth_requests_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        return alloc_c_string(handle->host->take_pending_auth_requests_json().dump(false));
    } catch (...) {
        return alloc_c_string("[]");
    }
}

int32_t mza_host_resolve_auth_response(
    MzaHostHandle* handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char* response_utf8) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    const char* raw = response_utf8 ? response_utf8 : "";
    if (!mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(raw), std::strlen(raw))) {
        handle->last_error = "Invalid response_utf8";
        try {
            handle->host->resolve_auth_response(
                req_id,
                mezon::capp::cap_status::HOST_ERROR,
                "Invalid response UTF-8");
        } catch (...) {
        }
        return -1;
    }
    try {
        handle->host->resolve_auth_response(req_id, cap_status, raw);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

char* mza_host_take_pending_media_commands_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        return alloc_c_string(handle->host->take_pending_media_commands_json().dump(false));
    } catch (...) {
        return alloc_c_string("[]");
    }
}

int32_t mza_host_resolve_media_response(
    MzaHostHandle* handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char* snapshot_json) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    const char* raw = snapshot_json ? snapshot_json : "{}";
    if (!mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(raw), std::strlen(raw))) {
        handle->last_error = "Invalid snapshot_json UTF-8";
        try {
            handle->host->resolve_media_response(
                req_id,
                mezon::capp::cap_status::HOST_ERROR,
                "Invalid snapshot UTF-8");
        } catch (...) {
        }
        return -1;
    }
    try {
        handle->host->resolve_media_response(req_id, cap_status, raw);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_set_voice_session_json(MzaHostHandle* handle, const char* snapshot_json) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    const char* raw = snapshot_json ? snapshot_json : "{}";
    if (!mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(raw), std::strlen(raw))) {
        handle->last_error = "Invalid snapshot_json UTF-8";
        return -1;
    }
    try {
        handle->host->set_voice_session_json(raw);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_tick_timers(MzaHostHandle* handle, uint64_t elapsed_ms) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        return handle->host->tick_timers(elapsed_ms);
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int64_t mza_host_next_timer_delay_ms(const MzaHostHandle* handle) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return -1;
    try {
        return handle->host->next_timer_delay_ms();
    } catch (...) {
        return -1;
    }
}

uint64_t mza_host_state_version(const MzaHostHandle* handle) {
    if (!handle) return 0;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return 0;
    return handle->host->state_version();
}

uint8_t* mza_host_invoke_wasm(
    MzaHostHandle* handle,
    const char* fn_name,
    const uint8_t* input_ptr,
    size_t input_len,
    size_t* out_len) {
    if (!handle || !out_len) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    *out_len = 0;
    if (!fn_name || !mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(fn_name), std::strlen(fn_name))) {
        handle->last_error = "Invalid wasm fn_name";
        return nullptr;
    }
    if (!handle->host) { handle->last_error = "Host not initialized"; return nullptr; }
    try {
        const uint8_t* ptr = (input_ptr && input_len > 0) ? input_ptr : nullptr;
        size_t len = (ptr ? input_len : 0);
        auto bytes = handle->host->invoke_wasm_compute(fn_name, ptr, len);
        return alloc_bytes(bytes, out_len);
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return nullptr;
    }
}

int32_t mza_host_set_platform(MzaHostHandle* handle, uint8_t platform_kind) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    switch (platform_kind) {
        case 0: handle->platform = mezon::capp::HostPlatformKind::Desktop; break;
        case 1: handle->platform = mezon::capp::HostPlatformKind::Ios; break;
        case 2: handle->platform = mezon::capp::HostPlatformKind::Android; break;
        case 3: handle->platform = mezon::capp::HostPlatformKind::Web; break;
        default:
            handle->last_error = "Invalid platform_kind";
            return -1;
    }
    if (handle->host) {
        handle->host->payments.set_platform(handle->platform);
        handle->host->wallet.set_platform(handle->platform);
    }
    return 0;
}

int32_t mza_host_set_signature_policy(
    MzaHostHandle* handle,
    uint8_t require_developer_sig,
    uint8_t require_registry_sig) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    handle->require_developer_sig = require_developer_sig ? 1 : 0;
    handle->require_registry_sig = require_registry_sig ? 1 : 0;
    handle->signature_policy_overridden = true;
    return 0;
}

int32_t mza_host_sync_clock(MzaHostHandle* handle, uint64_t elapsed_ms) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        handle->host->sync_clock(elapsed_ms);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_dispatch_surface_frame_tick(
    MzaHostHandle* handle,
    uint32_t node_id,
    uint32_t frame_seq,
    double timestamp_ms,
    float width_dp,
    float height_dp) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    try {
        handle->host->dispatch_surface_frame_tick(node_id, frame_seq, timestamp_ms, width_dp, height_dp);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

char* mza_host_take_pending_payment_requests_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        return alloc_c_string(handle->host->take_pending_payment_requests_json().dump(false));
    } catch (...) {
        return alloc_c_string("[]");
    }
}

int32_t mza_host_resolve_payment_response(
    MzaHostHandle* handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char* response_json) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    const char* raw = response_json ? response_json : "{}";
    if (!mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(raw), std::strlen(raw))) {
        handle->last_error = "Invalid response_json UTF-8";
        try {
            handle->host->resolve_payment_response(
                req_id,
                mezon::capp::cap_status::HOST_ERROR,
                R"({"error":"invalid_response_encoding"})");
        } catch (...) {
        }
        return -1;
    }
    try {
        handle->host->resolve_payment_response(req_id, cap_status, raw);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

int32_t mza_host_set_permission_grants_json(MzaHostHandle* handle, const char* grants_json) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    const char* raw = grants_json ? grants_json : "{}";
    if (!mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(raw), std::strlen(raw))) {
        handle->last_error = "Invalid grants_json UTF-8";
        return -1;
    }
    try {
        auto parsed = mezon::capp::parse_json(raw);
        if (!parsed.is_object()) {
            handle->last_error = "grants_json must be a JSON object";
            return -1;
        }
        handle->initial_permission_grants_json = std::string(raw);
        if (handle->host) {
            handle->host->set_permission_grants_json(raw);
        }
        handle->last_error.clear();
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

char* mza_host_take_pending_permission_requests_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        return alloc_c_string(handle->host->take_pending_permission_requests_json().dump(false));
    } catch (...) {
        return alloc_c_string("[]");
    }
}

int32_t mza_host_resolve_permission_response(
    MzaHostHandle* handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char* response_json) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    const char* raw = response_json ? response_json : "{}";
    if (!mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(raw), std::strlen(raw))) {
        handle->last_error = "Invalid response_json UTF-8";
        try {
            handle->host->resolve_permission_response(
                req_id,
                mezon::capp::cap_status::HOST_ERROR,
                R"({"error":"invalid_response_encoding"})");
        } catch (...) {
        }
        return -1;
    }
    try {
        handle->host->resolve_permission_response(req_id, cap_status, raw);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

char* mza_host_take_pending_wallet_requests_json(MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) return nullptr;
    try {
        return alloc_c_string(handle->host->take_pending_wallet_requests_json().dump(false));
    } catch (...) {
        return alloc_c_string("[]");
    }
}

int32_t mza_host_resolve_wallet_response(
    MzaHostHandle* handle,
    uint32_t req_id,
    uint16_t cap_status,
    const char* response_json) {
    if (!handle) return -1;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (!handle->host) { handle->last_error = "Host not initialized"; return -1; }
    const char* raw = response_json ? response_json : "{}";
    if (!mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(raw), std::strlen(raw))) {
        handle->last_error = "Invalid response_json UTF-8";
        try {
            handle->host->resolve_wallet_response(
                req_id,
                mezon::capp::cap_status::HOST_ERROR,
                R"({"error":"invalid_response_encoding"})");
        } catch (...) {
        }
        return -1;
    }
    try {
        handle->host->resolve_wallet_response(req_id, cap_status, raw);
        return 0;
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return -1;
    }
}

uint8_t* mza_host_read_asset(MzaHostHandle* handle, const char* asset_path, size_t* out_len) {
    if (!handle || !out_len) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    *out_len = 0;
    if (!asset_path || !mezon::capp::is_valid_utf8(reinterpret_cast<const uint8_t*>(asset_path), std::strlen(asset_path))) {
        handle->last_error = "Invalid asset path";
        return nullptr;
    }
    if (!handle->host) { handle->last_error = "Host not initialized"; return nullptr; }
    try {
        auto bytes = handle->host->read_asset(asset_path);
        return alloc_bytes(bytes, out_len);
    } catch (const std::exception& e) {
        handle->last_error = e.what();
        return nullptr;
    }
}

void mza_host_bytes_free(uint8_t* ptr, size_t) {
    std::free(ptr);
}

const char* mza_host_wasm_engine_mode(void) {
    return mezon::capp::wamr_engine_mode();
}

const char* mza_host_last_error(const MzaHostHandle* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::recursive_mutex> lock(handle->mu);
    if (handle->last_error.empty()) return nullptr;
    return handle->last_error.c_str();
}

void mza_host_string_free(char* ptr) {
    std::free(ptr);
}

}  // extern "C"
