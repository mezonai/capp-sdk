#pragma once

#include "bundle.hpp"
#include "json.hpp"

#include <chrono>
#include <cstdint>
#include <deque>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace mezon::capp {

class PolicyError : public std::runtime_error {
public:
    enum class Kind { Denied, SsrfBlocked, GestureRequired, RateLimited };
    Kind kind;
    PolicyError(Kind k, const std::string& msg) : std::runtime_error(msg), kind(k) {}
};

bool is_blocked_ip(std::string_view ip_str);
std::pair<std::string, std::string> extract_https_origin(std::string_view raw_url);

class NetPolicyChecker {
public:
    explicit NetPolicyChecker(std::vector<std::string> allowlist);

    std::pair<std::string, std::string> validate_url_preflight(std::string_view raw_url) const;
    void validate_target(std::string_view raw_url, const std::vector<std::string>& resolved_ips) const;

private:
    std::vector<std::string> allowlist_;
};

class AuthTokenBroker {
public:
    AuthTokenBroker(
        const CappManifest& manifest,
        std::string user_id,
        std::string channel_id,
        std::string private_key_hex);

    std::string mint_jwt(std::string_view audience) const;

private:
    std::string app_id_;
    std::string user_id_;
    std::string channel_id_;
    std::vector<std::string> audiences_;
    std::string private_key_hex_;
};

JsonValue verify_jwt_ed25519(
    std::string_view jwt,
    std::string_view public_key_hex,
    std::string_view expected_audience,
    std::optional<std::string_view> expected_issuer = std::nullopt);

class ChatGestureGuard {
public:
    explicit ChatGestureGuard(bool enabled) : enabled_(enabled) {}

    uint64_t mint_token();
    void consume_and_check(uint64_t token);
    void consume_gesture_token(uint64_t token);
    void record_post_rate_limit();

private:
    bool enabled_;
    std::mutex mu_;
    std::unordered_map<uint64_t, std::chrono::steady_clock::time_point> tokens_;
    std::deque<std::chrono::steady_clock::time_point> recent_posts_;
};

enum class RemoteVideoTrackSource { Camera, Screen };

struct RemoteVideoTrack {
    std::string track_id;
    std::string participant_scoped_id;
    std::string display_name;
    RemoteVideoTrackSource source = RemoteVideoTrackSource::Camera;
    bool enabled = false;
    bool muted = false;
    std::optional<uint32_t> width;
    std::optional<uint32_t> height;
    std::optional<bool> is_speaking;
};

struct RemoteVideoTracksSnapshot {
    bool call_active = false;
    std::vector<RemoteVideoTrack> tracks;
};

RemoteVideoTracksSnapshot remote_video_snapshot_from_json(const JsonValue& v);
JsonValue remote_video_snapshot_to_json(const RemoteVideoTracksSnapshot& snap);

class MediaPolicyGuard {
public:
    MediaPolicyGuard(
        bool sfu_audio_meter_enabled,
        bool sfu_remote_video_enabled,
        bool sfu_voice_room_enabled = false)
        : sfu_audio_meter_enabled_(sfu_audio_meter_enabled),
          sfu_remote_video_enabled_(sfu_remote_video_enabled),
          sfu_voice_room_enabled_(sfu_voice_room_enabled) {}

    void check_audio_meter_subscribe() const;
    void check_remote_video() const;
    bool is_remote_video_enabled() const { return sfu_remote_video_enabled_ || sfu_voice_room_enabled_; }
    bool is_voice_room_enabled() const { return sfu_voice_room_enabled_; }
    void check_voice_room() const;
    void check_voice_room_gesture(ChatGestureGuard& gesture_guard, uint64_t gesture_token) const;
    bool is_track_authorized(const RemoteVideoTracksSnapshot& snapshot, std::string_view track_id) const;
    void check_media_picker(ChatGestureGuard& gesture_guard, uint64_t gesture_token) const;

private:
    bool sfu_audio_meter_enabled_;
    bool sfu_remote_video_enabled_;
    bool sfu_voice_room_enabled_;
};

enum class HostPlatformKind { Web, Desktop, Android, Ios };
enum class PaymentKind { DigitalGood, Subscription, PhysicalGood };
enum class PaymentProvider { AppleIap, GooglePlayBilling, MezonWebCheckout };

inline const char* payment_provider_str(PaymentProvider p) {
    switch (p) {
        case PaymentProvider::AppleIap: return "apple_iap";
        case PaymentProvider::GooglePlayBilling: return "google_play_billing";
        case PaymentProvider::MezonWebCheckout: return "mezon_web_checkout";
    }
    return "mezon_web_checkout";
}

struct PaymentAuthResult {
    PaymentProvider provider;
    std::string tx_id;
    bool cached = false;
};

class PaymentsPolicyGuard {
public:
    PaymentsPolicyGuard(bool enabled, HostPlatformKind platform)
        : enabled_(enabled), platform_(platform) {}

    void set_platform(HostPlatformKind platform) { platform_ = platform; }
    HostPlatformKind platform() const { return platform_; }

    PaymentAuthResult authorize_purchase(
        ChatGestureGuard& gesture_guard,
        uint64_t gesture_token,
        std::string_view product_id,
        int64_t amount_minor,
        PaymentKind kind,
        std::optional<PaymentProvider> requested_provider,
        const std::string& idempotency_key,
        bool user_confirmed);

private:
    bool enabled_;
    HostPlatformKind platform_;
    std::mutex mu_;
    std::unordered_map<std::string, std::string> completed_receipts_;
};

enum class PermissionScope { Camera, Audio, WalletSendToken };
enum class PermissionStatus { Undeclared, Prompt, Granted, Denied };
enum class PermissionGrantMode { Once, Always, Denied };

inline const char* permission_scope_str(PermissionScope s) {
    switch (s) {
        case PermissionScope::Camera: return "camera";
        case PermissionScope::Audio: return "audio";
        case PermissionScope::WalletSendToken: return "wallet.send_token";
    }
    return "camera";
}

inline std::optional<PermissionScope> parse_permission_scope(std::string_view s) {
    if (s == "camera") return PermissionScope::Camera;
    if (s == "audio") return PermissionScope::Audio;
    if (s == "wallet.send_token") return PermissionScope::WalletSendToken;
    return std::nullopt;
}

inline const char* permission_status_str(PermissionStatus s) {
    switch (s) {
        case PermissionStatus::Undeclared: return "undeclared";
        case PermissionStatus::Prompt: return "prompt";
        case PermissionStatus::Granted: return "granted";
        case PermissionStatus::Denied: return "denied";
    }
    return "undeclared";
}

inline const char* permission_mode_str(PermissionGrantMode m) {
    switch (m) {
        case PermissionGrantMode::Once: return "once";
        case PermissionGrantMode::Always: return "always";
        case PermissionGrantMode::Denied: return "denied";
    }
    return "denied";
}

class PermissionPolicyGuard {
public:
    PermissionPolicyGuard(bool camera_declared, bool audio_declared, bool wallet_declared)
        : camera_declared_(camera_declared),
          audio_declared_(audio_declared),
          wallet_declared_(wallet_declared) {}

    bool is_declared(PermissionScope scope) const;
    PermissionStatus status(PermissionScope scope) const;
    PermissionGrantMode mode(PermissionScope scope) const;
    void set_grant(PermissionScope scope, bool granted, PermissionGrantMode mode);
    void revoke(PermissionScope scope);
    void consume_if_once(PermissionScope scope);

private:
    bool camera_declared_;
    bool audio_declared_;
    bool wallet_declared_;
    mutable std::mutex mu_;
    std::unordered_map<int, std::pair<PermissionStatus, PermissionGrantMode>> grants_;
};

enum class WalletTransferPurpose { P2p, Tip, PhysicalGood, DigitalGood };

inline const char* wallet_purpose_str(WalletTransferPurpose p) {
    switch (p) {
        case WalletTransferPurpose::P2p: return "p2p";
        case WalletTransferPurpose::Tip: return "tip";
        case WalletTransferPurpose::PhysicalGood: return "physical_good";
        case WalletTransferPurpose::DigitalGood: return "digital_good";
    }
    return "p2p";
}

inline std::optional<WalletTransferPurpose> parse_wallet_purpose(std::string_view s) {
    if (s == "p2p") return WalletTransferPurpose::P2p;
    if (s == "tip") return WalletTransferPurpose::Tip;
    if (s == "physical_good") return WalletTransferPurpose::PhysicalGood;
    if (s == "digital_good") return WalletTransferPurpose::DigitalGood;
    return std::nullopt;
}

struct WalletTransferParams {
    std::string recipient_id;
    std::string amount;
    std::string token = "MEZON";
    WalletTransferPurpose purpose = WalletTransferPurpose::P2p;
    std::string memo;
    std::string idempotency_key;
};

struct WalletTransferReceipt {
    std::string transaction_id;
    std::string tx_hash;
    WalletTransferParams params;
    uint64_t timestamp_ms = 0;
    bool cached = false;
};

class WalletPolicyGuard {
public:
    WalletPolicyGuard(bool enabled, HostPlatformKind platform)
        : enabled_(enabled), platform_(platform) {}

    void set_platform(HostPlatformKind platform) { platform_ = platform; }
    HostPlatformKind platform() const { return platform_; }
    bool enabled() const { return enabled_; }

    void validate_transfer_params(const WalletTransferParams& params) const;
    std::string fingerprint(const WalletTransferParams& params) const;
    std::optional<WalletTransferReceipt> find_cached_receipt(const WalletTransferParams& params) const;
    WalletTransferReceipt record_confirmed_transfer(
        const WalletTransferParams& params,
        const std::string& tx_id_override = "",
        const std::string& tx_hash_override = "",
        uint64_t timestamp_ms_override = 0);
    WalletTransferReceipt authorize_transfer(
        ChatGestureGuard& gesture_guard,
        PermissionPolicyGuard& permissions,
        uint64_t gesture_token,
        const WalletTransferParams& params,
        bool user_confirmed,
        const std::string& tx_id_override = "",
        const std::string& tx_hash_override = "");

private:
    bool enabled_;
    HostPlatformKind platform_;
    mutable std::mutex mu_;
    std::unordered_map<std::string, std::pair<std::string, WalletTransferReceipt>> receipts_;
};

enum class WebViewPlacement { Inline, Stage, Modal };

class WebViewStageGuard {
public:
    void open_stage(const CappManifest& manifest, const std::string& instance_id, WebViewPlacement placement);
    void close_stage(std::string_view instance_id);

private:
    std::mutex mu_;
    std::optional<std::string> active_instance_id_;
};

}  // namespace mezon::capp
