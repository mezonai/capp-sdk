#pragma once

#include "bundle.hpp"
#include "json.hpp"
#include "kv.hpp"
#include "layout.hpp"
#include "policy.hpp"
#include "sandbox.hpp"
#include "wasm.hpp"
#include "wire.hpp"

#include <array>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace mezon::capp {

struct HostLaunchConfig {
    std::string instance_id;
    std::string user_id;
    std::string display_name;
    std::string channel_id;
    float viewport_width = 0.0f;
    float viewport_height = 0.0f;
    bool require_developer_sig = false;
    bool require_registry_sig = false;
    const std::map<std::string, std::string>* trusted_developer_keys = nullptr;
    const std::map<std::string, std::string>* trusted_registry_keys = nullptr;
    const std::vector<RevocationEntry>* revocations = nullptr;
    std::optional<std::string> auth_private_key_hex;
    std::optional<std::string> auth_public_key_hex;
    std::optional<std::string> kv_db_path;
    std::optional<std::array<uint8_t, 32>> kv_dek;
    std::optional<std::string> initial_web_app_data;
    std::optional<std::string> initial_permission_grants_json;
    HostPlatformKind platform = HostPlatformKind::Desktop;
};

inline const char* host_platform_str(HostPlatformKind p) {
    switch (p) {
        case HostPlatformKind::Web: return "web";
        case HostPlatformKind::Desktop: return "desktop";
        case HostPlatformKind::Android: return "android";
        case HostPlatformKind::Ios: return "ios";
    }
    return "desktop";
}

struct ActiveVideoTileBinding {
    uint32_t node_id = 0;
    LayoutRect rect;
    std::optional<std::string> track_id;
    bool authorized = false;
    std::string fit = "cover";
    bool mirror = false;
    std::string quality = "auto";
};

struct PendingNetRequest {
    uint32_t req_id = 0;
    std::string url;
    std::string method = "GET";
    std::map<std::string, std::string> headers;
    std::optional<std::string> body;
    uint32_t timeout_ms = 10000;
};

struct PendingAuthRequest {
    uint32_t req_id = 0;
    uint16_t method_id = 2;
    std::string audience;
    bool force_refresh = false;
};

struct PendingMediaCommand {
    uint32_t req_id = 0;
    uint16_t method_id = 0;
    std::string room_key;
    bool audio = true;
    bool video = false;
    bool enabled = false;
};

struct PendingPaymentRequest {
    uint32_t req_id = 0;
    std::string product_id;
    int64_t amount_minor = 0;
    std::string currency = "USD";
    PaymentKind kind = PaymentKind::DigitalGood;
    std::optional<PaymentProvider> requested_provider;
    std::string idempotency_key;
    uint64_t gesture_token = 0;
};

struct PendingPermissionRequest {
    uint32_t req_id = 0;
    PermissionScope scope = PermissionScope::Camera;
    std::string reason;
    uint64_t gesture_token = 0;
};

struct PendingWalletTransferRequest {
    uint32_t req_id = 0;
    WalletTransferParams params;
    PermissionStatus permission_status = PermissionStatus::Prompt;
    uint64_t gesture_token = 0;
};

JsonValue active_video_tile_binding_to_json(const ActiveVideoTileBinding& b);
JsonValue pending_net_request_to_json(const PendingNetRequest& r);
JsonValue pending_auth_request_to_json(const PendingAuthRequest& r);
JsonValue pending_media_command_to_json(const PendingMediaCommand& c);
JsonValue pending_payment_request_to_json(const PendingPaymentRequest& p);
JsonValue pending_permission_request_to_json(const PendingPermissionRequest& r);
JsonValue pending_wallet_request_to_json(const PendingWalletTransferRequest& r);

class CappHost {
public:
    CappManifest manifest;
    std::unique_ptr<WasmSandbox> sandbox;
    CappViewModel view_model;
    EncryptedKvStore kv;
    AuthTokenBroker auth;
    NetPolicyChecker net;
    ChatGestureGuard chat;
    MediaPolicyGuard media;
    PaymentsPolicyGuard payments;
    PermissionPolicyGuard permissions;
    WalletPolicyGuard wallet;
    std::optional<WasmComputeEngine> wasm_engine;
    std::string auth_public_key_hex;
    std::vector<JsonValue> posted_cards;
    std::vector<std::vector<uint8_t>> applied_commits;
    std::vector<Surface2dFrame> surface2d_frames;

    static std::unique_ptr<CappHost> from_mza_bytes(
        const uint8_t* mza_bytes,
        size_t mza_len,
        const HostLaunchConfig& cfg,
        KeyringProvider* keyring = nullptr,
        VersionCodeStore* version_store = nullptr);

    void pump_outbound();

    void set_remote_video_tracks(RemoteVideoTracksSnapshot snapshot);
    const RemoteVideoTracksSnapshot& remote_video_tracks() const { return remote_video_snapshot_; }
    std::vector<ActiveVideoTileBinding> active_video_tile_bindings() const;
    JsonValue active_video_tile_bindings_json() const;

    void press_button(uint32_t node_id);
    uint32_t commit_input_text(uint32_t node_id, const std::string& text, bool ime_composing);
    std::vector<uint8_t> read_asset(const std::string& asset_path) const;
    void dispatch_switch_change(uint32_t node_id, bool checked);
    void dispatch_submit(uint32_t node_id);
    void dispatch_visible_range(uint32_t node_id, int32_t start_index, int32_t end_index);
    void dispatch_dismiss(uint32_t node_id);
    std::vector<JsonValue> take_posted_cards();
    Surface2dFrame submit_surface2d_packet(const uint8_t* packet_bytes, size_t len);
    std::vector<Surface2dFrame> take_surface2d_frames();
    void dispatch_surface_frame_tick(uint32_t node_id, uint32_t frame_seq, double timestamp_ms,
                                     float width_dp, float height_dp);
    std::vector<uint8_t> invoke_wasm_compute(const std::string& fn_name,
                                             const uint8_t* input, size_t input_len) const;
    void update_env(float viewport_width, float viewport_height, LayoutDir dir,
                    uint8_t theme_token_set, const std::string& locale);

    std::vector<PendingNetRequest> take_pending_net_requests();
    JsonValue take_pending_net_requests_json();
    void resolve_net_response(uint32_t req_id, uint16_t status, const std::string& response_json);
    void set_host_session_web_app_data(std::string web_app_data);
    std::vector<PendingAuthRequest> take_pending_auth_requests();
    JsonValue take_pending_auth_requests_json();
    void resolve_auth_response(uint32_t req_id, uint16_t status, const std::string& response_utf8);
    std::vector<PendingMediaCommand> take_pending_media_commands();
    JsonValue take_pending_media_commands_json();
    void resolve_media_response(uint32_t req_id, uint16_t status, const std::string& snapshot_json);
    std::vector<PendingPaymentRequest> take_pending_payment_requests();
    JsonValue take_pending_payment_requests_json();
    void resolve_payment_response(uint32_t req_id, uint16_t status, const std::string& response_json);
    void set_permission_grants_json(const std::string& grants_json);
    std::vector<PendingPermissionRequest> take_pending_permission_requests();
    JsonValue take_pending_permission_requests_json();
    void resolve_permission_response(uint32_t req_id, uint16_t status, const std::string& response_json);
    std::vector<PendingWalletTransferRequest> take_pending_wallet_requests();
    JsonValue take_pending_wallet_requests_json();
    void resolve_wallet_response(uint32_t req_id, uint16_t status, const std::string& response_json);
    void set_voice_session_json(const std::string& snapshot_json);
    void sync_clock(uint64_t elapsed_ms);
    int32_t tick_timers(uint64_t elapsed_ms);
    int64_t next_timer_delay_ms() const;
    uint64_t state_version() const { return state_version_; }

    const std::unordered_map<uint32_t, LayoutRect>& layout_rects() const { return view_model.rects; }

private:
    struct InFlightPayment {
        PendingPaymentRequest req;
    };

    CappHost(
        CappManifest manifest_in,
        std::unique_ptr<WasmSandbox> sandbox_in,
        CappViewModel vm_in,
        EncryptedKvStore kv_in,
        AuthTokenBroker auth_in,
        NetPolicyChecker net_in,
        std::optional<WasmComputeEngine> wasm_in,
        std::string auth_pub_in,
        std::string user_id_in,
        std::string display_name_in,
        std::optional<std::string> initial_web_app_data_in,
        HostPlatformKind platform_in,
        uint64_t tick_timeout_ms_in,
        std::vector<uint8_t> mza_copy)
        : manifest(std::move(manifest_in)),
          sandbox(std::move(sandbox_in)),
          view_model(std::move(vm_in)),
          kv(std::move(kv_in)),
          auth(std::move(auth_in)),
          net(std::move(net_in)),
          chat(manifest.capabilities.chat_card_post),
          media(manifest.capabilities.sfu_audio_meter,
                manifest.capabilities.sfu_remote_video,
                manifest.capabilities.sfu_voice_room),
          payments(manifest.capabilities.payments, platform_in),
          permissions(manifest.capabilities.camera || manifest.capabilities.sfu_voice_room,
                      manifest.capabilities.audio || manifest.capabilities.sfu_audio_meter ||
                          manifest.capabilities.sfu_voice_room,
                      manifest.capabilities.wallet_send_token),
          wallet(manifest.capabilities.wallet_send_token, platform_in),
          wasm_engine(std::move(wasm_in)),
          auth_public_key_hex(std::move(auth_pub_in)),
          host_user_id_(std::move(user_id_in)),
          host_display_name_(std::move(display_name_in)),
          host_session_web_app_data_(std::move(initial_web_app_data_in)),
          tick_timeout_ms_(tick_timeout_ms_in),
          mza_bytes_(std::move(mza_copy)) {}

    std::vector<std::vector<uint8_t>> handle_cap_call(const uint8_t* bytes, size_t len);

    std::string host_user_id_;
    std::string host_display_name_;
    std::optional<std::string> host_session_web_app_data_;
    uint64_t tick_timeout_ms_ = 50;
    RemoteVideoTracksSnapshot remote_video_snapshot_;
    std::unordered_map<uint32_t, uint32_t> remote_video_subscriptions_;
    std::vector<PendingNetRequest> pending_net_requests_;
    std::unordered_set<uint32_t> in_flight_net_reqs_;
    std::vector<PendingAuthRequest> pending_auth_requests_;
    std::unordered_map<uint32_t, uint16_t> in_flight_auth_reqs_;
    std::vector<PendingMediaCommand> pending_media_commands_;
    std::unordered_set<uint32_t> in_flight_media_reqs_;
    std::vector<PendingPaymentRequest> pending_payment_requests_;
    std::unordered_map<uint32_t, InFlightPayment> in_flight_payment_reqs_;
    std::vector<PendingPermissionRequest> pending_permission_requests_;
    std::unordered_map<uint32_t, PendingPermissionRequest> in_flight_permission_reqs_;
    std::vector<PendingWalletTransferRequest> pending_wallet_requests_;
    std::unordered_map<uint32_t, PendingWalletTransferRequest> in_flight_wallet_reqs_;
    std::unordered_map<uint32_t, uint32_t> voice_session_subscriptions_;
    std::string voice_session_json_ =
        R"({"state":"disconnected","roomKey":null,"localMicEnabled":false,"localCameraEnabled":false,"localScreenEnabled":false,"participants":[]})";
    std::vector<uint8_t> mza_bytes_;
    std::unique_ptr<MzaReader> cached_reader_;
    uint32_t event_seq_ = 1;
    uint64_t state_version_ = 0;
};

}  // namespace mezon::capp
