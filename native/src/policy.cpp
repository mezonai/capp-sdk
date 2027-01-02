#include "policy.hpp"
#include "crypto.hpp"

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#endif

#include <algorithm>
#include <cstring>
#include <ctime>

namespace mezon::capp {

namespace {

bool is_blocked_ipv4_bytes(const uint8_t o[4]) {
    return o[0] == 0 ||
           o[0] == 10 ||
           o[0] == 127 ||
           (o[0] == 169 && o[1] == 254) ||
           (o[0] == 172 && o[1] >= 16 && o[1] <= 31) ||
           (o[0] == 192 && o[1] == 168) ||
           (o[0] == 100 && o[1] >= 64 && o[1] <= 127) ||
           o[0] >= 224;
}

bool is_dotted_quad_ipv4(std::string_view h) {
    int dots = 0;
    int seg_digits = 0;
    for (unsigned char c : h) {
        if (c == '.') {
            if (seg_digits == 0) return false;
            ++dots;
            seg_digits = 0;
        } else if (c >= '0' && c <= '9') {
            ++seg_digits;
            if (seg_digits > 3) return false;
        } else {
            return false;
        }
    }
    return dots == 3 && seg_digits > 0;
}

bool parse_ip_check_literal(std::string_view host, bool* out_is_ip) {
    std::string h(host);
    // Reject ambiguous IPv4 integer/hex/octal/short-form literals if numeric/hex-looking.
    if (!h.empty() && std::isdigit(static_cast<unsigned char>(h.front())) && h.find(':') == std::string::npos) {
        if (!is_dotted_quad_ipv4(h)) {
            bool all_num_or_dot_or_hex = true;
            for (unsigned char c : h) {
                if (!(std::isxdigit(c) || c == '.' || c == 'x' || c == 'X')) {
                    all_num_or_dot_or_hex = false;
                    break;
                }
            }
            if (all_num_or_dot_or_hex) {
                if (out_is_ip) *out_is_ip = true;
                return true;
            }
        }
    }
    struct in_addr v4{};
    if (inet_pton(AF_INET, h.c_str(), &v4) == 1) {
        if (out_is_ip) *out_is_ip = true;
        uint8_t o[4];
        std::memcpy(o, &v4, 4);
        return is_blocked_ipv4_bytes(o);
    }
    struct in6_addr v6{};
    if (inet_pton(AF_INET6, h.c_str(), &v6) == 1) {
        if (out_is_ip) *out_is_ip = true;
        const uint8_t* b = v6.s6_addr;
        bool all_zero = true;
        for (int i = 0; i < 16; ++i) {
            if (b[i] != 0) { all_zero = false; break; }
        }
        if (all_zero) return true;  // ::
        bool is_loopback = true;
        for (int i = 0; i < 15; ++i) {
            if (b[i] != 0) { is_loopback = false; break; }
        }
        if (is_loopback && b[15] == 1) return true;  // ::1
        if (b[0] == 0xFF) return true;               // ff00::/8 multicast

        // ::/96 deprecated IPv4-compatible
        bool zero_96 = true;
        for (int i = 0; i < 12; ++i) {
            if (b[i] != 0) { zero_96 = false; break; }
        }
        if (zero_96) return is_blocked_ipv4_bytes(b + 12);

        // ::ffff:0:0/96 IPv4-mapped
        bool v4_mapped = true;
        for (int i = 0; i < 10; ++i) {
            if (b[i] != 0) { v4_mapped = false; break; }
        }
        if (v4_mapped && b[10] == 0xFF && b[11] == 0xFF) {
            return is_blocked_ipv4_bytes(b + 12);
        }
        // ::ffff:0:0:0/96 IPv4-translated (SIIT)
        bool v4_translated = true;
        for (int i = 0; i < 8; ++i) {
            if (b[i] != 0) { v4_translated = false; break; }
        }
        if (v4_translated && b[8] == 0xFF && b[9] == 0xFF && b[10] == 0 && b[11] == 0) {
            return is_blocked_ipv4_bytes(b + 12);
        }
        // 64:ff9b::/96 NAT64 well-known
        if (b[0] == 0x00 && b[1] == 0x64 && b[2] == 0xFF && b[3] == 0x9B) {
            bool nat64_wk = true;
            for (int i = 4; i < 12; ++i) {
                if (b[i] != 0) { nat64_wk = false; break; }
            }
            if (nat64_wk) return is_blocked_ipv4_bytes(b + 12);
            // 64:ff9b:1::/48 NAT64 local-use
            if (b[4] == 0x00 && b[5] == 0x01) return true;
        }
        uint16_t seg0 = (static_cast<uint16_t>(b[0]) << 8) | b[1];
        if (seg0 == 0x2002) {  // 2002::/16 6to4 embeds IPv4 in bytes 2..5
            return is_blocked_ipv4_bytes(b + 2);
        }
        if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x00 && b[3] == 0x00) {
            // 2001::/32 Teredo embeds inverted IPv4 in bytes 12..15
            uint8_t teredo_v4[4] = {
                static_cast<uint8_t>(b[12] ^ 0xFF),
                static_cast<uint8_t>(b[13] ^ 0xFF),
                static_cast<uint8_t>(b[14] ^ 0xFF),
                static_cast<uint8_t>(b[15] ^ 0xFF),
            };
            if (is_blocked_ipv4_bytes(teredo_v4)) return true;
        }
        if ((seg0 & 0xFE00) == 0xFC00) return true;  // fc00::/7 ULA
        if ((seg0 & 0xFFC0) == 0xFE80) return true;  // fe80::/10 link-local
        if ((seg0 & 0xFFC0) == 0xFEC0) return true;  // fec0::/10 deprecated site-local
        return false;
    }
    if (out_is_ip) *out_is_ip = false;
    return false;
}

}  // namespace

bool is_blocked_ip(std::string_view ip_str) {
    bool is_ip = false;
    bool blocked = parse_ip_check_literal(ip_str, &is_ip);
    return !is_ip || blocked;
}

std::pair<std::string, std::string> extract_https_origin(std::string_view raw_url) {
    for (unsigned char c : raw_url) {
        if (c <= 0x20 || c == 0x7F || c == '\\') {
            throw PolicyError(PolicyError::Kind::Denied, "Invalid characters in URL");
        }
    }
    if (raw_url.rfind("https://", 0) != 0) {
        throw PolicyError(PolicyError::Kind::Denied,
                          "Only https:// URLs permitted: " + std::string(raw_url));
    }
    std::string_view rest = raw_url.substr(8);
    size_t end_pos = rest.find_first_of("/?#");
    std::string_view host_port = (end_pos == std::string_view::npos) ? rest : rest.substr(0, end_pos);
    if (host_port.empty() || host_port.find('@') != std::string_view::npos) {
        throw PolicyError(PolicyError::Kind::Denied,
                          "Malformed authority in URL: " + std::string(raw_url));
    }
    std::string_view raw_host;
    std::string_view raw_port;
    bool is_bracketed_v6 = false;
    if (host_port.front() == '[') {
        size_t close = host_port.find(']');
        if (close == std::string_view::npos) {
            throw PolicyError(PolicyError::Kind::Denied, "Malformed IPv6 authority in URL");
        }
        is_bracketed_v6 = true;
        raw_host = host_port.substr(1, close - 1);
        std::string_view tail = host_port.substr(close + 1);
        if (!tail.empty()) {
            if (tail.front() != ':') {
                throw PolicyError(PolicyError::Kind::Denied, "Malformed port in IPv6 authority");
            }
            raw_port = tail.substr(1);
        }
    } else {
        size_t colon = host_port.find(':');
        if (colon != std::string_view::npos) {
            raw_host = host_port.substr(0, colon);
            raw_port = host_port.substr(colon + 1);
        } else {
            raw_host = host_port;
        }
    }

    while (!raw_host.empty() && raw_host.back() == '.') {
        raw_host.remove_suffix(1);
    }
    if (raw_host.empty()) {
        throw PolicyError(PolicyError::Kind::Denied, "Missing host in URL");
    }

    std::string lower_host;
    lower_host.reserve(raw_host.size());
    for (unsigned char c : raw_host) {
        lower_host.push_back(static_cast<char>(std::tolower(c)));
    }

    int port = -1;
    if (!raw_port.empty() || host_port.find(':') != std::string_view::npos) {
        if (!is_bracketed_v6 || host_port.find("]:") != std::string_view::npos) {
            if (raw_port.empty() || raw_port.size() > 5) {
                throw PolicyError(PolicyError::Kind::Denied, "Invalid port in URL");
            }
            int parsed = 0;
            for (unsigned char c : raw_port) {
                if (c < '0' || c > '9') {
                    throw PolicyError(PolicyError::Kind::Denied, "Invalid port in URL");
                }
                parsed = parsed * 10 + (c - '0');
            }
            if (parsed <= 0 || parsed > 65535) {
                throw PolicyError(PolicyError::Kind::Denied, "Port out of range in URL");
            }
            if (parsed != 443) {
                port = parsed;
            }
        }
    }

    std::string origin = "https://";
    if (is_bracketed_v6 || lower_host.find(':') != std::string::npos) {
        origin += "[" + lower_host + "]";
    } else {
        origin += lower_host;
    }
    if (port > 0) {
        origin += ":" + std::to_string(port);
    }
    return {std::move(origin), std::move(lower_host)};
}

NetPolicyChecker::NetPolicyChecker(std::vector<std::string> allowlist) {
    allowlist_.reserve(allowlist.size());
    for (const auto& entry : allowlist) {
        try {
            auto [origin, host] = extract_https_origin(entry);
            (void)host;
            if (std::find(allowlist_.begin(), allowlist_.end(), origin) == allowlist_.end()) {
                allowlist_.push_back(std::move(origin));
            }
        } catch (const PolicyError&) {
            // Skip malformed allowlist entries fail-closed.
        }
    }
}

std::pair<std::string, std::string> NetPolicyChecker::validate_url_preflight(
    std::string_view raw_url) const {
    auto [origin, lower_host] = extract_https_origin(raw_url);
    if (std::find(allowlist_.begin(), allowlist_.end(), origin) == allowlist_.end()) {
        throw PolicyError(PolicyError::Kind::Denied,
                          "Origin '" + origin + "' not in network_allowlist");
    }
    auto ends_with = [](const std::string& s, std::string_view suf) {
        return s.size() >= suf.size() && s.compare(s.size() - suf.size(), suf.size(), suf) == 0;
    };
    if (lower_host == "localhost" || ends_with(lower_host, ".localhost") ||
        ends_with(lower_host, ".local") || ends_with(lower_host, ".internal")) {
        throw PolicyError(PolicyError::Kind::SsrfBlocked, "Blocked local host " + lower_host);
    }
    bool literal_is_ip = false;
    bool literal_blocked = parse_ip_check_literal(lower_host, &literal_is_ip);
    if (literal_is_ip && literal_blocked) {
        throw PolicyError(PolicyError::Kind::SsrfBlocked, "Blocked literal IP " + lower_host);
    }
    return {std::move(origin), std::move(lower_host)};
}

void NetPolicyChecker::validate_target(
    std::string_view raw_url, const std::vector<std::string>& resolved_ips) const {
    auto [origin, host] = validate_url_preflight(raw_url);
    (void)origin;
    if (resolved_ips.empty()) {
        throw PolicyError(PolicyError::Kind::SsrfBlocked,
                          "DNS resolved to empty IPs for " + host);
    }
    for (const auto& ip : resolved_ips) {
        if (is_blocked_ip(ip)) {
            throw PolicyError(PolicyError::Kind::SsrfBlocked,
                              "DNS resolved to blocked IP " + ip + " for " + host);
        }
    }
}

AuthTokenBroker::AuthTokenBroker(
    const CappManifest& manifest,
    std::string user_id,
    std::string channel_id,
    std::string private_key_hex)
    : app_id_(manifest.id),
      user_id_(std::move(user_id)),
      channel_id_(std::move(channel_id)),
      audiences_(manifest.capabilities.auth_audiences),
      private_key_hex_(std::move(private_key_hex)) {}

std::string AuthTokenBroker::mint_jwt(std::string_view audience) const {
    if (std::find(audiences_.begin(), audiences_.end(), audience) == audiences_.end()) {
        throw PolicyError(PolicyError::Kind::Denied,
                          "Audience '" + std::string(audience) + "' not in auth_audiences");
    }
    uint64_t now = static_cast<uint64_t>(std::time(nullptr));
    std::string sub_in = app_id_ + ":" + user_id_;
    auto sub_hash = sha256_bytes(reinterpret_cast<const uint8_t*>(sub_in.data()), sub_in.size());
    std::string pairwise_sub = hex_encode(sub_hash.data(), sub_hash.size());

    static constexpr const char kHdr[] = R"({"alg":"EdDSA","typ":"JWT"})";
    std::string header = base64url_encode_nopad(
        reinterpret_cast<const uint8_t*>(kHdr), std::strlen(kHdr));

    JsonValue claims = JsonValue::object();
    claims.set("iss", JsonValue("https://auth.mezon.ai"));
    claims.set("sub", JsonValue(pairwise_sub));
    claims.set("app_id", JsonValue(app_id_));
    claims.set("channel_id", JsonValue(channel_id_));
    claims.set("aud", JsonValue(std::string(audience)));
    claims.set("iat", JsonValue(now));
    claims.set("exp", JsonValue(now + 300));
    std::string payload_json = claims.dump(false);
    std::string payload = base64url_encode_nopad(
        reinterpret_cast<const uint8_t*>(payload_json.data()), payload_json.size());

    std::string signing_input = header + "." + payload;
    auto sig = sign_ed25519(
        reinterpret_cast<const uint8_t*>(signing_input.data()),
        signing_input.size(),
        private_key_hex_);
    return signing_input + "." + base64url_encode_nopad(sig.data(), sig.size());
}

JsonValue verify_jwt_ed25519(
    std::string_view jwt,
    std::string_view public_key_hex,
    std::string_view expected_audience,
    std::optional<std::string_view> expected_issuer) {
    size_t d1 = jwt.find('.');
    if (d1 == std::string_view::npos) throw PolicyError(PolicyError::Kind::Denied, "Malformed JWT");
    size_t d2 = jwt.find('.', d1 + 1);
    if (d2 == std::string_view::npos || jwt.find('.', d2 + 1) != std::string_view::npos) {
        throw PolicyError(PolicyError::Kind::Denied, "Malformed JWT");
    }
    std::vector<uint8_t> header_bytes;
    try {
        header_bytes = base64url_decode_nopad(jwt.substr(0, d1));
    } catch (const std::exception& e) {
        throw PolicyError(PolicyError::Kind::Denied, e.what());
    }
    JsonValue header = parse_json(std::string_view(
        reinterpret_cast<const char*>(header_bytes.data()), header_bytes.size()));
    const auto* alg = header.get("alg");
    if (!alg || !alg->is_string() || alg->as_string() != "EdDSA") {
        throw PolicyError(PolicyError::Kind::Denied, "JWT alg must be EdDSA");
    }

    std::string_view signing_input = jwt.substr(0, d2);
    std::vector<uint8_t> sig;
    try {
        sig = base64url_decode_nopad(jwt.substr(d2 + 1));
    } catch (const std::exception& e) {
        throw PolicyError(PolicyError::Kind::Denied, e.what());
    }
    if (!verify_ed25519(
            reinterpret_cast<const uint8_t*>(signing_input.data()),
            signing_input.size(),
            sig.data(),
            sig.size(),
            public_key_hex)) {
        throw PolicyError(PolicyError::Kind::Denied, "Invalid JWT signature");
    }
    std::vector<uint8_t> payload_bytes;
    try {
        payload_bytes = base64url_decode_nopad(jwt.substr(d1 + 1, d2 - d1 - 1));
    } catch (const std::exception& e) {
        throw PolicyError(PolicyError::Kind::Denied, e.what());
    }
    JsonValue claims = parse_json(std::string_view(
        reinterpret_cast<const char*>(payload_bytes.data()), payload_bytes.size()));
    if (!claims.is_object()) {
        throw PolicyError(PolicyError::Kind::Denied, "JWT claims must be object");
    }
    const auto* aud = claims.get("aud");
    if (!aud || !aud->is_string() || aud->as_string() != expected_audience) {
        throw PolicyError(PolicyError::Kind::Denied, "JWT audience mismatch");
    }
    int64_t now_sec = static_cast<int64_t>(std::time(nullptr));
    const auto* exp = claims.get("exp");
    if (!exp || !exp->is_number()) {
        throw PolicyError(PolicyError::Kind::Denied, "JWT missing numeric exp");
    }
    if (now_sec > exp->as_i64(0)) {
        throw PolicyError(PolicyError::Kind::Denied, "JWT expired");
    }
    if (const auto* nbf = claims.get("nbf")) {
        if (!nbf->is_number() || now_sec < nbf->as_i64(0)) {
            throw PolicyError(PolicyError::Kind::Denied, "JWT not yet valid");
        }
    }
    if (expected_issuer.has_value()) {
        const auto* iss = claims.get("iss");
        if (!iss || !iss->is_string() || iss->as_string() != *expected_issuer) {
            throw PolicyError(PolicyError::Kind::Denied, "JWT issuer mismatch");
        }
    }
    return claims;
}

uint64_t ChatGestureGuard::mint_token() {
    uint8_t buf[8]{};
    random_bytes(buf, sizeof(buf));
    uint64_t tok = 0;
    for (int i = 0; i < 8; ++i) tok |= static_cast<uint64_t>(buf[i]) << (i * 8);
    if (tok == 0) tok = 1;
    auto now = std::chrono::steady_clock::now();
    std::lock_guard<std::mutex> lock(mu_);
    for (auto it = tokens_.begin(); it != tokens_.end();) {
        if (now - it->second > std::chrono::seconds(5)) {
            it = tokens_.erase(it);
        } else {
            ++it;
        }
    }
    tokens_.emplace(tok, now);
    return tok;
}

void ChatGestureGuard::consume_gesture_token(uint64_t token) {
    if (token == 0) {
        throw PolicyError(PolicyError::Kind::GestureRequired, "Missing user_gesture_token");
    }
    auto now = std::chrono::steady_clock::now();
    std::lock_guard<std::mutex> lock(mu_);
    auto it = tokens_.find(token);
    if (it == tokens_.end()) {
        throw PolicyError(PolicyError::Kind::GestureRequired, "Unknown or replayed gesture token");
    }
    auto issued = it->second;
    tokens_.erase(it);
    for (auto sit = tokens_.begin(); sit != tokens_.end();) {
        if (now - sit->second > std::chrono::seconds(5)) {
            sit = tokens_.erase(sit);
        } else {
            ++sit;
        }
    }
    if (now - issued > std::chrono::seconds(5)) {
        throw PolicyError(PolicyError::Kind::GestureRequired, "Expired user_gesture_token");
    }
}

void ChatGestureGuard::record_post_rate_limit() {
    auto now = std::chrono::steady_clock::now();
    std::lock_guard<std::mutex> lock(mu_);
    while (!recent_posts_.empty() && now - recent_posts_.front() > std::chrono::seconds(10)) {
        recent_posts_.pop_front();
    }
    if (recent_posts_.size() >= 5) {
        throw PolicyError(PolicyError::Kind::RateLimited, "Chat post rate limit exceeded");
    }
    recent_posts_.push_back(now);
}

void ChatGestureGuard::consume_and_check(uint64_t token) {
    if (!enabled_) {
        throw PolicyError(PolicyError::Kind::Denied, "chat_card_post disabled in manifest");
    }
    consume_gesture_token(token);
    record_post_rate_limit();
}

RemoteVideoTracksSnapshot remote_video_snapshot_from_json(const JsonValue& v) {
    if (!v.is_object()) throw std::runtime_error("RemoteVideoTracksSnapshot must be JSON object");
    RemoteVideoTracksSnapshot snap;
    if (const auto* ca = v.get("callActive")) snap.call_active = ca->as_bool();
    if (const auto* tr = v.get("tracks")) {
        if (!tr->is_array()) throw std::runtime_error("tracks must be array");
        for (const auto& item : tr->as_array()) {
            if (!item.is_object()) throw std::runtime_error("track entry must be object");
            RemoteVideoTrack t;
            auto req_s = [&](const char* k) -> std::string {
                const auto* f = item.get(k);
                if (!f || !f->is_string()) throw std::runtime_error(std::string("Missing string track.") + k);
                return f->as_string();
            };
            t.track_id = req_s("trackId");
            t.participant_scoped_id = req_s("participantScopedId");
            t.display_name = req_s("displayName");
            std::string src = req_s("source");
            if (src == "camera") t.source = RemoteVideoTrackSource::Camera;
            else if (src == "screen") t.source = RemoteVideoTrackSource::Screen;
            else throw std::runtime_error("Invalid track source: " + src);
            t.enabled = item.get("enabled") ? item.get("enabled")->as_bool() : false;
            t.muted = item.get("muted") ? item.get("muted")->as_bool() : false;
            if (const auto* w = item.get("width"); w && w->is_number()) {
                t.width = static_cast<uint32_t>(w->as_u64());
            }
            if (const auto* h = item.get("height"); h && h->is_number()) {
                t.height = static_cast<uint32_t>(h->as_u64());
            }
            if (const auto* sp = item.get("isSpeaking"); sp && sp->is_bool()) {
                t.is_speaking = sp->as_bool();
            }
            snap.tracks.push_back(std::move(t));
        }
    }
    return snap;
}

JsonValue remote_video_snapshot_to_json(const RemoteVideoTracksSnapshot& snap) {
    JsonValue obj = JsonValue::object();
    obj.set("callActive", JsonValue(snap.call_active));
    JsonValue arr = JsonValue::array();
    for (const auto& t : snap.tracks) {
        JsonValue to = JsonValue::object();
        to.set("trackId", JsonValue(t.track_id));
        to.set("participantScopedId", JsonValue(t.participant_scoped_id));
        to.set("displayName", JsonValue(t.display_name));
        to.set("source", JsonValue(t.source == RemoteVideoTrackSource::Screen ? "screen" : "camera"));
        to.set("enabled", JsonValue(t.enabled));
        to.set("muted", JsonValue(t.muted));
        if (t.width.has_value()) to.set("width", JsonValue(*t.width));
        if (t.height.has_value()) to.set("height", JsonValue(*t.height));
        if (t.is_speaking.has_value()) to.set("isSpeaking", JsonValue(*t.is_speaking));
        arr.push_back(std::move(to));
    }
    obj.set("tracks", std::move(arr));
    return obj;
}

void MediaPolicyGuard::check_audio_meter_subscribe() const {
    if (!sfu_audio_meter_enabled_) {
        throw PolicyError(PolicyError::Kind::Denied, "sfu_audio_meter disabled in manifest");
    }
}

void MediaPolicyGuard::check_remote_video() const {
    if (!sfu_remote_video_enabled_ && !sfu_voice_room_enabled_) {
        throw PolicyError(PolicyError::Kind::Denied, "sfu_remote_video disabled in manifest");
    }
}

void MediaPolicyGuard::check_voice_room() const {
    if (!sfu_voice_room_enabled_) {
        throw PolicyError(PolicyError::Kind::Denied, "sfu_voice_room disabled in manifest");
    }
}

void MediaPolicyGuard::check_voice_room_gesture(
    ChatGestureGuard& gesture_guard, uint64_t gesture_token) const {
    gesture_guard.consume_gesture_token(gesture_token);
}

bool MediaPolicyGuard::is_track_authorized(
    const RemoteVideoTracksSnapshot& snapshot, std::string_view track_id) const {
    if ((!sfu_remote_video_enabled_ && !sfu_voice_room_enabled_) || !snapshot.call_active || track_id.empty()) {
        return false;
    }
    for (const auto& t : snapshot.tracks) {
        if (t.enabled && !t.muted && t.track_id == track_id) {
            return true;
        }
    }
    return false;
}

void MediaPolicyGuard::check_media_picker(
    ChatGestureGuard& gesture_guard, uint64_t gesture_token) const {
    gesture_guard.consume_gesture_token(gesture_token);
}

PaymentAuthResult PaymentsPolicyGuard::authorize_purchase(
    ChatGestureGuard& gesture_guard,
    uint64_t gesture_token,
    std::string_view product_id,
    int64_t amount_minor,
    PaymentKind kind,
    std::optional<PaymentProvider> requested_provider,
    const std::string& idempotency_key,
    bool user_confirmed) {
    if (!enabled_) {
        throw PolicyError(PolicyError::Kind::Denied, "payments disabled in manifest");
    }
    gesture_guard.consume_gesture_token(gesture_token);
    if (product_id.empty() || amount_minor <= 0 || idempotency_key.empty()) {
        throw PolicyError(PolicyError::Kind::Denied, "Invalid purchase parameters");
    }

    PaymentProvider required = PaymentProvider::MezonWebCheckout;
    if (platform_ == HostPlatformKind::Ios) required = PaymentProvider::AppleIap;
    else if (platform_ == HostPlatformKind::Android) required = PaymentProvider::GooglePlayBilling;

    PaymentProvider effective = requested_provider.value_or(required);
    if ((platform_ == HostPlatformKind::Ios || platform_ == HostPlatformKind::Android) &&
        (kind == PaymentKind::DigitalGood || kind == PaymentKind::Subscription) &&
        effective != required) {
        throw PolicyError(PolicyError::Kind::Denied,
                          std::string("Store compliance requires '") +
                          payment_provider_str(required) + "' for digital goods/subscriptions");
    }

    std::lock_guard<std::mutex> lock(mu_);
    auto it = completed_receipts_.find(idempotency_key);
    if (it != completed_receipts_.end()) {
        return PaymentAuthResult{effective, it->second, true};
    }
    if (!user_confirmed) {
        throw PolicyError(PolicyError::Kind::Denied, "User did not confirm host payment sheet");
    }
    auto ns = std::chrono::duration_cast<std::chrono::nanoseconds>(
                  std::chrono::steady_clock::now().time_since_epoch())
                  .count();
    std::string tx_id = std::string("tx_") + payment_provider_str(effective) + "_" + std::to_string(ns);
    completed_receipts_.emplace(idempotency_key, tx_id);
    return PaymentAuthResult{effective, std::move(tx_id), false};
}

void WebViewStageGuard::open_stage(
    const CappManifest& manifest, const std::string& instance_id, WebViewPlacement placement) {
    if (manifest.ui_mode != UiMode::Webview) {
        throw PolicyError(PolicyError::Kind::Denied, "WebView stage requires ui_mode == 'webview'");
    }
    if (placement == WebViewPlacement::Inline) {
        throw PolicyError(PolicyError::Kind::Denied,
                          "WebView apps cannot be mounted inline in chat; use 'stage' or 'modal'");
    }
    std::lock_guard<std::mutex> lock(mu_);
    if (active_instance_id_.has_value()) {
        throw PolicyError(PolicyError::Kind::Denied,
                          "Single active WebView stage limit reached (" + *active_instance_id_ + ")");
    }
    active_instance_id_ = instance_id;
}

void WebViewStageGuard::close_stage(std::string_view instance_id) {
    std::lock_guard<std::mutex> lock(mu_);
    if (active_instance_id_.has_value() && *active_instance_id_ == instance_id) {
        active_instance_id_.reset();
    }
}

bool PermissionPolicyGuard::is_declared(PermissionScope scope) const {
    switch (scope) {
        case PermissionScope::Camera: return camera_declared_;
        case PermissionScope::Audio: return audio_declared_;
        case PermissionScope::WalletSendToken: return wallet_declared_;
    }
    return false;
}

PermissionStatus PermissionPolicyGuard::status(PermissionScope scope) const {
    if (!is_declared(scope)) return PermissionStatus::Undeclared;
    std::lock_guard<std::mutex> lock(mu_);
    auto it = grants_.find(static_cast<int>(scope));
    if (it == grants_.end()) return PermissionStatus::Prompt;
    return it->second.first;
}

PermissionGrantMode PermissionPolicyGuard::mode(PermissionScope scope) const {
    std::lock_guard<std::mutex> lock(mu_);
    auto it = grants_.find(static_cast<int>(scope));
    if (it == grants_.end()) return PermissionGrantMode::Denied;
    return it->second.second;
}

void PermissionPolicyGuard::set_grant(PermissionScope scope, bool granted, PermissionGrantMode mode_in) {
    if (!is_declared(scope)) {
        throw PolicyError(PolicyError::Kind::Denied,
                          std::string("Permission scope '") + permission_scope_str(scope) +
                              "' is not declared in manifest");
    }
    std::lock_guard<std::mutex> lock(mu_);
    if (granted) {
        PermissionGrantMode eff = (mode_in == PermissionGrantMode::Always)
                                      ? PermissionGrantMode::Always
                                      : PermissionGrantMode::Once;
        grants_[static_cast<int>(scope)] = {PermissionStatus::Granted, eff};
    } else {
        grants_[static_cast<int>(scope)] = {PermissionStatus::Denied, PermissionGrantMode::Denied};
    }
}

void PermissionPolicyGuard::revoke(PermissionScope scope) {
    if (!is_declared(scope)) {
        throw PolicyError(PolicyError::Kind::Denied,
                          std::string("Permission scope '") + permission_scope_str(scope) +
                              "' is not declared in manifest");
    }
    std::lock_guard<std::mutex> lock(mu_);
    grants_.erase(static_cast<int>(scope));
}

void PermissionPolicyGuard::consume_if_once(PermissionScope scope) {
    std::lock_guard<std::mutex> lock(mu_);
    auto it = grants_.find(static_cast<int>(scope));
    if (it != grants_.end() &&
        it->second.first == PermissionStatus::Granted &&
        it->second.second == PermissionGrantMode::Once) {
        grants_.erase(it);
    }
}

void WalletPolicyGuard::validate_transfer_params(const WalletTransferParams& p) const {
    if (!enabled_) {
        throw PolicyError(PolicyError::Kind::Denied, "wallet_send_token disabled in manifest");
    }
    if (p.recipient_id.empty() || p.recipient_id.size() > 128) {
        throw PolicyError(PolicyError::Kind::Denied, "Invalid wallet recipientId");
    }
    for (unsigned char ch : p.recipient_id) {
        if (ch < 0x20 || ch == 0x7f) {
            throw PolicyError(PolicyError::Kind::Denied, "Invalid control character in recipientId");
        }
    }
    if (p.amount.empty() || p.amount.size() > 18 || p.amount[0] < '1' || p.amount[0] > '9') {
        throw PolicyError(PolicyError::Kind::Denied, "amount must be a positive base-10 integer string");
    }
    for (unsigned char ch : p.amount) {
        if (ch < '0' || ch > '9') {
            throw PolicyError(PolicyError::Kind::Denied, "amount must be a positive base-10 integer string");
        }
    }
    if (p.token.size() < 2 || p.token.size() > 16) {
        throw PolicyError(PolicyError::Kind::Denied, "Invalid token symbol");
    }
    for (unsigned char ch : p.token) {
        bool ok = (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-';
        if (!ok) {
            throw PolicyError(PolicyError::Kind::Denied, "Invalid token symbol");
        }
    }
    if (p.memo.size() > 256) {
        throw PolicyError(PolicyError::Kind::Denied, "Wallet memo exceeds 256 characters");
    }
    if (p.idempotency_key.empty() || p.idempotency_key.size() > 128) {
        throw PolicyError(PolicyError::Kind::Denied, "Invalid wallet idempotencyKey");
    }
    if ((platform_ == HostPlatformKind::Ios || platform_ == HostPlatformKind::Android) &&
        p.purpose == WalletTransferPurpose::DigitalGood) {
        throw PolicyError(PolicyError::Kind::Denied,
                          "Mobile store compliance requires store billing for digital_good purchases");
    }
}

std::string WalletPolicyGuard::fingerprint(const WalletTransferParams& p) const {
    return p.recipient_id + "|" + p.amount + "|" + p.token + "|" +
           wallet_purpose_str(p.purpose) + "|" + p.memo;
}

std::optional<WalletTransferReceipt> WalletPolicyGuard::find_cached_receipt(
    const WalletTransferParams& p) const {
    std::lock_guard<std::mutex> lock(mu_);
    auto it = receipts_.find(p.idempotency_key);
    if (it == receipts_.end()) return std::nullopt;
    if (it->second.first != fingerprint(p)) {
        throw PolicyError(PolicyError::Kind::Denied,
                          "Idempotency key reused with mismatched wallet transfer parameters");
    }
    WalletTransferReceipt r = it->second.second;
    r.cached = true;
    return r;
}

WalletTransferReceipt WalletPolicyGuard::record_confirmed_transfer(
    const WalletTransferParams& params,
    const std::string& tx_id_override,
    const std::string& tx_hash_override,
    uint64_t timestamp_ms_override) {
    validate_transfer_params(params);
    std::string fp = fingerprint(params);
    std::lock_guard<std::mutex> lock(mu_);
    auto it = receipts_.find(params.idempotency_key);
    if (it != receipts_.end()) {
        if (it->second.first != fp) {
            throw PolicyError(PolicyError::Kind::Denied,
                              "Idempotency key reused with mismatched wallet transfer parameters");
        }
        WalletTransferReceipt r = it->second.second;
        r.cached = true;
        return r;
    }
    uint64_t now_ms = timestamp_ms_override > 0
        ? timestamp_ms_override
        : static_cast<uint64_t>(
              std::chrono::duration_cast<std::chrono::milliseconds>(
                  std::chrono::system_clock::now().time_since_epoch())
                  .count());
    auto ns = std::chrono::duration_cast<std::chrono::nanoseconds>(
                  std::chrono::steady_clock::now().time_since_epoch())
                  .count();
    std::string tx_id = tx_id_override.empty() ? ("tx_wallet_" + std::to_string(ns)) : tx_id_override;
    std::string tx_hash = tx_hash_override;
    if (tx_hash.empty()) {
        std::string material = tx_id + "|" + fp;
        auto digest = sha256_bytes(reinterpret_cast<const uint8_t*>(material.data()), material.size());
        tx_hash = "0x" + hex_encode(digest.data(), digest.size());
    }
    WalletTransferReceipt receipt{tx_id, tx_hash, params, now_ms, false};
    receipts_.emplace(params.idempotency_key, std::make_pair(std::move(fp), receipt));
    return receipt;
}

WalletTransferReceipt WalletPolicyGuard::authorize_transfer(
    ChatGestureGuard& gesture_guard,
    PermissionPolicyGuard& permissions,
    uint64_t gesture_token,
    const WalletTransferParams& params,
    bool user_confirmed,
    const std::string& tx_id_override,
    const std::string& tx_hash_override) {
    validate_transfer_params(params);
    gesture_guard.consume_gesture_token(gesture_token);
    if (permissions.status(PermissionScope::WalletSendToken) != PermissionStatus::Granted) {
        throw PolicyError(PolicyError::Kind::Denied, "wallet.send_token permission not granted");
    }
    if (auto cached = find_cached_receipt(params)) {
        permissions.consume_if_once(PermissionScope::WalletSendToken);
        return *cached;
    }
    if (!user_confirmed) {
        permissions.consume_if_once(PermissionScope::WalletSendToken);
        throw PolicyError(PolicyError::Kind::Denied, "User cancelled wallet transfer confirmation");
    }
    auto receipt = record_confirmed_transfer(params, tx_id_override, tx_hash_override, 0);
    permissions.consume_if_once(PermissionScope::WalletSendToken);
    return receipt;
}

}  // namespace mezon::capp
