#include "host.hpp"
#include "crypto.hpp"

#include <algorithm>
#include <cctype>
#include <utility>

namespace mezon::capp {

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
    std::string entry_js = reader.read_text(manifest.entry);

    InMemoryKeyring default_keyring;
    KeyringProvider& kr = keyring ? *keyring : default_keyring;
    EncryptedKvStore kv = (cfg.kv_db_path.has_value() && !cfg.kv_db_path->empty() && cfg.kv_dek.has_value())
        ? EncryptedKvStore::open_file(*cfg.kv_db_path, *cfg.kv_dek, budgets.effective_kv_quota_bytes)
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
    if (!manifest.capabilities.sfu_remote_video) {
        limits.max_video_tiles = 0;
    }
    CappViewModel view_model(limits, cfg.viewport_width, cfg.viewport_height);

    auto sandbox = std::make_unique<QuickJsSandbox>(
        budgets.ceilings.max_heap_mb * 1024 * 1024,
        budgets.ceilings.tick_timeout_ms);
    sandbox->eval_script(entry_js, manifest.entry.c_str());

    std::vector<std::string> supported_features{"surface2d"};
    if (wasm_engine.has_value()) supported_features.emplace_back("wasm_compute");
    if (manifest.capabilities.sfu_audio_meter) supported_features.emplace_back("sfu_audio_meter");
    if (manifest.capabilities.sfu_remote_video) supported_features.emplace_back("sfu_remote_video");
    if (manifest.capabilities.payments) supported_features.emplace_back("payments");

    sandbox->mount_app_with_features(
        cfg.instance_id, cfg.user_id, cfg.display_name, cfg.channel_id, supported_features);

    std::vector<uint8_t> mza_copy(mza_bytes, mza_bytes + mza_len);
    auto host = std::unique_ptr<CappHost>(new CappHost(
        std::move(manifest),
        std::move(sandbox),
        std::move(view_model),
        std::move(kv),
        std::move(auth),
        std::move(net),
        std::move(wasm_engine),
        std::move(auth_pub),
        std::move(mza_copy)));
    host->pump_outbound();
    return host;
}

void CappHost::pump_outbound() {
    while (true) {
        auto commits = sandbox->drain_commits();
        auto cap_calls = sandbox->drain_cap_calls();
        auto surface_frames = sandbox->drain_surface_frames();
        if (commits.empty() && cap_calls.empty() && surface_frames.empty()) break;

        for (auto& packet : commits) {
            view_model.apply_commit_and_layout(packet.data(), packet.size());
            uint32_t seq = view_model.tree.commit_seq();
            applied_commits.push_back(std::move(packet));
            auto ack = encode_control_message(ControlMessage::ack_commit(seq, 1, 50));
            sandbox->receive_host_message(ack);
        }

        for (const auto& frame_bytes : surface_frames) {
            surface2d_frames.push_back(
                decode_surface2d_frame(frame_bytes.data(), frame_bytes.size()));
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
        in_flight_net_reqs_.erase(decoded.req_id);
        pending_net_requests_.erase(
            std::remove_if(pending_net_requests_.begin(), pending_net_requests_.end(),
                           [&](const PendingNetRequest& r) { return r.req_id == decoded.req_id; }),
            pending_net_requests_.end());
        return {};
    }
    if (decoded.kind != ControlMessage::Kind::CapCall) {
        return {};
    }

    uint32_t req_id = decoded.req_id;
    uint16_t cid = decoded.cap_id;
    uint16_t mid = decoded.method_id;
    uint64_t gesture_tok = decoded.user_gesture_token;

    JsonValue args = JsonValue::object();
    try {
        args = parse_json(decoded.payload);
    } catch (...) {
    }

    auto err_json = [](std::string msg) {
        JsonValue o = JsonValue::object();
        o.set("error", JsonValue(std::move(msg)));
        return o.dump(false);
    };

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
            std::string aud = args.get("audience") ? args.get("audience")->as_string() : "";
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
            } else {
                try {
                    chat.consume_and_check(gesture_tok);
                    JsonValue card = args.get("card") ? *args.get("card") : args;
                    posted_cards.push_back(std::move(card));
                    ++state_version_;
                    status = cap_status::OK;
                    body = R"({"ok":true})";
                } catch (const PolicyError& e) {
                    if (e.kind == PolicyError::Kind::GestureRequired) status = cap_status::GESTURE_REQUIRED;
                    else if (e.kind == PolicyError::Kind::RateLimited) status = cap_status::RATE_LIMITED;
                    else status = cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                }
            }
            break;
        }
        case cap_id::MEDIA: {
            if (mid == 1) {
                try {
                    media.check_audio_meter_subscribe();
                    status = cap_status::OK;
                    body = R"({"subscribed":true})";
                } catch (const std::exception& e) {
                    status = cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                }
            } else if (mid == 2) {
                try {
                    media.check_media_picker(chat, gesture_tok);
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
                }
                try {
                    auto auth_res = payments.authorize_purchase(
                        gesture_tok, product_id, amount, pkind, req_prov, idem, true);
                    JsonValue resp = JsonValue::object();
                    resp.set("transactionId", JsonValue(auth_res.tx_id));
                    resp.set("provider", JsonValue(payment_provider_str(auth_res.provider)));
                    resp.set("productId", JsonValue(product_id));
                    resp.set("amountMinor", JsonValue(amount));
                    resp.set("currency", JsonValue(currency));
                    resp.set("verified", JsonValue(true));
                    status = cap_status::OK;
                    body = resp.dump(false);
                } catch (const PolicyError& e) {
                    status = (e.kind == PolicyError::Kind::GestureRequired)
                        ? cap_status::GESTURE_REQUIRED : cap_status::PERMISSION_DENIED;
                    body = err_json(e.what());
                }
            } else {
                status = cap_status::INVALID_ARGS;
                body = err_json("Unknown PAYMENTS method");
            }
            break;
        }
        case cap_id::COMPUTE: {
            std::string fn_name = args.get("fnName") ? args.get("fnName")->as_string() : "";
            std::string in_b64 = args.get("inputBase64") ? args.get("inputBase64")->as_string() : "";
            std::vector<uint8_t> in_bytes;
            try {
                in_bytes = base64_decode(in_b64);
            } catch (...) {
                return {encode_control_message(ControlMessage::cap_result(
                    req_id, cap_status::INVALID_ARGS, err_json("Invalid base64 input")))};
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
    MzaReader reader = open_mza(mza_bytes_.data(), mza_bytes_.size(), OpenMzaOptions{});
    return reader.read_file(asset_path);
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

int32_t CappHost::tick_timers(uint64_t elapsed_ms) {
    int32_t fired = sandbox->tick_timers(elapsed_ms);
    if (fired > 0) {
        pump_outbound();
    }
    return fired;
}

int64_t CappHost::next_timer_delay_ms() const {
    return sandbox->next_timer_delay_ms();
}

}  // namespace mezon::capp
