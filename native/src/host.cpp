#include "host.hpp"
#include "crypto.hpp"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdlib>
#include <utility>

namespace mezon::capp {

namespace {

std::string percent_decode_form(std::string_view raw) {
    std::string out;
    out.reserve(raw.size());
    for (size_t i = 0; i < raw.size(); ++i) {
        char c = raw[i];
        if (c == '+') {
            out.push_back(' ');
        } else if (c == '%' && i + 2 < raw.size()) {
            auto hex_val = [](char ch) -> int {
                if (ch >= '0' && ch <= '9') return ch - '0';
                if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
                if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
                return -1;
            };
            int hi = hex_val(raw[i + 1]);
            int lo = hex_val(raw[i + 2]);
            if (hi >= 0 && lo >= 0) {
                out.push_back(static_cast<char>((hi << 4) | lo));
                i += 2;
                continue;
            }
            out.push_back(c);
        } else {
            out.push_back(c);
        }
    }
    return out;
}

int64_t parse_web_app_data_auth_date(const std::string& web_app_data) {
    size_t pos = 0;
    while (pos <= web_app_data.size()) {
        size_t amp = web_app_data.find('&', pos);
        std::string_view part = (amp == std::string::npos)
            ? std::string_view(web_app_data).substr(pos)
            : std::string_view(web_app_data).substr(pos, amp - pos);
        size_t eq = part.find('=');
        std::string key = percent_decode_form(eq == std::string_view::npos ? part : part.substr(0, eq));
        if (key == "auth_date") {
            std::string val = percent_decode_form(
                eq == std::string_view::npos ? std::string_view{} : part.substr(eq + 1));
            if (!val.empty()) {
                char* endp = nullptr;
                long long parsed_sec = std::strtoll(val.c_str(), &endp, 10);
                if (endp && *endp == '\0' && parsed_sec > 0) {
                    return static_cast<int64_t>(parsed_sec);
                }
            }
        }
        if (amp == std::string::npos) break;
        pos = amp + 1;
    }
    return 0;
}

bool is_safe_deep_link_url(std::string_view url) {
    if (url.empty() || url.size() > 2048) return false;
    for (unsigned char c : url) {
        if (c <= 0x20 || c == 0x7F || c == '\\') return false;
    }
    auto lower_str = [](std::string_view s) {
        std::string out;
        out.reserve(s.size());
        for (unsigned char c : s) {
            out.push_back(static_cast<char>(std::tolower(c)));
        }
        return out;
    };
    auto starts_with_install_route = [](std::string_view path_low) {
        while (!path_low.empty() && path_low.front() == '/') path_low.remove_prefix(1);
        auto match_route = [&](std::string_view route) {
            if (path_low.size() < route.size() || path_low.compare(0, route.size(), route) != 0) {
                return false;
            }
            if (path_low.size() == route.size()) return true;
            char next = path_low[route.size()];
            return next == '/' || next == '?' || next == '#';
        };
        return match_route("capp/install") || match_route("app/install");
    };
    if (url.rfind("https://", 0) == 0) {
        try {
            auto [origin, host] = extract_https_origin(url);
            (void)origin;
            if (host == "localhost" ||
                (host.size() > 10 && host.compare(host.size() - 10, 10, ".localhost") == 0) ||
                (host.size() > 6 && host.compare(host.size() - 6, 6, ".local") == 0) ||
                (host.size() > 9 && host.compare(host.size() - 9, 9, ".internal") == 0)) {
                return false;
            }
            bool looks_like_ip = !host.empty() && (host.find(':') != std::string::npos ||
                std::all_of(host.begin(), host.end(), [](unsigned char c) {
                    return std::isdigit(c) || c == '.';
                }));
            if (looks_like_ip && is_blocked_ip(host)) {
                return false;
            }
        } catch (...) {
            return false;
        }
        std::string_view rest = url.substr(8);
        size_t path_pos = rest.find_first_of("/?#");
        if (path_pos != std::string_view::npos) {
            std::string path_low = lower_str(rest.substr(path_pos));
            if (starts_with_install_route(path_low)) return false;
        }
        return true;
    }
    std::string_view rest;
    if (url.rfind("mezon://", 0) == 0) {
        rest = url.substr(8);
    } else if (url.rfind("mezon.ai://", 0) == 0) {
        rest = url.substr(11);
    } else {
        return false;
    }
    if (rest.empty() || rest.find('@') != std::string_view::npos) return false;
    std::string rest_low = lower_str(rest);
    if (starts_with_install_route(rest_low)) return false;
    return true;
}

std::string trim_ascii(std::string_view s) {
    size_t start = 0;
    while (start < s.size() && (s[start] == ' ' || s[start] == '\t' || s[start] == '\r' || s[start] == '\n')) {
        ++start;
    }
    size_t end = s.size();
    while (end > start && (s[end - 1] == ' ' || s[end - 1] == '\t' || s[end - 1] == '\r' || s[end - 1] == '\n')) {
        --end;
    }
    return std::string(s.substr(start, end - start));
}

std::string upper_ascii(std::string s) {
    for (char& ch : s) {
        ch = static_cast<char>(std::toupper(static_cast<unsigned char>(ch)));
    }
    return s;
}

JsonValue build_wallet_receipt_json(const WalletTransferReceipt& r) {
    JsonValue out = JsonValue::object();
    out.set("transactionId", JsonValue(r.transaction_id));
    out.set("txHash", JsonValue(r.tx_hash));
    out.set("status", JsonValue("confirmed"));
    out.set("recipientId", JsonValue(r.params.recipient_id));
    out.set("amount", JsonValue(r.params.amount));
    out.set("token", JsonValue(r.params.token));
    out.set("purpose", JsonValue(wallet_purpose_str(r.params.purpose)));
    if (!r.params.memo.empty()) out.set("memo", JsonValue(r.params.memo));
    out.set("timestampMs", JsonValue(static_cast<double>(r.timestamp_ms)));
    return out;
}

JsonValue parse_web_app_data_assertion_json(
    const std::string& web_app_data,
    const std::string& fallback_user_id,
    const std::string& fallback_display_name) {
    std::string query_id;
    int64_t auth_date = 0;
    std::string uid;
    std::string username;
    std::string display_name;
    std::string avatar_url;

    size_t pos = 0;
    while (pos <= web_app_data.size()) {
        size_t amp = web_app_data.find('&', pos);
        std::string_view part = (amp == std::string::npos)
            ? std::string_view(web_app_data).substr(pos)
            : std::string_view(web_app_data).substr(pos, amp - pos);
        size_t eq = part.find('=');
        std::string key = percent_decode_form(eq == std::string_view::npos ? part : part.substr(0, eq));
        std::string val = percent_decode_form(eq == std::string_view::npos ? std::string_view{} : part.substr(eq + 1));
        if (key == "query_id") {
            query_id = std::move(val);
        } else if (key == "auth_date" && !val.empty()) {
            char* endp = nullptr;
            long long parsed_sec = std::strtoll(val.c_str(), &endp, 10);
            if (endp && *endp == '\0' && parsed_sec > 0) {
                auth_date = static_cast<int64_t>(parsed_sec);
            }
        } else if (key == "user" && !val.empty()) {
            try {
                JsonValue u = parse_json(val);
                if (u.is_object()) {
                    if (const auto* v = u.get("id")) {
                        if (v->is_string()) uid = v->as_string();
                        else if (v->is_number()) uid = std::to_string(v->as_i64());
                    }
                    if (const auto* v = u.get("username"); v && v->is_string()) {
                        username = v->as_string();
                    }
                    if (const auto* v = u.get("display_name"); v && v->is_string()) {
                        display_name = v->as_string();
                    } else if (const auto* v2 = u.get("displayName"); v2 && v2->is_string()) {
                        display_name = v2->as_string();
                    }
                    if (const auto* v = u.get("avatar_url"); v && v->is_string()) {
                        avatar_url = v->as_string();
                    } else if (const auto* v2 = u.get("avatarUrl"); v2 && v2->is_string()) {
                        avatar_url = v2->as_string();
                    }
                }
            } catch (...) {
            }
        }
        if (amp == std::string::npos) break;
        pos = amp + 1;
    }

    if (uid.empty()) uid = fallback_user_id;
    if (display_name.empty()) {
        display_name = !fallback_display_name.empty()
            ? fallback_display_name
            : (!username.empty() ? username : uid);
    }

    int64_t now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                         std::chrono::system_clock::now().time_since_epoch())
                         .count();
    int64_t expires_at_ms = (auth_date > 0) ? (auth_date * 1000LL + 240000LL) : (now_ms + 240000LL);

    JsonValue user_obj = JsonValue::object();
    user_obj.set("id", JsonValue(uid));
    user_obj.set("username", JsonValue(username));
    user_obj.set("displayName", JsonValue(display_name));
    if (!avatar_url.empty()) {
        user_obj.set("avatarUrl", JsonValue(avatar_url));
    }

    JsonValue out = JsonValue::object();
    out.set("webAppData", JsonValue(web_app_data));
    out.set("queryId", JsonValue(query_id));
    out.set("authDate", JsonValue(auth_date));
    out.set("expiresAtMs", JsonValue(expires_at_ms));
    out.set("user", std::move(user_obj));
    return out;
}

}  // namespace

JsonValue pending_auth_request_to_json(const PendingAuthRequest& r) {
    JsonValue obj = JsonValue::object();
    obj.set("reqId", JsonValue(r.req_id));
    obj.set("methodId", JsonValue(static_cast<uint32_t>(r.method_id)));
    obj.set("audience", JsonValue(r.audience));
    obj.set("forceRefresh", JsonValue(r.force_refresh));
    return obj;
}

JsonValue pending_net_request_to_json(const PendingNetRequest& r) {
    JsonValue obj = JsonValue::object();
    obj.set("reqId", JsonValue(r.req_id));
    obj.set("url", JsonValue(r.url));
    obj.set("method", JsonValue(r.method));
    JsonValue hdrs = JsonValue::object();
    for (const auto& kv : r.headers) {
        hdrs.set(kv.first, JsonValue(kv.second));
    }
    obj.set("headers", std::move(hdrs));
    obj.set("body", r.body ? JsonValue(*r.body) : JsonValue::null());
    obj.set("timeoutMs", JsonValue(r.timeout_ms));
    return obj;
}

JsonValue active_video_tile_binding_to_json(const ActiveVideoTileBinding& b) {
    JsonValue obj = JsonValue::object();
    obj.set("nodeId", JsonValue(b.node_id));
    JsonValue r = JsonValue::object();
    r.set("x", JsonValue(static_cast<double>(b.rect.x)));
    r.set("y", JsonValue(static_cast<double>(b.rect.y)));
    r.set("width", JsonValue(static_cast<double>(b.rect.width)));
    r.set("height", JsonValue(static_cast<double>(b.rect.height)));
    obj.set("rect", std::move(r));
    obj.set("trackId", b.track_id ? JsonValue(*b.track_id) : JsonValue::null());
    obj.set("authorized", JsonValue(b.authorized));
    obj.set("fit", JsonValue(b.fit));
    obj.set("mirror", JsonValue(b.mirror));
    obj.set("quality", JsonValue(b.quality));
    return obj;
}

std::unique_ptr<CappHost> CappHost::from_mza_bytes(
    const uint8_t* mza_bytes,
    size_t mza_len,
    const HostLaunchConfig& cfg,
    KeyringProvider* keyring,
    VersionCodeStore* version_store) {
    OpenMzaOptions open_opts;
    open_opts.require_developer_sig = cfg.require_developer_sig;
    open_opts.require_registry_sig = cfg.require_registry_sig;
    open_opts.trusted_developer_keys = cfg.trusted_developer_keys;
    open_opts.trusted_registry_keys = cfg.trusted_registry_keys;
    open_opts.revocations = cfg.revocations;
    open_opts.version_store = version_store;

    MzaReader reader = open_mza(mza_bytes, mza_len, open_opts);
    CappManifest manifest = reader.manifest;
    EffectiveHostBudgets budgets = reader.budgets;
    std::vector<uint8_t> entry_wasm = reader.read_file(manifest.entry);

    InMemoryKeyring default_keyring;
    KeyringProvider& kr = keyring ? *keyring : default_keyring;
    EncryptedKvStore kv = (cfg.kv_db_path.has_value() && !cfg.kv_db_path->empty() && cfg.kv_dek.has_value())
        ? EncryptedKvStore::open_file(*cfg.kv_db_path, *cfg.kv_dek, budgets.effective_kv_quota_bytes,
                                      std::string(manifest.id) + '\0' + cfg.user_id)
        : EncryptedKvStore::open_in_memory(kr, manifest.id, cfg.user_id, budgets.effective_kv_quota_bytes);

    std::string auth_priv, auth_pub;
    if (cfg.auth_private_key_hex.has_value() && cfg.auth_public_key_hex.has_value()) {
        auth_priv = *cfg.auth_private_key_hex;
        auth_pub = *cfg.auth_public_key_hex;
    } else {
        auto kp = generate_keypair();
        auth_priv = std::move(kp.private_key_hex);
        auth_pub = std::move(kp.public_key_hex);
    }

    AuthTokenBroker auth(manifest, cfg.user_id, cfg.channel_id, std::move(auth_priv));
    NetPolicyChecker net(manifest.capabilities.network_allowlist);

    std::optional<WasmComputeEngine> wasm_engine;
    if (manifest.integrity.has_value() && manifest.integrity->wasm_compute.has_value()) {
        auto wbytes = reader.read_file(*manifest.integrity->wasm_compute);
        wasm_engine.emplace(WasmComputeEngine::new_lazy(
            std::move(wbytes), budgets.ceilings.max_asset_bytes, DEFAULT_WASM_FUEL));
    }

    WireLimits limits = (manifest.requested_tier == ResourceTier::Elevated)
        ? ELEVATED_LIMITS : STANDARD_LIMITS;
    if (!manifest.capabilities.sfu_remote_video && !manifest.capabilities.sfu_voice_room) {
        limits.max_video_tiles = 0;
    }
    CappViewModel view_model(limits, cfg.viewport_width, cfg.viewport_height);

    auto sandbox = std::make_unique<WasmSandbox>(
        std::move(entry_wasm),
        budgets.ceilings.max_heap_mb * 1024 * 1024,
        budgets.ceilings.tick_timeout_ms);

    std::vector<std::string> supported_features{"surface2d"};
    if (wasm_engine.has_value()) supported_features.emplace_back("wasm_compute");
    if (manifest.capabilities.chat_card_post) supported_features.emplace_back("chat_card_post");
    if (manifest.capabilities.sfu_audio_meter) supported_features.emplace_back("sfu_audio_meter");
    if (manifest.capabilities.sfu_remote_video || manifest.capabilities.sfu_voice_room) {
        supported_features.emplace_back("sfu_remote_video");
    }
    if (manifest.capabilities.sfu_voice_room) supported_features.emplace_back("sfu_voice_room");
    if (manifest.capabilities.payments) supported_features.emplace_back("payments");
    if (manifest.capabilities.camera || manifest.capabilities.sfu_voice_room) {
        supported_features.emplace_back("camera");
    }
    if (manifest.capabilities.audio || manifest.capabilities.sfu_audio_meter ||
        manifest.capabilities.sfu_voice_room) {
        supported_features.emplace_back("audio");
    }
    if (manifest.capabilities.wallet_send_token) {
        supported_features.emplace_back("wallet_send_token");
    }

    sandbox->mount_app_with_features(
        cfg.instance_id, cfg.user_id, cfg.display_name, cfg.channel_id,
        supported_features, host_platform_str(cfg.platform));

    std::vector<uint8_t> mza_copy(mza_bytes, mza_bytes + mza_len);
    uint64_t tmo_ms = budgets.ceilings.tick_timeout_ms;
    auto host = std::unique_ptr<CappHost>(new CappHost(
        std::move(manifest),
        std::move(sandbox),
        std::move(view_model),
        std::move(kv),
        std::move(auth),
        std::move(net),
        std::move(wasm_engine),
        std::move(auth_pub),
        cfg.user_id,
        cfg.display_name,
        cfg.initial_web_app_data,
        cfg.platform,
        tmo_ms,
        std::move(mza_copy)));
    if (cfg.initial_permission_grants_json.has_value() && !cfg.initial_permission_grants_json->empty()) {
        host->set_permission_grants_json(*cfg.initial_permission_grants_json);
    }
    host->pump_outbound();
    return host;
}

void CappHost::pump_outbound() {
    static constexpr size_t kMaxPumpIterations = 256;
    static constexpr size_t kMaxRetainedCommits = 64;
    static constexpr size_t kMaxRetainedSurfaceFrames = 64;
    auto start = std::chrono::steady_clock::now();
    size_t iterations = 0;

    while (true) {
        auto commits = sandbox->drain_commits();
        auto cap_calls = sandbox->drain_cap_calls();
        auto surface_frames = sandbox->drain_surface_frames();
        if (commits.empty() && cap_calls.empty() && surface_frames.empty()) break;

        if (++iterations > kMaxPumpIterations) {
            throw HostValidationError("Exceeded maximum outbound pump iterations");
        }
        auto elapsed_ms = static_cast<uint64_t>(
            std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::steady_clock::now() - start)
                .count());
        if (elapsed_ms > tick_timeout_ms_ * 4 && iterations > 4) {
            throw SandboxError(SandboxError::Kind::Timeout,
                               "Outbound pump exceeded wall-clock budget",
                               tick_timeout_ms_);
        }

        for (auto& packet : commits) {
            auto diff = view_model.apply_commit_and_layout(packet.data(), packet.size());
            for (uint32_t did : diff.destroyed) {
                surface2d_frames.erase(
                    std::remove_if(surface2d_frames.begin(), surface2d_frames.end(),
                                   [did](const Surface2dFrame& f) { return f.node_id == did; }),
                    surface2d_frames.end());
            }
            uint32_t seq = view_model.tree.commit_seq();
            if (applied_commits.size() >= kMaxRetainedCommits) {
                applied_commits.erase(applied_commits.begin());
            }
            applied_commits.push_back(std::move(packet));
            auto ack = encode_control_message(ControlMessage::ack_commit(seq, 1, 50));
            sandbox->receive_host_message(ack);
        }

        for (const auto& frame_bytes : surface_frames) {
            auto frame = decode_surface2d_frame(frame_bytes.data(), frame_bytes.size());
            const HostNode* node = view_model.tree.get_node(frame.node_id);
            if (!node || node->kind != node_kind::SURFACE_2D) {
                throw HostValidationError("Surface2D frame targets invalid node");
            }
            if (surface2d_frames.size() >= kMaxRetainedSurfaceFrames) {
                surface2d_frames.erase(surface2d_frames.begin());
            }
            surface2d_frames.push_back(std::move(frame));
        }

        if (!commits.empty() || !surface_frames.empty()) {
            ++state_version_;
        }

        for (const auto& call_bytes : cap_calls) {
            auto resps = handle_cap_call(call_bytes.data(), call_bytes.size());
            for (const auto& resp : resps) {
                sandbox->receive_host_message(resp);
            }
        }
    }
}

std::vector<std::vector<uint8_t>> CappHost::handle_cap_call(const uint8_t* bytes, size_t len) {
    ControlMessage decoded;
    try {
        decoded = decode_control_message(bytes, len);
    } catch (...) {
        return {};
    }

    if (decoded.kind == ControlMessage::Kind::CapCancel) {
        remote_video_subscriptions_.erase(decoded.req_id);
        voice_session_subscriptions_.erase(decoded.req_id);
        in_flight_net_reqs_.erase(decoded.req_id);
        pending_net_requests_.erase(
            std::remove_if(pending_net_requests_.begin(), pending_net_requests_.end(),
                           [&](const PendingNetRequest& r) { return r.req_id == decoded.req_id; }),
            pending_net_requests_.end());
        in_flight_auth_reqs_.erase(decoded.req_id);
        pending_auth_requests_.erase(
            std::remove_if(pending_auth_requests_.begin(), pending_auth_requests_.end(),
                           [&](const PendingAuthRequest& r) { return r.req_id == decoded.req_id; }),
            pending_auth_requests_.end());
        in_flight_media_reqs_.erase(decoded.req_id);
        pending_media_commands_.erase(
            std::remove_if(pending_media_commands_.begin(), pending_media_commands_.end(),
                           [&](const PendingMediaCommand& c) { return c.req_id == decoded.req_id; }),
            pending_media_commands_.end());
        in_flight_payment_reqs_.erase(decoded.req_id);
        pending_payment_requests_.erase(
            std::remove_if(pending_payment_requests_.begin(), pending_payment_requests_.end(),
                           [&](const PendingPaymentRequest& p) { return p.req_id == decoded.req_id; }),
            pending_payment_requests_.end());
        in_flight_permission_reqs_.erase(decoded.req_id);
        pending_permission_requests_.erase(
            std::remove_if(pending_permission_requests_.begin(), pending_permission_requests_.end(),
                           [&](const PendingPermissionRequest& p) { return p.req_id == decoded.req_id; }),
            pending_permission_requests_.end());
        in_flight_wallet_reqs_.erase(decoded.req_id);
        pending_wallet_requests_.erase(
            std::remove_if(pending_wallet_requests_.begin(), pending_wallet_requests_.end(),
                           [&](const PendingWalletTransferRequest& p) { return p.req_id == decoded.req_id; }),
            pending_wallet_requests_.end());
        return {};
    }
    if (decoded.kind != ControlMessage::Kind::CapCall) {
        return {};
    }

    uint32_t req_id = decoded.req_id;
    uint16_t cid = decoded.cap_id;
    uint16_t mid = decoded.method_id;
    uint64_t gesture_tok = decoded.user_gesture_token;

    auto err_json = [](std::string msg) {
        JsonValue o = JsonValue::object();
        o.set("error", JsonValue(std::move(msg)));
        return o.dump(false);
    };

    JsonValue args = JsonValue::object();
    if (!decoded.payload.empty()) {
        try {
            args = parse_json(decoded.payload);
        } catch (...) {
            return {encode_control_message(ControlMessage::cap_result(
                req_id, cap_status::INVALID_ARGS, err_json("Malformed JSON payload in CAP_CALL")))};
        }
    }

    std::optional<std::vector<uint8_t>> follow_up_chunk;
    uint16_t status = cap_status::PERMISSION_DENIED;
    std::string body;

    switch (cid) {
        case cap_id::KV: {
            switch (mid) {
                case 1: {
                    std::string k = args.get("key") ? args.get("key")->as_string() : "";
                    try {
                        auto v = kv.get(k);
                        status = cap_status::OK;
                        body = v ? JsonValue(*v).dump(false) : "null";
                    } catch (const std::exception& e) {
                        status = cap_status::HOST_ERROR;
                        body = err_json(e.what());
                    }
                    break;
                }
                case 2: {
                    std::string k = args.get("key") ? args.get("key")->as_string() : "";
                    std::string v = args.get("value") ? args.get("value")->as_string() : "";
                    try {
                        kv.set(k, v);
                        status = cap_status::OK;
                        body = "true";
                    } catch (const KvQuotaExceededError&) {
                        status = cap_status::QUOTA_EXCEEDED;
                        body = err_json("KV quota exceeded");
                    } catch (const std::exception& e) {
                        status = cap_status::HOST_ERROR;
                        body = err_json(e.what());
                    }
                    break;
                }
                case 3: {
                    std::string k = args.get("key") ? args.get("key")->as_string() : "";
                    try { kv.del(k); } catch (...) {}
                    status = cap_status::OK;
                    body = "true";
                    break;
                }
                case 4: {
                    std::optional<std::string_view> p;
                    if (const auto* pf = args.get("prefix"); pf && pf->is_string()) {
                        p = pf->as_string();
                    }
                    try {
                        auto keys = kv.list_keys(p);
                        JsonValue arr = JsonValue::array();
                        for (const auto& k : keys) arr.push_back(JsonValue(k));
                        status = cap_status::OK;
                        body = arr.dump(false);
                    } catch (const std::exception& e) {
                        status = cap_status::HOST_ERROR;
                        body = err_json(e.what());
                    }
                    break;
                }
                case 5: {
                    status = cap_status::OK;
                    body = std::to_string(kv.usage_bytes());
                    break;
                }
                default:
                    status = cap_status::INVALID_ARGS;
                    body = err_json("Unknown KV method");
                    break;
            }
            break;
        }
        case cap_id::AUTH: {
            if (manifest.capabilities.auth_audiences.empty()) {
                status = cap_status::PERMISSION_DENIED;
                body = err_json("auth_audiences is empty in manifest");
                break;
            }
            if (mid == 2) {
                bool force_refresh = args.get("forceRefresh") ? args.get("forceRefresh")->as_bool(false) : false;
                bool cached_valid = false;
                if (!force_refresh && host_session_web_app_data_.has_value() &&
                    !host_session_web_app_data_->empty()) {
                    int64_t auth_date = parse_web_app_data_auth_date(*host_session_web_app_data_);
                    int64_t now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                                         std::chrono::system_clock::now().time_since_epoch())
                                         .count();
                    cached_valid = (auth_date <= 0) || (now_ms < auth_date * 1000LL + 240000LL);
                }
                if (cached_valid) {
                    status = cap_status::OK;
                    body = parse_web_app_data_assertion_json(
                               *host_session_web_app_data_, host_user_id_, host_display_name_)
                               .dump(false);
                    break;
                }
                if (in_flight_auth_reqs_.size() >= 8) {
                    status = cap_status::RATE_LIMITED;
                    body = err_json("Too many concurrent auth requests");
                    break;
                }
                in_flight_auth_reqs_[req_id] = 2;
                pending_auth_requests_.push_back(PendingAuthRequest{req_id, 2, "", force_refresh});
                return {};
            }
            if (mid != 1) {
                status = cap_status::INVALID_ARGS;
                body = err_json("Unknown AUTH method");
                break;
            }
            std::string aud = args.get("audience") ? args.get("audience")->as_string() : "";
            bool allowed = std::any_of(
                manifest.capabilities.auth_audiences.begin(),
                manifest.capabilities.auth_audiences.end(),
                [&](const std::string& a) { return a == aud; });
            if (!allowed) {
                status = cap_status::PERMISSION_DENIED;
                body = err_json("Audience not allowlisted");
                break;
            }
            try {
                std::string jwt = auth.mint_jwt(aud);
                status = cap_status::OK;
                body = JsonValue(jwt).dump(false);
            } catch (const std::exception& e) {
                status = cap_status::PERMISSION_DENIED;
                body = err_json(e.what());
            }
            break;
        }
        case cap_id::NET: {
            static constexpr size_t kMaxNetUrlBytes = 4096;
            static constexpr size_t kMaxNetHeaderCount = 32;
            static constexpr size_t kMaxNetHeaderTotalBytes = 16384;
            static constexpr size_t kMaxNetBodyBytes = 1024 * 1024;

            if (mid != 1) {
                status = cap_status::INVALID_ARGS;
                body = err_json("Unknown NET method");
                break;
            }
            const auto* url_v = args.get("url");
            std::string raw_url = (url_v && url_v->is_string()) ? url_v->as_string() : "";
            if (raw_url.empty()) {
                status = cap_status::INVALID_ARGS;
                body = err_json("Missing request url");
                break;
            }
            if (raw_url.size() > kMaxNetUrlBytes) {
                status = cap_status::INVALID_ARGS;
                body = err_json("Request url exceeds 4096 byte limit");
                break;
            }
            try {
                net.validate_url_preflight(raw_url);
            } catch (const PolicyError& e) {
                status = (e.kind == PolicyError::Kind::SsrfBlocked)
                    ? cap_status::SSRF_BLOCKED : cap_status::PERMISSION_DENIED;
                body = err_json(e.what());
                break;
            }
            if (in_flight_net_reqs_.size() >= 16) {
                status = cap_status::RATE_LIMITED;
                body = err_json("Too many concurrent network requests");
                break;
            }

            PendingNetRequest req;
            req.req_id = req_id;
            req.url = std::move(raw_url);
            const auto* init = args.get("init");
            if (init && init->is_object()) {
                if (const auto* mv = init->get("method"); mv && mv->is_string() && !mv->as_string().empty()) {
                    std::string m_upper;
                    for (char c : mv->as_string()) {
                        m_upper.push_back(static_cast<char>(std::toupper(static_cast<unsigned char>(c))));
                    }
                    if (m_upper != "GET" && m_upper != "POST" && m_upper != "PUT" &&
                        m_upper != "PATCH" && m_upper != "DELETE") {
                        status = cap_status::INVALID_ARGS;
                        body = err_json("Unsupported HTTP method: " + m_upper);
                        break;
                    }
                    req.method = std::move(m_upper);
                }
                if (const auto* hv = init->get("headers"); hv && hv->is_object()) {
                    size_t hdr_count = 0;
                    size_t hdr_bytes = 0;
                    bool hdr_limit_exceeded = false;
                    for (const auto& kv : hv->as_object()) {
                        if (!kv.second.is_string()) continue;
                        ++hdr_count;
                        hdr_bytes += kv.first.size() + kv.second.as_string().size();
                        if (hdr_count > kMaxNetHeaderCount || hdr_bytes > kMaxNetHeaderTotalBytes) {
                            hdr_limit_exceeded = true;
                            break;
                        }
                        if (kv.first.empty() || kv.first.size() > 128) continue;
                        bool valid_key = true;
                        std::string k_low;
                        k_low.reserve(kv.first.size());
                        for (unsigned char c : kv.first) {
                            if (c <= 0x20 || c >= 0x7F || c == ':') {
                                valid_key = false;
                                break;
                            }
                            k_low.push_back(static_cast<char>(std::tolower(c)));
                        }
                        if (!valid_key) continue;
                        if (k_low == "host" || k_low == "connection" ||
                            k_low == "content-length" || k_low == "transfer-encoding" ||
                            k_low == "cookie" || k_low == "proxy-authorization" ||
                            k_low == "proxy-connection" || k_low == "keep-alive" ||
                            k_low == "te" || k_low == "trailer" ||
                            k_low == "upgrade" || k_low == "expect") {
                            continue;
                        }
                        bool has_ctl = false;
                        for (unsigned char c : kv.second.as_string()) {
                            if (c < 0x20 || c == 0x7F) {
                                has_ctl = true;
                                break;
                            }
                        }
                        if (has_ctl) continue;
                        req.headers[kv.first] = kv.second.as_string();
                    }
                    if (hdr_limit_exceeded) {
                        status = cap_status::INVALID_ARGS;
                        body = err_json("Request headers exceed safety limit");
                        break;
                    }
                }
                if (const auto* bv = init->get("body"); bv && bv->is_string()) {
                    if (bv->as_string().size() > kMaxNetBodyBytes) {
                        status = cap_status::INVALID_ARGS;
                        body = err_json("Request body exceeds 1 MiB limit");
                        break;
                    }
                    if (req.method != "GET") {
                        req.body = bv->as_string();
                    }
                }
                if (const auto* tv = init->get("timeoutMs"); tv && tv->is_number()) {
                    int64_t ms = tv->as_i64(10000);
                    req.timeout_ms = static_cast<uint32_t>(std::clamp<int64_t>(ms, 100, 30000));
                }
            }
            in_flight_net_reqs_.insert(req_id);
            pending_net_requests_.push_back(std::move(req));
            return {};
        }
        case cap_id::CHAT: {
            if (mid == 1) {
                status = cap_status::OK;
                body = manifest.capabilities.chat_card_post ? "true" : "false";
            } else if (mid == 2 || mid == 3) {
                try {
                    chat.consume_and_check(gesture_tok);
                    JsonValue card = args.get("card") ? *args.get("card") : args;
                    if (mid == 3) {
                        JsonValue wrapped = JsonValue::object();
                        wrapped.set("kind", JsonValue("interaction_reply"));
                        wrapped.set("payload", std::move(card));
                        posted_cards.push_back(std::move(wrapped));
                    } else {
                        posted_cards.push_back(std::move(card));
                    }
                    ++state_version_;
                    status = cap_status::OK;
                    body = R"({"ok":true})";
                } catch (const PolicyError& e) {
                    if (e.kind == PolicyError::Kind::GestureRequired) status = cap_status::GESTURE_REQUIRED;
                    else if (e.kind == PolicyError::Kind::RateLimited) status = cap_status::RATE_LIMITED;
                    else status = cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                }
            } else if (mid == 4) {
                try {
                    chat.consume_gesture_token(gesture_tok);
                    chat.record_post_rate_limit();
                } catch (const PolicyError& e) {
                    if (e.kind == PolicyError::Kind::GestureRequired) status = cap_status::GESTURE_REQUIRED;
                    else if (e.kind == PolicyError::Kind::RateLimited) status = cap_status::RATE_LIMITED;
                    else status = cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                    break;
                }
                const auto* target_v = args.get("target");
                if (!target_v || !target_v->is_string()) {
                    target_v = args.get("url");
                }
                std::string url = (target_v && target_v->is_string()) ? trim_ascii(target_v->as_string()) : "";
                if (!is_safe_deep_link_url(url)) {
                    status = cap_status::INVALID_ARGS;
                    body = err_json("Invalid or disallowed deep link URL");
                } else {
                    JsonValue dl = JsonValue::object();
                    dl.set("kind", JsonValue("deep_link"));
                    dl.set("url", JsonValue(std::move(url)));
                    posted_cards.push_back(std::move(dl));
                    ++state_version_;
                    status = cap_status::OK;
                    body = R"({"ok":true})";
                }
            } else {
                status = cap_status::INVALID_ARGS;
                body = err_json("Unknown CHAT method");
            }
            break;
        }
        case cap_id::MEDIA: {
            if (mid == 1) {
                try {
                    media.check_audio_meter_subscribe();
                    auto audio_status = permissions.status(PermissionScope::Audio);
                    if (audio_status != PermissionStatus::Granted) {
                        status = cap_status::PERMISSION_DENIED;
                        body = err_json(audio_status == PermissionStatus::Denied
                                            ? "audio permission denied by user"
                                            : "audio permission not granted");
                        break;
                    }
                    permissions.consume_if_once(PermissionScope::Audio);
                    status = cap_status::OK;
                    body = R"({"subscribed":true})";
                } catch (const std::exception& e) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                }
            } else if (mid == 2) {
                try {
                    media.check_media_picker(chat, gesture_tok);
                    if (const auto* src = args.get("source"); src && src->is_string() && src->as_string() == "camera") {
                        auto cam_status = permissions.status(PermissionScope::Camera);
                        if (cam_status == PermissionStatus::Undeclared) {
                            status = cap_status::PERMISSION_DENIED;
                            body = err_json("camera capability is not declared in manifest");
                            break;
                        }
                        if (cam_status == PermissionStatus::Denied) {
                            status = cap_status::PERMISSION_DENIED;
                            body = err_json("Camera permission denied by user");
                            break;
                        }
                        if (cam_status != PermissionStatus::Granted) {
                            status = cap_status::PERMISSION_DENIED;
                            body = err_json("camera permission not granted");
                            break;
                        }
                        permissions.consume_if_once(PermissionScope::Camera);
                    }
                    status = cap_status::OK;
                    body = R"({"assetToken":"media_stub","mimeType":"image/png","byteSize":0})";
                } catch (const PolicyError& e) {
                    status = (e.kind == PolicyError::Kind::GestureRequired)
                        ? cap_status::GESTURE_REQUIRED : cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                }
            } else if (mid == 3) {
                try {
                    media.check_remote_video();
                    status = cap_status::OK;
                    body = remote_video_snapshot_to_json(remote_video_snapshot_).dump(false);
                } catch (const std::exception& e) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                }
            } else if (mid == 4) {
                try {
                    media.check_remote_video();
                    remote_video_subscriptions_[req_id] = 2;
                    JsonValue snap_json = remote_video_snapshot_to_json(remote_video_snapshot_);
                    std::string snap_str = snap_json.dump(false);
                    follow_up_chunk = encode_control_message(
                        ControlMessage::cap_stream_chunk(req_id, 1, false, snap_str));
                    JsonValue resp = JsonValue::object();
                    resp.set("subscribed", JsonValue(true));
                    resp.set("snapshot", std::move(snap_json));
                    status = cap_status::OK;
                    body = resp.dump(false);
                } catch (const std::exception& e) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                }
            } else if (mid >= 5 && mid <= 11) {
                try {
                    media.check_voice_room();
                    if (mid == 11) {
                        status = cap_status::OK;
                        body = voice_session_json_;
                    } else if (mid == 10) {
                        voice_session_subscriptions_[req_id] = 2;
                        follow_up_chunk = encode_control_message(
                            ControlMessage::cap_stream_chunk(req_id, 1, false, voice_session_json_));
                        JsonValue resp = JsonValue::object();
                        resp.set("subscribed", JsonValue(true));
                        resp.set("snapshot", parse_json(voice_session_json_));
                        status = cap_status::OK;
                        body = resp.dump(false);
                    } else {
                        PendingMediaCommand cmd;
                        cmd.req_id = req_id;
                        cmd.method_id = mid;
                        if (mid == 5) {
                            media.check_voice_room_gesture(chat, gesture_tok);
                            const auto* rk = args.get("roomKey");
                            std::string raw_key = (rk && rk->is_string()) ? rk->as_string() : "";
                            size_t first = raw_key.find_first_not_of(" \t\r\n");
                            size_t last = raw_key.find_last_not_of(" \t\r\n");
                            std::string trimmed = (first == std::string::npos)
                                ? std::string()
                                : raw_key.substr(first, last - first + 1);
                            bool valid_key = !trimmed.empty() && trimmed.size() <= 64 &&
                                             trimmed.find("..") == std::string::npos;
                            for (unsigned char c : trimmed) {
                                if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                                      (c >= '0' && c <= '9') || c == '.' || c == '_' || c == ':' || c == '-')) {
                                    valid_key = false;
                                    break;
                                }
                            }
                            if (!valid_key) {
                                status = cap_status::INVALID_ARGS;
                                body = err_json("Invalid roomKey");
                                break;
                            }
                            cmd.room_key = std::move(trimmed);
                            const auto* av = args.get("audio");
                            cmd.audio = av ? av->as_bool(true) : true;
                            const auto* vv = args.get("video");
                            cmd.video = vv ? vv->as_bool(false) : false;
                            if (cmd.audio && permissions.status(PermissionScope::Audio) == PermissionStatus::Denied) {
                                status = cap_status::PERMISSION_DENIED;
                                body = err_json("audio permission denied by user");
                                break;
                            }
                            if (cmd.video && permissions.status(PermissionScope::Camera) == PermissionStatus::Denied) {
                                status = cap_status::PERMISSION_DENIED;
                                body = err_json("camera permission denied by user");
                                break;
                            }
                            if (cmd.audio) permissions.consume_if_once(PermissionScope::Audio);
                            if (cmd.video) permissions.consume_if_once(PermissionScope::Camera);
                        } else if (mid == 7 || mid == 8 || mid == 9) {
                            const auto* ev = args.get("enabled");
                            if (!ev || !ev->is_bool()) {
                                status = cap_status::INVALID_ARGS;
                                body = err_json("enabled boolean required");
                                break;
                            }
                            cmd.enabled = ev->as_bool();
                            if (cmd.enabled) {
                                media.check_voice_room_gesture(chat, gesture_tok);
                                if (mid == 7) {
                                    if (permissions.status(PermissionScope::Audio) == PermissionStatus::Denied) {
                                        status = cap_status::PERMISSION_DENIED;
                                        body = err_json("audio permission denied by user");
                                        break;
                                    }
                                    permissions.consume_if_once(PermissionScope::Audio);
                                } else if (mid == 8) {
                                    if (permissions.status(PermissionScope::Camera) == PermissionStatus::Denied) {
                                        status = cap_status::PERMISSION_DENIED;
                                        body = err_json("camera permission denied by user");
                                        break;
                                    }
                                    permissions.consume_if_once(PermissionScope::Camera);
                                }
                            }
                        }
                        if (in_flight_media_reqs_.size() >= 16) {
                            status = cap_status::RATE_LIMITED;
                            body = err_json("Too many concurrent voice room requests");
                            break;
                        }
                        in_flight_media_reqs_.insert(req_id);
                        pending_media_commands_.push_back(std::move(cmd));
                        return {};
                    }
                } catch (const PolicyError& e) {
                    status = (e.kind == PolicyError::Kind::GestureRequired)
                        ? cap_status::GESTURE_REQUIRED : cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                } catch (const std::exception& e) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                }
            } else {
                status = cap_status::INVALID_ARGS;
                body = err_json("Unknown MEDIA method");
            }
            break;
        }
        case cap_id::PAYMENTS: {
            if (mid == 1) {
                status = cap_status::OK;
                body = manifest.capabilities.payments ? "true" : "false";
            } else if (mid == 2) {
                if (!manifest.capabilities.payments) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json("payments disabled in manifest");
                    break;
                }
                std::string product_id = args.get("productId") ? args.get("productId")->as_string() : "";
                int64_t amount = args.get("amountMinor") ? args.get("amountMinor")->as_i64() : 0;
                std::string currency = (args.get("currency") && args.get("currency")->is_string())
                    ? args.get("currency")->as_string() : "USD";
                std::string idem = args.get("idempotencyKey") ? args.get("idempotencyKey")->as_string() : "";
                PaymentKind pkind = PaymentKind::DigitalGood;
                if (const auto* ks = args.get("kind"); ks && ks->is_string()) {
                    if (ks->as_string() == "subscription") pkind = PaymentKind::Subscription;
                    else if (ks->as_string() == "physical_good") pkind = PaymentKind::PhysicalGood;
                }
                std::optional<PaymentProvider> req_prov;
                if (const auto* ps = args.get("provider"); ps && ps->is_string()) {
                    if (ps->as_string() == "apple_iap") req_prov = PaymentProvider::AppleIap;
                    else if (ps->as_string() == "google_play_billing") req_prov = PaymentProvider::GooglePlayBilling;
                    else if (ps->as_string() == "mezon_web_checkout") req_prov = PaymentProvider::MezonWebCheckout;
                    else {
                        status = cap_status::INVALID_ARGS;
                        body = err_json("Unknown payment provider");
                        break;
                    }
                }
                if (product_id.empty() || amount <= 0 || idem.empty()) {
                    status = cap_status::INVALID_ARGS;
                    body = err_json("Invalid purchase parameters");
                    break;
                }
                if (in_flight_payment_reqs_.size() >= 4) {
                    status = cap_status::RATE_LIMITED;
                    body = err_json("Too many pending payment confirmations");
                    break;
                }
                try {
                    chat.consume_gesture_token(gesture_tok);
                } catch (const PolicyError& e) {
                    status = (e.kind == PolicyError::Kind::GestureRequired)
                        ? cap_status::GESTURE_REQUIRED : cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                    break;
                }
                PaymentProvider required = PaymentProvider::MezonWebCheckout;
                if (payments.platform() == HostPlatformKind::Ios) required = PaymentProvider::AppleIap;
                else if (payments.platform() == HostPlatformKind::Android) required = PaymentProvider::GooglePlayBilling;
                PaymentProvider effective = req_prov.value_or(required);
                if ((payments.platform() == HostPlatformKind::Ios ||
                     payments.platform() == HostPlatformKind::Android) &&
                    (pkind == PaymentKind::DigitalGood || pkind == PaymentKind::Subscription) &&
                    effective != required) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json(std::string("Store compliance requires '") +
                                    payment_provider_str(required) + "'");
                    break;
                }
                PendingPaymentRequest preq;
                preq.req_id = req_id;
                preq.product_id = std::move(product_id);
                preq.amount_minor = amount;
                preq.currency = std::move(currency);
                preq.kind = pkind;
                preq.requested_provider = effective;
                preq.idempotency_key = std::move(idem);
                preq.gesture_token = gesture_tok;
                // Keep in_flight record; payments.authorize_purchase runs on host resolution.
                in_flight_payment_reqs_.emplace(req_id, InFlightPayment{preq});
                pending_payment_requests_.push_back(std::move(preq));
                return {};
            } else {
                status = cap_status::INVALID_ARGS;
                body = err_json("Unknown PAYMENTS method");
            }
            break;
        }
        case cap_id::COMPUTE: {
            if (mid != 1) {
                status = cap_status::INVALID_ARGS;
                body = err_json("Unknown COMPUTE method");
                break;
            }
            std::string fn_name = args.get("fnName") ? args.get("fnName")->as_string() : "";
            std::string in_b64 = args.get("inputBase64") ? args.get("inputBase64")->as_string() : "";
            if (in_b64.size() > 1400000) {
                status = cap_status::INVALID_ARGS;
                body = err_json("Compute input exceeds 1 MiB cap");
                break;
            }
            std::vector<uint8_t> in_bytes;
            try {
                in_bytes = base64_decode(in_b64);
            } catch (...) {
                return {encode_control_message(ControlMessage::cap_result(
                    req_id, cap_status::INVALID_ARGS, err_json("Invalid base64 input")))};
            }
            if (in_bytes.size() > 1024 * 1024) {
                status = cap_status::INVALID_ARGS;
                body = err_json("Compute input exceeds 1 MiB cap");
                break;
            }
            try {
                auto out = invoke_wasm_compute(fn_name, in_bytes.data(), in_bytes.size());
                JsonValue resp = JsonValue::object();
                resp.set("outputBase64", JsonValue(base64_encode(out.data(), out.size())));
                status = cap_status::OK;
                body = resp.dump(false);
            } catch (const std::exception& e) {
                status = cap_status::HOST_ERROR;
                body = err_json(e.what());
            }
            break;
        }
        case cap_id::LOG:
            return {};
        case cap_id::PERMISSIONS: {
            if (mid == 1) {
                JsonValue grants = JsonValue::object();
                const auto* arr = args.get("scopes");
                if (arr && arr->is_array()) {
                    bool bad = false;
                    for (const auto& item : arr->as_array()) {
                        if (!item.is_string()) { bad = true; break; }
                        auto sc = parse_permission_scope(item.as_string());
                        if (!sc.has_value()) { bad = true; break; }
                        grants.set(permission_scope_str(*sc),
                                   JsonValue(permission_status_str(permissions.status(*sc))));
                    }
                    if (bad) {
                        status = cap_status::INVALID_ARGS;
                        body = err_json("Unknown permission scope");
                        break;
                    }
                } else {
                    for (PermissionScope sc : {PermissionScope::Camera, PermissionScope::Audio,
                                               PermissionScope::WalletSendToken}) {
                        grants.set(permission_scope_str(sc),
                                   JsonValue(permission_status_str(permissions.status(sc))));
                    }
                }
                JsonValue out = JsonValue::object();
                out.set("grants", std::move(grants));
                status = cap_status::OK;
                body = out.dump(false);
            } else if (mid == 2) {
                std::string scope_s = (args.get("scope") && args.get("scope")->is_string())
                                          ? args.get("scope")->as_string()
                                          : "";
                auto sc = parse_permission_scope(scope_s);
                if (!sc.has_value()) {
                    status = cap_status::INVALID_ARGS;
                    body = err_json("Unknown permission scope");
                    break;
                }
                if (!permissions.is_declared(*sc)) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json("Permission scope not declared in manifest");
                    break;
                }
                try {
                    chat.consume_gesture_token(gesture_tok);
                } catch (const PolicyError& e) {
                    status = (e.kind == PolicyError::Kind::GestureRequired)
                                 ? cap_status::GESTURE_REQUIRED
                                 : cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                    break;
                }
                if (permissions.status(*sc) == PermissionStatus::Granted) {
                    JsonValue out = JsonValue::object();
                    out.set("scope", JsonValue(permission_scope_str(*sc)));
                    out.set("status", JsonValue("granted"));
                    out.set("mode", JsonValue(permission_mode_str(permissions.mode(*sc))));
                    status = cap_status::OK;
                    body = out.dump(false);
                    break;
                }
                if (in_flight_permission_reqs_.size() >= 8) {
                    status = cap_status::RATE_LIMITED;
                    body = err_json("Too many pending permission prompts");
                    break;
                }
                PendingPermissionRequest pr;
                pr.req_id = req_id;
                pr.scope = *sc;
                if (const auto* rs = args.get("reason"); rs && rs->is_string()) {
                    pr.reason = rs->as_string().substr(0, 256);
                }
                pr.gesture_token = gesture_tok;
                in_flight_permission_reqs_.emplace(req_id, pr);
                pending_permission_requests_.push_back(std::move(pr));
                return {};
            } else if (mid == 3) {
                std::string scope_s = (args.get("scope") && args.get("scope")->is_string())
                                          ? args.get("scope")->as_string()
                                          : "";
                auto sc = parse_permission_scope(scope_s);
                if (!sc.has_value()) {
                    status = cap_status::INVALID_ARGS;
                    body = err_json("Unknown permission scope");
                    break;
                }
                try {
                    permissions.revoke(*sc);
                    JsonValue out = JsonValue::object();
                    out.set("scope", JsonValue(permission_scope_str(*sc)));
                    out.set("status", JsonValue("prompt"));
                    status = cap_status::OK;
                    body = out.dump(false);
                } catch (const PolicyError& e) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                }
            } else {
                status = cap_status::INVALID_ARGS;
                body = err_json("Unknown PERMISSIONS method");
            }
            break;
        }
        case cap_id::WALLET: {
            if (mid == 1) {
                JsonValue out = JsonValue::object();
                out.set("enabled", JsonValue(wallet.enabled()));
                out.set("sendToken", JsonValue(wallet.enabled()));
                out.set("permission",
                        JsonValue(permission_status_str(
                            permissions.status(PermissionScope::WalletSendToken))));
                status = cap_status::OK;
                body = out.dump(false);
            } else if (mid == 2) {
                if (!wallet.enabled()) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json("wallet_send_token disabled in manifest");
                    break;
                }
                WalletTransferParams wp;
                if (const auto* v = args.get("recipientId"); v && v->is_string()) {
                    wp.recipient_id = trim_ascii(v->as_string());
                }
                if (const auto* v = args.get("amount")) {
                    if (v->is_string()) {
                        wp.amount = trim_ascii(v->as_string());
                    } else if (v->is_int()) {
                        if (v->kind() == JsonValue::Kind::UInt) {
                            uint64_t uv = v->as_u64();
                            if (uv > 0) wp.amount = std::to_string(uv);
                        } else {
                            int64_t iv = v->as_i64();
                            if (iv > 0) wp.amount = std::to_string(iv);
                        }
                    }
                }
                if (const auto* v = args.get("token"); v && !v->is_null()) {
                    wp.token = v->is_string() ? upper_ascii(trim_ascii(v->as_string())) : "";
                } else {
                    wp.token = "MEZON";
                }
                if (const auto* v = args.get("purpose"); v && v->is_string()) {
                    auto pp = parse_wallet_purpose(trim_ascii(v->as_string()));
                    if (!pp.has_value()) {
                        status = cap_status::INVALID_ARGS;
                        body = err_json("Invalid wallet transfer purpose");
                        break;
                    }
                    wp.purpose = *pp;
                }
                if (const auto* v = args.get("memo"); v && v->is_string()) wp.memo = v->as_string();
                if (const auto* v = args.get("idempotencyKey"); v && v->is_string()) {
                    wp.idempotency_key = trim_ascii(v->as_string());
                }

                try {
                    chat.consume_gesture_token(gesture_tok);
                } catch (const PolicyError& e) {
                    status = (e.kind == PolicyError::Kind::GestureRequired)
                                 ? cap_status::GESTURE_REQUIRED
                                 : cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                    break;
                }
                try {
                    wallet.validate_transfer_params(wp);
                    if (auto cached = wallet.find_cached_receipt(wp)) {
                        status = cap_status::OK;
                        body = build_wallet_receipt_json(*cached).dump(false);
                        break;
                    }
                } catch (const PolicyError& e) {
                    status = (std::string(e.what()).find("store billing") != std::string::npos ||
                              std::string(e.what()).find("disabled") != std::string::npos)
                                 ? cap_status::PERMISSION_DENIED
                                 : cap_status::INVALID_ARGS;
                    body = err_json(e.what());
                    break;
                }
                std::string wp_fp = wallet.fingerprint(wp);
                bool inflight_conflict = false;
                bool inflight_dup = false;
                for (const auto& kv : in_flight_wallet_reqs_) {
                    if (kv.second.params.idempotency_key == wp.idempotency_key) {
                        if (wallet.fingerprint(kv.second.params) != wp_fp) {
                            inflight_conflict = true;
                        } else {
                            inflight_dup = true;
                        }
                        break;
                    }
                }
                if (inflight_conflict) {
                    status = cap_status::INVALID_ARGS;
                    body = err_json("Idempotency key reused concurrently with mismatched wallet parameters");
                    break;
                }
                if (inflight_dup) {
                    status = cap_status::RATE_LIMITED;
                    body = err_json("Wallet transfer with this idempotencyKey is already pending confirmation");
                    break;
                }
                PermissionStatus perm_status = permissions.status(PermissionScope::WalletSendToken);
                if (perm_status == PermissionStatus::Undeclared || perm_status == PermissionStatus::Denied) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json(perm_status == PermissionStatus::Undeclared
                                        ? "wallet_send_token disabled in manifest"
                                        : "wallet.send_token permission denied by user");
                    break;
                }
                if (in_flight_wallet_reqs_.size() >= 4) {
                    status = cap_status::RATE_LIMITED;
                    body = err_json("Too many pending wallet transfer confirmations");
                    break;
                }
                PendingWalletTransferRequest wr;
                wr.req_id = req_id;
                wr.params = std::move(wp);
                wr.permission_status = perm_status;
                wr.gesture_token = gesture_tok;
                in_flight_wallet_reqs_.emplace(req_id, wr);
                pending_wallet_requests_.push_back(std::move(wr));
                return {};
            } else {
                status = cap_status::INVALID_ARGS;
                body = err_json("Unknown WALLET method");
            }
            break;
        }
        default:
            status = cap_status::PERMISSION_DENIED;
            body = err_json("Unsupported capability");
            break;
    }

    std::vector<std::vector<uint8_t>> out;
    out.push_back(encode_control_message(ControlMessage::cap_result(req_id, status, body)));
    if (follow_up_chunk.has_value()) {
        out.push_back(std::move(*follow_up_chunk));
    }
    return out;
}

void CappHost::set_remote_video_tracks(RemoteVideoTracksSnapshot snapshot) {
    remote_video_snapshot_ = std::move(snapshot);
    ++state_version_;
    std::string payload = remote_video_snapshot_to_json(remote_video_snapshot_).dump(false);
    std::vector<std::vector<uint8_t>> packets;
    packets.reserve(remote_video_subscriptions_.size());
    for (auto& kv : remote_video_subscriptions_) {
        packets.push_back(encode_control_message(
            ControlMessage::cap_stream_chunk(kv.first, kv.second, false, payload)));
        ++kv.second;
    }
    for (const auto& pkt : packets) {
        sandbox->receive_host_message(pkt);
    }
    pump_outbound();
}

std::vector<ActiveVideoTileBinding> CappHost::active_video_tile_bindings() const {
    std::vector<ActiveVideoTileBinding> out;
    for (const auto& d : view_model.descriptors()) {
        if (d.kind != node_kind::VIDEO_TILE) continue;
        bool authorized = d.track_id.has_value() &&
                          media.is_track_authorized(remote_video_snapshot_, *d.track_id);
        out.push_back(ActiveVideoTileBinding{
            d.node_id,
            d.rect,
            d.track_id,
            authorized,
            d.video_fit.value_or("cover"),
            d.video_mirror,
            d.video_quality.value_or("auto"),
        });
    }
    return out;
}

JsonValue CappHost::active_video_tile_bindings_json() const {
    JsonValue arr = JsonValue::array();
    for (const auto& b : active_video_tile_bindings()) {
        arr.push_back(active_video_tile_binding_to_json(b));
    }
    return arr;
}

void CappHost::press_button(uint32_t node_id) {
    const HostNode* node = view_model.tree.get_node(node_id);
    if (!node) throw HostValidationError("Missing node for press_button");
    auto it = node->handlers.find(event_kind::PRESS);
    if (it == node->handlers.end()) {
        throw HostValidationError("No PRESS handler on node " + std::to_string(node_id));
    }
    uint64_t tok = chat.mint_token();
    uint32_t seq = event_seq_++;
    auto msg = encode_control_message(
        ControlMessage::ui_event(it->second, node_id, event_kind::PRESS, seq, tok, {}));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

uint32_t CappHost::commit_input_text(uint32_t node_id, const std::string& text, bool ime_composing) {
    const HostNode* existing = view_model.tree.get_node(node_id);
    uint32_t next_rev = existing ? (existing->input_revision + 1) : 1;
    view_model.tree.set_input_state(node_id, text, next_rev, ime_composing);

    if (!ime_composing) {
        const HostNode* node = view_model.tree.get_node(node_id);
        if (node) {
            auto it = node->handlers.find(event_kind::CHANGE);
            if (it != node->handlers.end()) {
                uint32_t seq = event_seq_++;
                auto msg = encode_control_message(ControlMessage::ui_event(
                    it->second, node_id, event_kind::CHANGE, seq, 0,
                    {
                        DecodedTlv{event_field_id::VALUE, type_tag::INLINE_UTF8, {},
                                   TlvValue::make_inline_utf8(text)},
                        DecodedTlv{event_field_id::REVISION, type_tag::U32, {},
                                   TlvValue::make_u32(next_rev)},
                    }));
                sandbox->receive_host_message(msg);
                pump_outbound();
            }
        }
    }
    return next_rev;
}

std::vector<uint8_t> CappHost::read_asset(const std::string& asset_path) const {
    if (!cached_reader_) {
        const_cast<CappHost*>(this)->cached_reader_ = std::make_unique<MzaReader>(
            open_mza(mza_bytes_.data(), mza_bytes_.size(), OpenMzaOptions{}));
    }
    return cached_reader_->read_file(asset_path);
}

void CappHost::dispatch_switch_change(uint32_t node_id, bool checked) {
    const HostNode* node = view_model.tree.get_node(node_id);
    if (!node) throw HostValidationError("Missing node for switch");
    auto it = node->handlers.find(event_kind::CHANGE);
    if (it == node->handlers.end()) {
        throw HostValidationError("No CHANGE handler on node " + std::to_string(node_id));
    }
    uint64_t tok = chat.mint_token();
    uint32_t seq = event_seq_++;
    auto msg = encode_control_message(ControlMessage::ui_event(
        it->second, node_id, event_kind::CHANGE, seq, tok,
        {DecodedTlv{event_field_id::CHECKED, type_tag::BOOL, {}, TlvValue::make_bool(checked)}}));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

void CappHost::dispatch_submit(uint32_t node_id) {
    const HostNode* node = view_model.tree.get_node(node_id);
    if (!node) throw HostValidationError("Missing node for submit");
    auto it = node->handlers.find(event_kind::SUBMIT);
    if (it == node->handlers.end()) {
        throw HostValidationError("No SUBMIT handler on node " + std::to_string(node_id));
    }
    uint64_t tok = chat.mint_token();
    uint32_t seq = event_seq_++;
    auto msg = encode_control_message(
        ControlMessage::ui_event(it->second, node_id, event_kind::SUBMIT, seq, tok, {}));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

void CappHost::dispatch_visible_range(uint32_t node_id, int32_t start_index, int32_t end_index) {
    const HostNode* node = view_model.tree.get_node(node_id);
    if (!node) return;
    auto it = node->handlers.find(event_kind::VISIBLE_RANGE_CHANGE);
    if (it == node->handlers.end()) return;
    uint32_t seq = event_seq_++;
    auto msg = encode_control_message(ControlMessage::ui_event(
        it->second, node_id, event_kind::VISIBLE_RANGE_CHANGE, seq, 0,
        {
            DecodedTlv{event_field_id::START_INDEX, type_tag::I32, {}, TlvValue::make_i32(start_index)},
            DecodedTlv{event_field_id::END_INDEX, type_tag::I32, {}, TlvValue::make_i32(end_index)},
        }));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

void CappHost::dispatch_dismiss(uint32_t node_id) {
    const HostNode* node = view_model.tree.get_node(node_id);
    if (!node) throw HostValidationError("Missing node for dismiss");
    auto it = node->handlers.find(event_kind::DISMISS);
    if (it == node->handlers.end()) {
        throw HostValidationError("No DISMISS handler on node " + std::to_string(node_id));
    }
    uint32_t seq = event_seq_++;
    auto msg = encode_control_message(
        ControlMessage::ui_event(it->second, node_id, event_kind::DISMISS, seq, 0, {}));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

std::vector<JsonValue> CappHost::take_posted_cards() {
    std::vector<JsonValue> out;
    out.swap(posted_cards);
    return out;
}

Surface2dFrame CappHost::submit_surface2d_packet(const uint8_t* packet_bytes, size_t len) {
    Surface2dFrame frame = decode_surface2d_frame(packet_bytes, len);
    const HostNode* node = view_model.tree.get_node(frame.node_id);
    if (!node || node->kind != node_kind::SURFACE_2D) {
        throw HostValidationError("Surface2D packet targets invalid or non-SURFACE_2D node");
    }
    if (surface2d_frames.size() >= 64) {
        surface2d_frames.erase(surface2d_frames.begin());
    }
    surface2d_frames.push_back(frame);
    ++state_version_;
    return frame;
}

std::vector<Surface2dFrame> CappHost::take_surface2d_frames() {
    std::vector<Surface2dFrame> out;
    out.swap(surface2d_frames);
    return out;
}

void CappHost::dispatch_surface_frame_tick(
    uint32_t node_id, uint32_t frame_seq, double timestamp_ms,
    float width_dp, float height_dp) {
    auto msg = encode_control_message(
        ControlMessage::surface_frame_tick(node_id, frame_seq, timestamp_ms, width_dp, height_dp));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

std::vector<uint8_t> CappHost::invoke_wasm_compute(
    const std::string& fn_name, const uint8_t* input, size_t input_len) const {
    if (!wasm_engine.has_value()) {
        throw HostValidationError("wasm_compute module not configured");
    }
    return wasm_engine->invoke(fn_name, input, input_len);
}

void CappHost::update_env(
    float viewport_width, float viewport_height, LayoutDir dir,
    uint8_t theme_token_set, const std::string& locale) {
    view_model.viewport_width = viewport_width;
    view_model.viewport_height = viewport_height;
    view_model.dir = dir;
    view_model.recompute_layout();
    ++state_version_;

    auto msg = encode_control_message(ControlMessage::host_update(
        viewport_width < 600.0f ? 0 : 1,
        viewport_width,
        viewport_height,
        0.0f, 0.0f, 0.0f, 0.0f,
        theme_token_set,
        dir == LayoutDir::Rtl ? 1 : 0,
        0,
        locale));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

std::vector<PendingNetRequest> CappHost::take_pending_net_requests() {
    std::vector<PendingNetRequest> out;
    out.swap(pending_net_requests_);
    return out;
}

JsonValue CappHost::take_pending_net_requests_json() {
    JsonValue arr = JsonValue::array();
    for (const auto& r : take_pending_net_requests()) {
        arr.push_back(pending_net_request_to_json(r));
    }
    return arr;
}

void CappHost::resolve_net_response(
    uint32_t req_id, uint16_t status, const std::string& response_json) {
    if (in_flight_net_reqs_.erase(req_id) == 0) {
        return;
    }
    auto msg = encode_control_message(
        ControlMessage::cap_result(req_id, status, response_json));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

void CappHost::set_host_session_web_app_data(std::string web_app_data) {
    if (web_app_data.empty()) {
        host_session_web_app_data_.reset();
    } else {
        host_session_web_app_data_ = std::move(web_app_data);
    }
}

std::vector<PendingAuthRequest> CappHost::take_pending_auth_requests() {
    std::vector<PendingAuthRequest> out;
    out.swap(pending_auth_requests_);
    return out;
}

JsonValue CappHost::take_pending_auth_requests_json() {
    JsonValue arr = JsonValue::array();
    for (const auto& r : take_pending_auth_requests()) {
        arr.push_back(pending_auth_request_to_json(r));
    }
    return arr;
}

void CappHost::resolve_auth_response(
    uint32_t req_id, uint16_t status, const std::string& response_utf8) {
    auto it = in_flight_auth_reqs_.find(req_id);
    if (it == in_flight_auth_reqs_.end()) {
        return;
    }
    uint16_t method_id = it->second;
    in_flight_auth_reqs_.erase(it);

    std::string payload;
    if (status == cap_status::OK) {
        if (!response_utf8.empty()) {
            host_session_web_app_data_ = response_utf8;
            payload = (method_id == 2)
                ? parse_web_app_data_assertion_json(
                      response_utf8, host_user_id_, host_display_name_)
                      .dump(false)
                : JsonValue(response_utf8).dump(false);
        } else {
            status = cap_status::HOST_ERROR;
            payload = R"({"error":"Empty host session assertion"})";
        }
    } else if (!response_utf8.empty() && response_utf8.front() == '{') {
        payload = response_utf8;
    } else {
        JsonValue err = JsonValue::object();
        err.set("error", JsonValue(response_utf8.empty() ? "Host auth failed" : response_utf8));
        payload = err.dump(false);
    }

    auto msg = encode_control_message(ControlMessage::cap_result(req_id, status, payload));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

JsonValue pending_media_command_to_json(const PendingMediaCommand& c) {
    JsonValue obj = JsonValue::object();
    obj.set("reqId", JsonValue(c.req_id));
    obj.set("methodId", JsonValue(c.method_id));
    if (!c.room_key.empty()) obj.set("roomKey", JsonValue(c.room_key));
    obj.set("audio", JsonValue(c.audio));
    obj.set("video", JsonValue(c.video));
    obj.set("enabled", JsonValue(c.enabled));
    return obj;
}

std::vector<PendingMediaCommand> CappHost::take_pending_media_commands() {
    std::vector<PendingMediaCommand> out;
    out.swap(pending_media_commands_);
    return out;
}

JsonValue CappHost::take_pending_media_commands_json() {
    JsonValue arr = JsonValue::array();
    for (const auto& c : take_pending_media_commands()) {
        arr.push_back(pending_media_command_to_json(c));
    }
    return arr;
}

void CappHost::set_voice_session_json(const std::string& snapshot_json) {
    JsonValue parsed = parse_json(snapshot_json);
    voice_session_json_ = parsed.dump(false);
    ++state_version_;
    std::vector<std::vector<uint8_t>> packets;
    packets.reserve(voice_session_subscriptions_.size());
    for (auto& kv : voice_session_subscriptions_) {
        packets.push_back(encode_control_message(
            ControlMessage::cap_stream_chunk(kv.first, kv.second, false, voice_session_json_)));
        ++kv.second;
    }
    for (const auto& pkt : packets) {
        sandbox->receive_host_message(pkt);
    }
    pump_outbound();
}

void CappHost::resolve_media_response(
    uint32_t req_id, uint16_t status, const std::string& snapshot_json) {
    if (in_flight_media_reqs_.erase(req_id) == 0) {
        return;
    }
    std::string payload = snapshot_json;
    if (status == cap_status::OK) {
        try {
            JsonValue parsed = parse_json(snapshot_json);
            voice_session_json_ = parsed.dump(false);
            payload = voice_session_json_;
            ++state_version_;
        } catch (...) {
            status = cap_status::HOST_ERROR;
            payload = R"({"error":"Invalid voice session snapshot"})";
        }
    } else if (payload.empty() || payload.front() != '{') {
        JsonValue err = JsonValue::object();
        err.set("error", JsonValue(payload.empty() ? "Voice room error" : payload));
        payload = err.dump(false);
    }
    auto msg = encode_control_message(ControlMessage::cap_result(req_id, status, payload));
    sandbox->receive_host_message(msg);
    if (status == cap_status::OK && !voice_session_subscriptions_.empty()) {
        std::vector<std::vector<uint8_t>> packets;
        packets.reserve(voice_session_subscriptions_.size());
        for (auto& kv : voice_session_subscriptions_) {
            packets.push_back(encode_control_message(
                ControlMessage::cap_stream_chunk(kv.first, kv.second, false, voice_session_json_)));
            ++kv.second;
        }
        for (const auto& pkt : packets) {
            sandbox->receive_host_message(pkt);
        }
    }
    pump_outbound();
}

JsonValue pending_payment_request_to_json(const PendingPaymentRequest& p) {
    JsonValue obj = JsonValue::object();
    obj.set("reqId", JsonValue(p.req_id));
    obj.set("productId", JsonValue(p.product_id));
    obj.set("amountMinor", JsonValue(p.amount_minor));
    obj.set("currency", JsonValue(p.currency));
    const char* kind_s = "digital_good";
    if (p.kind == PaymentKind::Subscription) kind_s = "subscription";
    else if (p.kind == PaymentKind::PhysicalGood) kind_s = "physical_good";
    obj.set("kind", JsonValue(kind_s));
    if (p.requested_provider.has_value()) {
        obj.set("provider", JsonValue(payment_provider_str(*p.requested_provider)));
    }
    obj.set("idempotencyKey", JsonValue(p.idempotency_key));
    return obj;
}

std::vector<PendingPaymentRequest> CappHost::take_pending_payment_requests() {
    std::vector<PendingPaymentRequest> out;
    out.swap(pending_payment_requests_);
    return out;
}

JsonValue CappHost::take_pending_payment_requests_json() {
    JsonValue arr = JsonValue::array();
    for (const auto& p : take_pending_payment_requests()) {
        arr.push_back(pending_payment_request_to_json(p));
    }
    return arr;
}

void CappHost::resolve_payment_response(
    uint32_t req_id, uint16_t status, const std::string& response_json) {
    auto it = in_flight_payment_reqs_.find(req_id);
    if (it == in_flight_payment_reqs_.end()) {
        return;
    }
    in_flight_payment_reqs_.erase(it);
    auto msg = encode_control_message(
        ControlMessage::cap_result(req_id, status, response_json));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

void CappHost::set_permission_grants_json(const std::string& grants_json) {
    JsonValue obj = parse_json(grants_json);
    if (!obj.is_object()) {
        throw std::invalid_argument("grants_json must be a JSON object");
    }
    for (const auto& kv : obj.as_object()) {
        auto sc = parse_permission_scope(kv.first);
        if (!sc.has_value()) continue;
        if (!kv.second.is_object()) continue;
        const auto* st = kv.second.get("status");
        if (!st || !st->is_string()) continue;
        if (st->as_string() == "prompt") {
            if (permissions.is_declared(*sc)) permissions.revoke(*sc);
        } else if (st->as_string() == "granted") {
            const auto* md = kv.second.get("mode");
            PermissionGrantMode mode = (md && md->is_string() && md->as_string() == "always")
                                           ? PermissionGrantMode::Always
                                           : PermissionGrantMode::Once;
            permissions.set_grant(*sc, true, mode);
        } else if (st->as_string() == "denied") {
            permissions.set_grant(*sc, false, PermissionGrantMode::Denied);
        }
    }
}

JsonValue pending_permission_request_to_json(const PendingPermissionRequest& r) {
    JsonValue obj = JsonValue::object();
    obj.set("reqId", JsonValue(r.req_id));
    obj.set("scope", JsonValue(permission_scope_str(r.scope)));
    if (!r.reason.empty()) obj.set("reason", JsonValue(r.reason));
    return obj;
}

std::vector<PendingPermissionRequest> CappHost::take_pending_permission_requests() {
    std::vector<PendingPermissionRequest> out;
    out.swap(pending_permission_requests_);
    return out;
}

JsonValue CappHost::take_pending_permission_requests_json() {
    JsonValue arr = JsonValue::array();
    for (const auto& r : take_pending_permission_requests()) {
        arr.push_back(pending_permission_request_to_json(r));
    }
    return arr;
}

void CappHost::resolve_permission_response(
    uint32_t req_id, uint16_t status, const std::string& response_json) {
    auto it = in_flight_permission_reqs_.find(req_id);
    if (it == in_flight_permission_reqs_.end()) return;
    PermissionScope scope = it->second.scope;
    in_flight_permission_reqs_.erase(it);
    std::string payload = response_json;
    if (status == cap_status::OK) {
        try {
            JsonValue obj = parse_json(response_json);
            if (!obj.is_object()) {
                throw std::invalid_argument("Permission response must be a JSON object");
            }
            bool granted = false;
            if (const auto* g = obj.get("granted"); g && g->is_bool()) granted = g->as_bool();
            else if (const auto* s = obj.get("status"); s && s->is_string()) granted = (s->as_string() == "granted");
            PermissionGrantMode mode = PermissionGrantMode::Once;
            if (const auto* m = obj.get("mode"); m && m->is_string() && m->as_string() == "always") {
                mode = PermissionGrantMode::Always;
            }
            PermissionGrantMode eff_mode = granted ? mode : PermissionGrantMode::Denied;
            permissions.set_grant(scope, granted, eff_mode);
            JsonValue norm = JsonValue::object();
            norm.set("scope", JsonValue(permission_scope_str(scope)));
            norm.set("status", JsonValue(granted ? "granted" : "denied"));
            norm.set("mode", JsonValue(permission_mode_str(eff_mode)));
            payload = norm.dump(false);
        } catch (const PolicyError& e) {
            status = cap_status::PERMISSION_DENIED;
            JsonValue err = JsonValue::object();
            err.set("error", JsonValue(e.what()));
            payload = err.dump(false);
        } catch (...) {
            status = cap_status::HOST_ERROR;
            payload = R"({"error":"Invalid permission response JSON"})";
        }
    } else if (payload.empty() || payload.front() != '{') {
        JsonValue err = JsonValue::object();
        err.set("error", JsonValue(payload.empty() ? "Permission request failed" : payload));
        payload = err.dump(false);
    }
    auto msg = encode_control_message(ControlMessage::cap_result(req_id, status, payload));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

JsonValue pending_wallet_request_to_json(const PendingWalletTransferRequest& r) {
    JsonValue obj = JsonValue::object();
    obj.set("reqId", JsonValue(r.req_id));
    obj.set("recipientId", JsonValue(r.params.recipient_id));
    obj.set("amount", JsonValue(r.params.amount));
    obj.set("token", JsonValue(r.params.token));
    obj.set("purpose", JsonValue(wallet_purpose_str(r.params.purpose)));
    if (!r.params.memo.empty()) obj.set("memo", JsonValue(r.params.memo));
    obj.set("idempotencyKey", JsonValue(r.params.idempotency_key));
    obj.set("permissionStatus", JsonValue(permission_status_str(r.permission_status)));
    return obj;
}

std::vector<PendingWalletTransferRequest> CappHost::take_pending_wallet_requests() {
    std::vector<PendingWalletTransferRequest> out;
    out.swap(pending_wallet_requests_);
    return out;
}

JsonValue CappHost::take_pending_wallet_requests_json() {
    JsonValue arr = JsonValue::array();
    for (const auto& r : take_pending_wallet_requests()) {
        arr.push_back(pending_wallet_request_to_json(r));
    }
    return arr;
}

void CappHost::resolve_wallet_response(
    uint32_t req_id, uint16_t status, const std::string& response_json) {
    auto it = in_flight_wallet_reqs_.find(req_id);
    if (it == in_flight_wallet_reqs_.end()) return;
    PendingWalletTransferRequest pending = std::move(it->second);
    in_flight_wallet_reqs_.erase(it);
    std::string payload = response_json;
    if (status == cap_status::OK) {
        try {
            JsonValue obj = parse_json(response_json);
            if (!obj.is_object()) {
                throw std::invalid_argument("Wallet response must be a JSON object");
            }
            std::string tx_id;
            if (const auto* v = obj.get("transactionId"); v && v->is_string()) tx_id = v->as_string();
            std::string tx_hash;
            if (const auto* v = obj.get("txHash"); v && v->is_string()) tx_hash = v->as_string();
            uint64_t ts_ms = 0;
            if (const auto* v = obj.get("timestampMs"); v && v->is_number()) ts_ms = v->as_u64(0);
            if (permissions.status(PermissionScope::WalletSendToken) == PermissionStatus::Prompt) {
                PermissionGrantMode mode = PermissionGrantMode::Once;
                if (const auto* m = obj.get("permissionMode"); m && m->is_string() && m->as_string() == "always") {
                    mode = PermissionGrantMode::Always;
                }
                permissions.set_grant(PermissionScope::WalletSendToken, true, mode);
            }
            auto receipt = wallet.record_confirmed_transfer(pending.params, tx_id, tx_hash, ts_ms);
            permissions.consume_if_once(PermissionScope::WalletSendToken);
            payload = build_wallet_receipt_json(receipt).dump(false);
        } catch (const PolicyError& e) {
            permissions.consume_if_once(PermissionScope::WalletSendToken);
            status = (std::string(e.what()).find("store billing") != std::string::npos ||
                      std::string(e.what()).find("disabled") != std::string::npos)
                         ? cap_status::PERMISSION_DENIED
                         : cap_status::INVALID_ARGS;
            JsonValue err = JsonValue::object();
            err.set("error", JsonValue(e.what()));
            payload = err.dump(false);
        } catch (...) {
            permissions.consume_if_once(PermissionScope::WalletSendToken);
            status = cap_status::HOST_ERROR;
            payload = R"({"error":"Invalid wallet response JSON"})";
        }
    } else {
        permissions.consume_if_once(PermissionScope::WalletSendToken);
        if (payload.empty() || payload.front() != '{') {
            JsonValue err = JsonValue::object();
            err.set("error", JsonValue(payload.empty() ? "Wallet transfer failed" : payload));
            payload = err.dump(false);
        }
    }
    auto msg = encode_control_message(ControlMessage::cap_result(req_id, status, payload));
    sandbox->receive_host_message(msg);
    pump_outbound();
}

void CappHost::sync_clock(uint64_t elapsed_ms) {
    sandbox->sync_clock(elapsed_ms);
}

int32_t CappHost::tick_timers(uint64_t elapsed_ms) {
    int32_t fired = sandbox->tick_timers(elapsed_ms);
    if (fired > 0 || sandbox->last_tick_had_exception()) {
        pump_outbound();
    }
    return fired;
}

int64_t CappHost::next_timer_delay_ms() const {
    return sandbox->next_timer_delay_ms();
}

}  // namespace mezon::capp
