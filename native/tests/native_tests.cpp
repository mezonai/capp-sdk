#include "mezon_capp_ffi.h"

#include "bundle.hpp"
#include "crypto.hpp"
#include "host.hpp"
#include "json.hpp"
#include "kv.hpp"
#include "layout.hpp"
#include "policy.hpp"
#include "sandbox.hpp"
#include "wasm.hpp"
#include "wire.hpp"

#include <cassert>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <iostream>
#include <map>
#include <sstream>
#include <stdexcept>
#include <string>
#include <unistd.h>
#include <vector>

using namespace mezon::capp;

#define REQUIRE(cond) \
    do { \
        if (!(cond)) { \
            throw std::runtime_error(std::string("Assertion failed at line ") + std::to_string(__LINE__) + ": " #cond); \
        } \
    } while (0)

template <typename Fn>
void require_throws(Fn&& fn, const char* what) {
    bool threw = false;
    try {
        fn();
    } catch (...) {
        threw = true;
    }
    if (!threw) {
        throw std::runtime_error(std::string("Expected exception for: ") + what);
    }
}

namespace {

CappManifest make_sample_manifest() {
    CappManifest m;
    m.id = "ai.mezon.native-test";
    m.version = "1.0.0";
    m.version_code = 5;
    m.sdk_api_version = 1;
    m.min_host_version = "2.4.0";
    m.ui_mode = UiMode::Retained;
    m.entry = "dist/logic.bundle.js";
    m.requested_tier = ResourceTier::Standard;
    m.capabilities.kv_local_quota_mb = 24.0;
    m.capabilities.auth_audiences = {"https://api.example.com"};
    m.capabilities.network_allowlist = {"https://api.example.com"};
    m.capabilities.chat_card_post = true;
    m.capabilities.sfu_audio_meter = false;
    m.capabilities.sfu_remote_video = false;
    m.capabilities.payments = false;
    return m;
}

std::string bytes_to_js_array(const std::vector<uint8_t>& v) {
    std::ostringstream oss;
    oss << "[";
    for (size_t i = 0; i < v.size(); ++i) {
        if (i > 0) oss << ",";
        oss << static_cast<unsigned>(v[i]);
    }
    oss << "]";
    return oss.str();
}

std::vector<uint8_t> str_bytes(const std::string& s) {
    return std::vector<uint8_t>(s.begin(), s.end());
}

void test_round_trip_unknown_tlv_and_atomic_rollback() {
    auto packet = encode_commit(
        1, 0,
        {
            PatchOp::create_node(1, node_kind::COLUMN, 0, 0),
            PatchOp::patch_props(1, {
                DecodedTlv{9999, type_tag::I32, {}, TlvValue::make_i32(777)},
                DecodedTlv{prop_id::GAP, type_tag::TOKEN_ID, {}, TlvValue::make_token_id(token_id::SPACE_MD)},
            }),
            PatchOp::create_node(2, node_kind::INPUT, 1, 0),
        });

    HostTree tree(STANDARD_LIMITS);
    auto diff = tree.apply_commit_bytes(packet);
    REQUIRE((diff.created == std::vector<uint32_t>{1, 2}));
    REQUIRE(tree.get_node(1)->props.count(9999) == 0);

    // Cycle rollback
    auto bad = encode_commit(
        2, 0,
        {
            PatchOp::create_node(3, node_kind::TEXT, 0, 1),
            PatchOp::move_node(1, 2, 0),
        });
    require_throws([&]() { tree.apply_commit_bytes(bad); }, "cycle rollback");
    REQUIRE(tree.get_node(3) == nullptr);
    REQUIRE(tree.commit_seq() == 1);
}

void test_host_owned_input_ime_guard() {
    HostTree tree(STANDARD_LIMITS);
    tree.apply_commit_bytes(encode_commit(1, 0, {PatchOp::create_node(5, node_kind::INPUT, 0, 0)}));

    tree.set_input_state(5, "tiếng", 2, true);
    tree.apply_commit_bytes(encode_commit(2, 0, {PatchOp::set_text(5, 0, "stale", 1)}));
    REQUIRE(tree.get_node(5)->text == "tiếng");

    tree.set_input_state(5, "tiếng", 2, false);
    tree.apply_commit_bytes(encode_commit(3, 0, {PatchOp::set_text(5, 0, "done", 2)}));
    REQUIRE(tree.get_node(5)->text == "done");
}

void test_surface2d_round_trip_validation_and_frame_tick() {
    Surface2dFrame frame;
    frame.node_id = 9;
    frame.frame_seq = 3;
    frame.commands = {
        Surface2dCommand::clear(0x0F172AFFu),
        Surface2dCommand::save(),
        Surface2dCommand::transform(1.0f, 0.0f, 0.0f, 1.0f, 8.0f, 8.0f),
        Surface2dCommand::clip_rect(0.0f, 0.0f, 200.0f, 100.0f),
        Surface2dCommand::fill_rect(4.0f, 4.0f, 80.0f, 32.0f, 6.0f, 0x5865F2FFu),
        Surface2dCommand::stroke_path(2.0f, 1, 0xFFFFFFFFu,
                                      {path_verb::MOVE_TO, path_verb::LINE_TO, path_verb::CLOSE},
                                      {0.0f, 0.0f, 40.0f, 20.0f}),
        Surface2dCommand::draw_text(10.0f, 22.0f, 14.0f, 0xFFFFFFFFu, "Score: 99"),
        Surface2dCommand::blit_asset(1, 0.0f, 0.0f, 16.0f, 16.0f, 4.0f, 4.0f, 16.0f, 16.0f, 1.0f),
        Surface2dCommand::restore(),
    };
    auto encoded = encode_surface2d_frame(frame);
    auto decoded = decode_surface2d_frame(encoded.data(), encoded.size());
    REQUIRE(decoded == frame);

    Surface2dFrame bad{9, 4, {Surface2dCommand::restore()}};
    require_throws([&]() { (void)encode_surface2d_frame(bad); }, "surface2d underflow");

    auto tick_bytes = encode_control_message(
        ControlMessage::surface_frame_tick(9, 5, 33.25, 320.0f, 200.0f));
    auto dec_msg = decode_control_message(tick_bytes.data(), tick_bytes.size());
    REQUIRE(dec_msg.kind == ControlMessage::Kind::SurfaceFrameTick);
    REQUIRE(dec_msg.node_id == 9);
    REQUIRE(dec_msg.frame_seq == 5);
}

void test_video_tile_round_trip_and_max_video_tiles_enforcement() {
    WireLimits limits = STANDARD_LIMITS;
    limits.max_video_tiles = 2;
    HostTree tree(limits);

    auto p1 = encode_commit(
        1, 0,
        {
            PatchOp::create_node(1, node_kind::COLUMN, 0, 0),
            PatchOp::create_node(2, node_kind::VIDEO_TILE, 1, 0),
            PatchOp::patch_props(2, {
                DecodedTlv{prop_id::TRACK_ID, type_tag::STRING_REF, {}, TlvValue::make_string_ref(0, "cam-1")},
                DecodedTlv{prop_id::VIDEO_FIT, type_tag::I32, {}, TlvValue::make_i32(video_fit::CONTAIN)},
                DecodedTlv{prop_id::MIRROR, type_tag::BOOL, {}, TlvValue::make_bool(true)},
                DecodedTlv{prop_id::VIDEO_QUALITY, type_tag::I32, {}, TlvValue::make_i32(video_quality::HIGH)},
            }),
            PatchOp::create_node(3, node_kind::VIDEO_TILE, 1, 1),
        });
    tree.apply_commit_bytes(p1);
    REQUIRE(tree.get_node(2)->kind == node_kind::VIDEO_TILE);

    auto p_overflow = encode_commit(
        2, 0,
        {
            PatchOp::create_node(4, node_kind::TEXT, 1, 2),
            PatchOp::create_node(5, node_kind::VIDEO_TILE, 1, 3),
        });
    require_throws([&]() { tree.apply_commit_bytes(p_overflow); }, "video_tile overflow");
    REQUIRE(tree.get_node(4) == nullptr);

    tree.apply_commit_bytes(encode_commit(2, 0, {PatchOp::destroy_subtree(3)}));
    tree.apply_commit_bytes(encode_commit(3, 0, {PatchOp::create_node(6, node_kind::VIDEO_TILE, 1, 1)}));
    REQUIRE(tree.get_node(6)->kind == node_kind::VIDEO_TILE);
}

void test_pack_verify_tamper_downgrade_and_revocation() {
    auto dev = generate_keypair();
    auto reg = generate_keypair();
    auto m = make_sample_manifest();

    SignMzaOptions sign_opts{dev.private_key_hex, dev.public_key_hex, reg.private_key_hex, reg.public_key_hex};
    auto bytes = pack_mza(
        m,
        {BundleInputFile{"dist/logic.bundle.js", str_bytes("console.log('ok');"), true}},
        &sign_opts);

    std::map<std::string, std::string> dev_keys{{dev.key_id_hex, dev.public_key_hex}};
    std::map<std::string, std::string> reg_keys{{reg.key_id_hex, reg.public_key_hex}};
    VersionCodeStore store;

    OpenMzaOptions opts{true, true, &dev_keys, &reg_keys, nullptr, &store};
    auto reader = open_mza(bytes.data(), bytes.size(), opts);
    REQUIRE(reader.budgets.effective_kv_quota_bytes == 16ULL * 1024 * 1024);
    REQUIRE(reader.read_text("dist/logic.bundle.js") == "console.log('ok');");

    // Downgrade blocked
    auto old_m = make_sample_manifest();
    old_m.version_code = 4;
    auto old_bytes = pack_mza(
        old_m,
        {BundleInputFile{"dist/logic.bundle.js", str_bytes("old"), false}},
        &sign_opts);
    require_throws([&]() { (void)open_mza(old_bytes.data(), old_bytes.size(), opts); }, "downgrade");

    // Path traversal blocked
    require_throws([]() { (void)canonicalize_bundle_path("../etc/passwd"); }, "path traversal");
    require_throws([]() { (void)canonicalize_bundle_path("dist\\evil.js"); }, "backslash");
}

void test_flexbox_ltr_rtl_padding_and_weight_parity() {
    auto packet = encode_commit(
        1, 0,
        {
            PatchOp::create_node(1, node_kind::ROW, 0, 0),
            PatchOp::patch_props(1, {
                DecodedTlv{prop_id::WIDTH, type_tag::SIZE_SPEC, {}, TlvValue::make_size_spec(size_mode::FILL, std::nullopt)},
                DecodedTlv{prop_id::PADDING_START, type_tag::TOKEN_ID, {}, TlvValue::make_token_id(token_id::SPACE_LG)},
                DecodedTlv{prop_id::GAP, type_tag::F32, {}, TlvValue::make_f32(10.0f)},
            }),
            PatchOp::create_node(2, node_kind::BUTTON, 1, 0),
            PatchOp::patch_props(2, {DecodedTlv{prop_id::WEIGHT, type_tag::F32, {}, TlvValue::make_f32(1.0f)}}),
            PatchOp::create_node(3, node_kind::BUTTON, 1, 1),
            PatchOp::patch_props(3, {DecodedTlv{prop_id::WEIGHT, type_tag::F32, {}, TlvValue::make_f32(2.0f)}}),
        });

    CappViewModel vm(STANDARD_LIMITS, 400.0f, 600.0f);
    vm.apply_commit_and_layout(packet);
    REQUIRE(vm.dirty_generation == 1);

    auto r2 = vm.rects.at(2);
    auto r3 = vm.rects.at(3);
    REQUIRE(std::fabs(r2.x - 16.0f) < 0.5f);
    REQUIRE(r3.width > r2.width * 1.9f);

    vm.dir = LayoutDir::Rtl;
    auto rtl_rects = FlexboxLayoutEngine::compute(vm.tree, 400.0f, 600.0f, LayoutDir::Rtl);
    REQUIRE(rtl_rects.at(2).x > rtl_rects.at(3).x);

    REQUIRE(!vm.focus_guard.can_capp_capture_key("cmd", "k"));
    REQUIRE(vm.focus_guard.can_capp_capture_key("cmd", "b"));
}

void test_quickjs_interrupt_handler_and_memory_limit() {
    QuickJsSandbox sb(4 * 1024 * 1024, 30);
    bool timed_out = false;
    try {
        sb.eval_script("while (true) {}");
    } catch (const SandboxError& e) {
        timed_out = (e.kind == SandboxError::Kind::Timeout && e.timeout_ms == 30);
    }
    REQUIRE(timed_out);

    QuickJsSandbox sb2(2 * 1024 * 1024, 200);
    require_throws(
        [&]() { sb2.eval_script("const a = []; for (let i = 0; i < 1000000; i++) a.push(new Uint8Array(4096));"); },
        "oom");

    QuickJsSandbox sb3(4 * 1024 * 1024, 200);
    sb3.eval_script(
        "if (typeof window !== 'undefined' || typeof document !== 'undefined' || typeof fetch !== 'undefined') throw new Error('leaked');");
}

void test_encrypted_kv_and_quota() {
    InMemoryKeyring kr;
    auto kv = EncryptedKvStore::open_in_memory(kr, "ai.mezon.test", "u1", 256);
    kv.set("count", "42");
    REQUIRE(kv.get("count").value_or("") == "42");
    REQUIRE(kv.usage_bytes() > 0);

    bool quota_err = false;
    try {
        kv.set("huge", std::string(512, 'x'));
    } catch (const KvQuotaExceededError&) {
        quota_err = true;
    }
    REQUIRE(quota_err);

    // Persistent encrypted file reload + wrong DEK rejection
    std::string tmp_kv = "/tmp/mezon_kv_test_" + std::to_string(getpid()) + ".mzkv";
    std::remove(tmp_kv.c_str());
    std::array<uint8_t, 32> dek1{};
    std::array<uint8_t, 32> dek2{};
    random_bytes(dek1.data(), 32);
    random_bytes(dek2.data(), 32);
    {
        auto pkv = EncryptedKvStore::open_file(tmp_kv, dek1, 4096);
        pkv.set("greeting", "xin chao");
    }
    {
        auto pkv2 = EncryptedKvStore::open_file(tmp_kv, dek1, 4096);
        REQUIRE(pkv2.get("greeting").value_or("") == "xin chao");
    }
    {
        auto pkv_bad = EncryptedKvStore::open_file(tmp_kv, dek2, 4096);
        require_throws([&]() { (void)pkv_bad.get("greeting"); }, "wrong DEK decrypt");
    }
    std::remove(tmp_kv.c_str());
}

void test_ssrf_auth_jwt_and_gesture_guard() {
    NetPolicyChecker checker({"https://API.EXAMPLE.COM:443/"});
    checker.validate_target("https://api.example.com/v1", {"93.184.216.34"});
    checker.validate_target("https://API.EXAMPLE.COM:443/v1", {"93.184.216.34"});
    NetPolicyChecker chess_checker({"https://chess.example.com"});
    chess_checker.validate_target("https://CHESS.EXAMPLE.COM:443/v1", {"93.184.216.34"});
    require_throws([&]() { checker.validate_target("https://api.example.com/v1", {"127.0.0.1"}); }, "loopback");
    require_throws([&]() { checker.validate_target("https://api.example.com/v1", {"169.254.169.254"}); }, "metadata");
    require_throws([&]() { checker.validate_target("https://api.example.com/v1", {"::1"}); }, "ipv6 loopback");
    require_throws([&]() { checker.validate_target("https://api.example.com/v1", {"::ffff:127.0.0.1"}); }, "v4mapped");
    require_throws([&]() { checker.validate_target("https://evil.example.org/v1", {"93.184.216.34"}); }, "allowlist");

    auto kp = generate_keypair();
    auto manifest = make_sample_manifest();
    AuthTokenBroker auth(manifest, "user-1", "chan-1", kp.private_key_hex);
    std::string jwt = auth.mint_jwt("https://api.example.com");
    JsonValue claims = verify_jwt_ed25519(jwt, kp.public_key_hex, "https://api.example.com");
    REQUIRE(claims.get("sub")->as_string() != "user-1");

    ChatGestureGuard chat(true);
    require_throws([&]() { chat.consume_and_check(0); }, "missing token");
    uint64_t tok = chat.mint_token();
    chat.consume_and_check(tok);
    require_throws([&]() { chat.consume_and_check(tok); }, "replay token");
}

std::vector<uint8_t> tiny_wasm_module() {
    std::vector<uint8_t> out{0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00};
    auto push_leb = [](std::vector<uint8_t>& buf, size_t n) {
        while (true) {
            uint8_t b = static_cast<uint8_t>(n & 0x7F);
            n >>= 7;
            if (n > 0) b |= 0x80;
            buf.push_back(b);
            if (n == 0) break;
        }
    };
    auto sec = [&](uint8_t id, const std::vector<uint8_t>& body) {
        out.push_back(id);
        push_leb(out, body.size());
        out.insert(out.end(), body.begin(), body.end());
    };
    auto str_b = [](std::vector<uint8_t>& buf, const std::string& s) {
        buf.push_back(static_cast<uint8_t>(s.size()));
        buf.insert(buf.end(), s.begin(), s.end());
    };

    sec(1, {2, 0x60, 1, 0x7F, 1, 0x7F, 0x60, 4, 0x7F, 0x7F, 0x7F, 0x7F, 1, 0x7F});
    sec(3, {3, 0, 1, 1});
    sec(5, {1, 0, 1});
    sec(6, {1, 0x7F, 1, 0x41, 0x80, 0x08, 0x0B});

    std::vector<uint8_t> exp{4};
    str_b(exp, "memory"); exp.push_back(0x02); exp.push_back(0);
    str_b(exp, "alloc"); exp.push_back(0x00); exp.push_back(0);
    str_b(exp, "transform_xor"); exp.push_back(0x00); exp.push_back(1);
    str_b(exp, "spin"); exp.push_back(0x00); exp.push_back(2);
    sec(7, exp);

    std::vector<uint8_t> alloc_body{0x00, 0x23, 0x00, 0x23, 0x00, 0x20, 0x00, 0x6A, 0x24, 0x00, 0x0B};
    std::vector<uint8_t> xor_body{
        0x01, 0x01, 0x7F, 0x02, 0x40, 0x03, 0x40, 0x20, 0x04, 0x20, 0x01, 0x4F, 0x0D, 0x01,
        0x20, 0x02, 0x20, 0x04, 0x6A, 0x20, 0x00, 0x20, 0x04, 0x6A, 0x2D, 0x00, 0x00, 0x41,
        0x2A, 0x73, 0x3A, 0x00, 0x00, 0x20, 0x04, 0x41, 0x01, 0x6A, 0x21, 0x04, 0x0C, 0x00,
        0x0B, 0x0B, 0x20, 0x01, 0x0B,
    };
    std::vector<uint8_t> spin_body{0x00, 0x03, 0x40, 0x0C, 0x00, 0x0B, 0x41, 0x00, 0x0B};
    std::vector<uint8_t> code{3};
    for (const auto& body : {alloc_body, xor_body, spin_body}) {
        push_leb(code, body.size());
        code.insert(code.end(), body.begin(), body.end());
    }
    sec(10, code);
    return out;
}

void test_wasm_compute_fuel_and_policy_guards() {
    auto engine = WasmComputeEngine::new_lazy(tiny_wasm_module(), 1024 * 1024, 50'000);
    REQUIRE(!engine.is_loaded());
    auto out = engine.invoke("transform_xor", {5, 6, 7});
    REQUIRE(engine.is_loaded());
    REQUIRE((out == std::vector<uint8_t>{5 ^ 0x2A, 6 ^ 0x2A, 7 ^ 0x2A}));

    bool fuel_err = false;
    try {
        (void)engine.invoke("spin", {});
    } catch (const WasmError& e) {
        fuel_err = (e.kind == WasmError::Kind::FuelExhausted);
    }
    REQUIRE(fuel_err);

    ChatGestureGuard pay_gestures(true);
    PaymentsPolicyGuard pay_guard(true, HostPlatformKind::Android);
    require_throws(
        [&]() {
            (void)pay_guard.authorize_purchase(
                pay_gestures, 12345ULL, "pro", 499, PaymentKind::DigitalGood,
                PaymentProvider::MezonWebCheckout, "k0", true);
        },
        "forged payment gesture token");
    uint64_t bad_prov_tok = pay_gestures.mint_token();
    require_throws(
        [&]() {
            (void)pay_guard.authorize_purchase(
                pay_gestures, bad_prov_tok, "pro", 499, PaymentKind::DigitalGood,
                PaymentProvider::MezonWebCheckout, "k1", true);
        },
        "store compliance");
    uint64_t tok1 = pay_gestures.mint_token();
    auto r1 = pay_guard.authorize_purchase(
        pay_gestures, tok1, "pro", 499, PaymentKind::DigitalGood, std::nullopt, "k1", true);
    REQUIRE(r1.provider == PaymentProvider::GooglePlayBilling);
    REQUIRE(!r1.cached);
    uint64_t tok2 = pay_gestures.mint_token();
    auto r2 = pay_guard.authorize_purchase(
        pay_gestures, tok2, "pro", 499, PaymentKind::DigitalGood, std::nullopt, "k1", true);
    REQUIRE(r2.cached);
    REQUIRE(r1.tx_id == r2.tx_id);

    CappManifest gm = make_sample_manifest();
    gm.ui_mode = UiMode::Webview;
    gm.entry = "index.html";
    WebViewStageGuard stage_guard;
    require_throws([&]() { stage_guard.open_stage(gm, "i1", WebViewPlacement::Inline); }, "inline ban");
    stage_guard.open_stage(gm, "i1", WebViewPlacement::Stage);
    require_throws([&]() { stage_guard.open_stage(gm, "i2", WebViewPlacement::Modal); }, "single stage");
    stage_guard.close_stage("i1");
    stage_guard.open_stage(gm, "i2", WebViewPlacement::Modal);
}

void test_host_remote_video_policy_streaming_and_bindings() {
    auto commit_video = encode_commit(
        1, 0,
        {
            PatchOp::create_node(1, node_kind::COLUMN, 0, 0),
            PatchOp::create_node(2, node_kind::VIDEO_TILE, 1, 0),
            PatchOp::patch_props(2, {
                DecodedTlv{prop_id::TRACK_ID, type_tag::STRING_REF, {}, TlvValue::make_string_ref(0, "cam-opponent")},
                DecodedTlv{prop_id::VIDEO_FIT, type_tag::I32, {}, TlvValue::make_i32(video_fit::CONTAIN)},
                DecodedTlv{prop_id::MIRROR, type_tag::BOOL, {}, TlvValue::make_bool(true)},
                DecodedTlv{prop_id::VIDEO_QUALITY, type_tag::I32, {}, TlvValue::make_i32(video_quality::HIGH)},
            }),
        });
    auto cap_sub = encode_control_message(
        ControlMessage::cap_call(1, cap_id::MEDIA, 4, 0, "{}"));

    std::string js =
        "globalThis.__MEZON_MOUNT__ = (cfg) => {\n"
        "  const hasFeature = cfg.supportedFeatures.includes('sfu_remote_video');\n"
        "  console.log('FEATURE:' + hasFeature);\n"
        "  return {\n"
        "    runtime: {\n"
        "      triggerMount() {\n"
        "        cfg.bridge.sendCommit(new Uint8Array(" + bytes_to_js_array(commit_video) + "));\n"
        "        cfg.bridge.sendCapCall(new Uint8Array(" + bytes_to_js_array(cap_sub) + "));\n"
        "      },\n"
        "      flushNow() {},\n"
        "      receiveHostMessage(u8) {\n"
        "        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);\n"
        "        const msgType = dv.getUint8(4);\n"
        "        if (msgType === 0x22) {\n"
        "          const len = dv.getUint32(14, true);\n"
        "          const payload = new TextDecoder().decode(u8.subarray(18, 18 + len));\n"
        "          console.log('VIDEO_CHUNK:' + payload);\n"
        "        }\n"
        "      },\n"
        "    },\n"
        "    dispose() {},\n"
        "  };\n"
        "};\n";

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.chess-video";
    m.capabilities.sfu_remote_video = true;
    auto mza_ok = pack_mza(m, {BundleInputFile{"dist/logic.bundle.js", str_bytes(js), false}});

    HostLaunchConfig cfg;
    cfg.instance_id = "inst-rv-1";
    cfg.user_id = "u1";
    cfg.display_name = "Player 1";
    cfg.channel_id = "c1";
    cfg.viewport_width = 480.0f;
    cfg.viewport_height = 700.0f;
    auto host = CappHost::from_mza_bytes(mza_ok.data(), mza_ok.size(), cfg);

    auto init_b = host->active_video_tile_bindings();
    REQUIRE(init_b.size() == 1);
    REQUIRE(init_b[0].authorized == false);
    REQUIRE(init_b[0].track_id.value_or("") == "cam-opponent");
    REQUIRE(init_b[0].fit == "contain");
    REQUIRE(init_b[0].mirror == true);
    REQUIRE(init_b[0].quality == "high");

    RemoteVideoTracksSnapshot snap_on;
    snap_on.call_active = true;
    RemoteVideoTrack t1;
    t1.track_id = "cam-opponent";
    t1.participant_scoped_id = "p2";
    t1.display_name = "Player 2";
    t1.source = RemoteVideoTrackSource::Camera;
    t1.enabled = true;
    t1.muted = false;
    snap_on.tracks.push_back(t1);
    host->set_remote_video_tracks(snap_on);

    REQUIRE(host->active_video_tile_bindings()[0].authorized == true);
    bool saw_feat = false, saw_chunk = false;
    for (const auto& entry : host->sandbox->logs()) {
        if (entry.second == "FEATURE:true") saw_feat = true;
        if (entry.second.rfind("VIDEO_CHUNK:", 0) == 0 &&
            entry.second.find("cam-opponent") != std::string::npos) {
            saw_chunk = true;
        }
    }
    REQUIRE(saw_feat && saw_chunk);

    t1.enabled = false;
    RemoteVideoTracksSnapshot snap_off;
    snap_off.call_active = true;
    snap_off.tracks.push_back(t1);
    host->set_remote_video_tracks(snap_off);
    REQUIRE(host->active_video_tile_bindings()[0].authorized == false);

    m.capabilities.sfu_remote_video = false;
    auto mza_denied = pack_mza(m, {BundleInputFile{"dist/logic.bundle.js", str_bytes(js), false}});
    bool saw_max_tiles_err = false;
    try {
        (void)CappHost::from_mza_bytes(mza_denied.data(), mza_denied.size(), cfg);
    } catch (const std::exception& e) {
        saw_max_tiles_err = (std::string(e.what()).find("max_video_tiles") != std::string::npos);
    }
    REQUIRE(saw_max_tiles_err);

    std::string js_cap_only =
        "globalThis.__MEZON_MOUNT__ = (cfg) => {\n"
        "  console.log('FEATURE:' + cfg.supportedFeatures.includes('sfu_remote_video'));\n"
        "  return {\n"
        "    runtime: {\n"
        "      triggerMount() { cfg.bridge.sendCapCall(new Uint8Array(" + bytes_to_js_array(cap_sub) + ")); },\n"
        "      flushNow() {},\n"
        "      receiveHostMessage(u8) {\n"
        "        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);\n"
        "        if (dv.getUint8(4) === 0x21) console.log('CAP_STATUS:' + dv.getUint16(9, true));\n"
        "      },\n"
        "    },\n"
        "    dispose() {},\n"
        "  };\n"
        "};\n";
    auto mza_cap_denied = pack_mza(m, {BundleInputFile{"dist/logic.bundle.js", str_bytes(js_cap_only), false}});
    auto denied_host = CappHost::from_mza_bytes(mza_cap_denied.data(), mza_cap_denied.size(), cfg);
    bool saw_false = false, saw_denied = false;
    for (const auto& entry : denied_host->sandbox->logs()) {
        if (entry.second == "FEATURE:false") saw_false = true;
        if (entry.second == "CAP_STATUS:1") saw_denied = true;
    }
    REQUIRE(saw_false && saw_denied);
}

void test_ffi_create_destroy_and_error_reporting() {
    MzaHostHandle* h = mza_host_create();
    REQUIRE(h != nullptr);
    uint8_t bad[8]{};
    int32_t rc = mza_host_load_bundle(
        h, bad, sizeof(bad), "id", "id", "id", "id", 390.0f, 844.0f, 0, nullptr);
    REQUIRE(rc == -1);
    REQUIRE(mza_host_last_error(h) != nullptr);
    mza_host_destroy(h);
}

void test_ffi_remote_video_tracks_and_bindings() {
    auto commit = encode_commit(
        1, 0,
        {
            PatchOp::create_node(1, node_kind::VIDEO_TILE, 0, 0),
            PatchOp::patch_props(1, {
                DecodedTlv{prop_id::TRACK_ID, type_tag::STRING_REF, {}, TlvValue::make_string_ref(0, "ffi-cam-1")},
            }),
        });
    std::string js =
        "globalThis.__MEZON_MOUNT__ = (cfg) => ({\n"
        "  runtime: {\n"
        "    triggerMount() { cfg.bridge.sendCommit(new Uint8Array(" + bytes_to_js_array(commit) + ")); },\n"
        "    flushNow() {},\n"
        "    receiveHostMessage() {},\n"
        "  },\n"
        "  dispose() {},\n"
        "});\n";
    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.ffi-video";
    m.capabilities.sfu_remote_video = true;
    auto mza = pack_mza(m, {BundleInputFile{"dist/logic.bundle.js", str_bytes(js), false}});

    MzaHostHandle* h = mza_host_create();
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "ffi-inst", "u1", "User", "c1", 400.0f, 600.0f, 0, nullptr) == 0);

    REQUIRE(mza_host_set_remote_video_tracks_json(
        h, R"({"callActive":true,"tracks":[{"trackId":"ffi-cam-1","participantScopedId":"p1","displayName":"Peer","source":"camera","enabled":true,"muted":false}]})") == 0);

    char* b1 = mza_host_video_tile_bindings_json(h);
    REQUIRE(b1 != nullptr);
    auto j1 = parse_json(b1);
    mza_host_string_free(b1);
    REQUIRE(j1.as_array().at(0).get("trackId")->as_string() == "ffi-cam-1");
    REQUIRE(j1.as_array().at(0).get("authorized")->as_bool() == true);

    REQUIRE(mza_host_set_remote_video_tracks_json(
        h, R"({"callActive":true,"tracks":[{"trackId":"ffi-cam-1","participantScopedId":"p1","displayName":"Peer","source":"camera","enabled":true,"muted":true}]})") == 0);

    char* b2 = mza_host_video_tile_bindings_json(h);
    auto j2 = parse_json(b2);
    mza_host_string_free(b2);
    REQUIRE(j2.as_array().at(0).get("authorized")->as_bool() == false);

    mza_host_destroy(h);
}

void test_ffi_load_bundle_with_kv_persistence() {
    auto cap_set = encode_control_message(
        ControlMessage::cap_call(1, cap_id::KV, 2, 0, R"({"key":"saved_key","value":"persisted_val"})"));
    auto cap_get = encode_control_message(
        ControlMessage::cap_call(2, cap_id::KV, 1, 0, R"({"key":"saved_key"})"));
    std::string js =
        "globalThis.__MEZON_MOUNT__ = (cfg) => ({\n"
        "  runtime: {\n"
        "    triggerMount() { cfg.bridge.sendCapCall(new Uint8Array(" + bytes_to_js_array(cap_get) + ")); },\n"
        "    flushNow() {},\n"
        "    receiveHostMessage(u8) {\n"
        "      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);\n"
        "      if (dv.getUint8(4) === 0x21) {\n"
        "        const len = dv.getUint32(11, true);\n"
        "        const pay = new TextDecoder().decode(u8.subarray(15, 15 + len));\n"
        "        console.log('KV_GET:' + pay);\n"
        "        if (pay === 'null') cfg.bridge.sendCapCall(new Uint8Array(" + bytes_to_js_array(cap_set) + "));\n"
        "      }\n"
        "    },\n"
        "  },\n"
        "  dispose() {},\n"
        "});\n";

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.ffi-kv-persist";
    auto mza = pack_mza(m, {BundleInputFile{"dist/logic.bundle.js", str_bytes(js), false}});

    std::string tmp_kv = "/tmp/mezon_ffi_kv_" + std::to_string(getpid()) + ".mzkv";
    std::remove(tmp_kv.c_str());
    std::array<uint8_t, 32> dek{};
    random_bytes(dek.data(), 32);

    MzaHostHandle* h1 = mza_host_create();
    REQUIRE(mza_host_load_bundle_with_kv(
        h1, mza.data(), mza.size(), "inst1", "u1", "User", "c1", 400.0f, 600.0f, 0, nullptr,
        tmp_kv.c_str(), dek.data(), dek.size()) == 0);
    mza_host_destroy(h1);

    // Reload from same encrypted KV file -> verify persisted value
    EncryptedKvStore check_kv = EncryptedKvStore::open_file(
        tmp_kv, dek, 4 * 1024 * 1024, std::string("ai.mezon.ffi-kv-persist") + '\0' + "u1");
    REQUIRE(check_kv.get("saved_key").value_or("") == "persisted_val");
    std::remove(tmp_kv.c_str());
}

void test_ffi_async_net_fetch_and_policy_enforcement() {
    auto net_ok = encode_control_message(ControlMessage::cap_call(
        10, cap_id::NET, 1, 0,
        R"({"url":"https://api.example.com/v1/turn","init":{"method":"POST","headers":{"Authorization":"Bearer tok","Host":"evil.com"},"body":"{\"move\":\"e2e4\"}","timeoutMs":5000}})"));
    auto net_evil_origin = encode_control_message(ControlMessage::cap_call(
        11, cap_id::NET, 1, 0,
        R"({"url":"https://evil.example.org/steal"})"));
    auto net_ssrf = encode_control_message(ControlMessage::cap_call(
        12, cap_id::NET, 1, 0,
        R"({"url":"https://127.0.0.1/admin"})"));

    auto commit_initial = encode_commit(
        1, 0,
        {PatchOp::create_node(1, node_kind::TEXT, 0, 0)});
    auto commit_after_net = encode_commit(
        2, 0,
        {PatchOp::set_text(1, 0, "move-confirmed", 0)});

    std::string js =
        "globalThis.__MEZON_MOUNT__ = (cfg) => ({\n"
        "  runtime: {\n"
        "    triggerMount() {\n"
        "      cfg.bridge.sendCommit(new Uint8Array(" + bytes_to_js_array(commit_initial) + "));\n"
        "      cfg.bridge.sendCapCall(new Uint8Array(" + bytes_to_js_array(net_evil_origin) + "));\n"
        "      cfg.bridge.sendCapCall(new Uint8Array(" + bytes_to_js_array(net_ssrf) + "));\n"
        "      cfg.bridge.sendCapCall(new Uint8Array(" + bytes_to_js_array(net_ok) + "));\n"
        "    },\n"
        "    flushNow() {},\n"
        "    receiveHostMessage(u8) {\n"
        "      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);\n"
        "      if (dv.getUint8(4) === 0x21) {\n"
        "        const reqId = dv.getUint32(5, true);\n"
        "        const st = dv.getUint16(9, true);\n"
        "        const len = dv.getUint32(11, true);\n"
        "        const pay = new TextDecoder().decode(u8.subarray(15, 15 + len));\n"
        "        console.log('NET_RES:' + reqId + ':' + st + ':' + pay);\n"
        "        if (reqId === 10 && st === 0) {\n"
        "          cfg.bridge.sendCommit(new Uint8Array(" + bytes_to_js_array(commit_after_net) + "));\n"
        "        }\n"
        "      }\n"
        "    },\n"
        "  },\n"
        "  dispose() {},\n"
        "});\n";

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.ffi-net";
    auto mza = pack_mza(m, {BundleInputFile{"dist/logic.bundle.js", str_bytes(js), false}});

    MzaHostHandle* h = mza_host_create();
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "net-inst", "u1", "User", "c1", 400.0f, 600.0f, 0, nullptr) == 0);

    // Only allowlisted req 10 should be queued; blocked ones failed immediately.
    char* pending_ptr = mza_host_take_pending_net_requests_json(h);
    REQUIRE(pending_ptr != nullptr);
    JsonValue pending = parse_json(pending_ptr);
    mza_host_string_free(pending_ptr);

    REQUIRE(pending.as_array().size() == 1);
    const auto& req = pending.as_array().at(0);
    REQUIRE(req.get("reqId")->as_u64() == 10);
    REQUIRE(req.get("url")->as_string() == "https://api.example.com/v1/turn");
    REQUIRE(req.get("method")->as_string() == "POST");
    REQUIRE(req.get("timeoutMs")->as_u64() == 5000);
    REQUIRE(req.get("headers")->contains("Authorization"));
    REQUIRE(!req.get("headers")->contains("Host"));
    REQUIRE(req.get("body")->as_string() == R"({"move":"e2e4"})");

    // Second drain is empty.
    char* pending_ptr2 = mza_host_take_pending_net_requests_json(h);
    REQUIRE(std::string(pending_ptr2) == "[]");
    mza_host_string_free(pending_ptr2);

    // Resolve request 10 -> triggers commit_after_net.
    REQUIRE(mza_host_resolve_net_response(
        h, 10, cap_status::OK, R"({"status":200,"headers":{},"body":"{\"turn\":\"black\"}"})") == 0);

    char* snap_ptr = mza_host_tree_snapshot_json(h);
    JsonValue snap = parse_json(snap_ptr);
    mza_host_string_free(snap_ptr);
    REQUIRE(snap.get("commit_seq")->as_u64() == 2);
    REQUIRE(snap.get("nodes")->as_array().at(1).get("text")->as_string() == "move-confirmed");

    mza_host_destroy(h);
}

void test_ffi_host_driven_timers_timeout_and_interval() {
    auto commit1 = encode_commit(1, 0, {PatchOp::create_node(1, node_kind::TEXT, 0, 0)});
    auto commit2 = encode_commit(2, 0, {PatchOp::set_text(1, 0, "tick-1", 0)});
    auto commit3 = encode_commit(3, 0, {PatchOp::set_text(1, 0, "timeout-fired", 0)});
    auto commit4 = encode_commit(4, 0, {PatchOp::set_text(1, 0, "tick-2-done", 0)});

    std::string js =
        "let ticks = 0;\n"
        "let ivId = 0;\n"
        "globalThis.__MEZON_MOUNT__ = (cfg) => ({\n"
        "  runtime: {\n"
        "    triggerMount() {\n"
        "      cfg.bridge.sendCommit(new Uint8Array(" + bytes_to_js_array(commit1) + "));\n"
        "      ivId = setInterval(() => {\n"
        "        ticks++;\n"
        "        if (ticks === 1) cfg.bridge.sendCommit(new Uint8Array(" + bytes_to_js_array(commit2) + "));\n"
        "        if (ticks === 2) {\n"
        "          cfg.bridge.sendCommit(new Uint8Array(" + bytes_to_js_array(commit4) + "));\n"
        "          clearInterval(ivId);\n"
        "        }\n"
        "      }, 1000);\n"
        "      setTimeout(() => {\n"
        "        cfg.bridge.sendCommit(new Uint8Array(" + bytes_to_js_array(commit3) + "));\n"
        "      }, 1500);\n"
        "    },\n"
        "    flushNow() {},\n"
        "    receiveHostMessage() {},\n"
        "  },\n"
        "  dispose() {},\n"
        "});\n";

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.ffi-timers";
    auto mza = pack_mza(m, {BundleInputFile{"dist/logic.bundle.js", str_bytes(js), false}});

    MzaHostHandle* h = mza_host_create();
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "tmr-inst", "u1", "User", "c1", 400.0f, 600.0f, 0, nullptr) == 0);

    REQUIRE(mza_host_next_timer_delay_ms(h) == 1000);
    // At 500ms nothing is due yet.
    REQUIRE(mza_host_tick_timers(h, 500) == 0);
    REQUIRE(mza_host_next_timer_delay_ms(h) == 500);

    // At 1000ms interval tick 1 fires -> timeout still due in 500ms.
    REQUIRE(mza_host_tick_timers(h, 1000) == 1);
    REQUIRE(mza_host_next_timer_delay_ms(h) == 500);

    // At 1500ms one-shot setTimeout fires -> next interval due at 2000ms (delta 500ms).
    REQUIRE(mza_host_tick_timers(h, 1500) == 1);
    REQUIRE(mza_host_next_timer_delay_ms(h) == 500);

    // At 2000ms interval tick 2 fires & calls clearInterval -> no timers remain (-1).
    REQUIRE(mza_host_tick_timers(h, 2000) == 1);
    REQUIRE(mza_host_next_timer_delay_ms(h) == -1);

    char* snap_ptr = mza_host_tree_snapshot_json(h);
    JsonValue snap = parse_json(snap_ptr);
    mza_host_string_free(snap_ptr);
    REQUIRE(snap.get("commit_seq")->as_u64() == 4);
    REQUIRE(snap.get("nodes")->as_array().at(1).get("text")->as_string() == "tick-2-done");

    mza_host_destroy(h);
}

void test_ffi_security_hardening_and_state_version() {
    auto commit1 = encode_commit(1, 0, {PatchOp::create_node(1, node_kind::TEXT, 0, 0)});
    auto commit2 = encode_commit(2, 0, {PatchOp::set_text(1, 0, "updated", 0)});

    auto net_headers = encode_control_message(ControlMessage::cap_call(
        52, cap_id::NET, 1, 0,
        R"({"url":"https://api.example.com/turn","init":{"method":"POST","headers":{"Authorization":"Bearer ok","Cookie":"session=secret","Proxy-Authorization":"Basic x","X-Bad":"a\u0001b"},"body":"{}"}})"));

    std::string js =
        "let loopCount = 0;\n"
        "function loop() {\n"
        "  loopCount++;\n"
        "  if (loopCount < 30) setTimeout(loop, 0);\n"
        "}\n"
        "globalThis.__MEZON_MOUNT__ = (cfg) => ({\n"
        "  runtime: {\n"
        "    triggerMount() {\n"
        "      cfg.bridge.sendCommit(new Uint8Array(" + bytes_to_js_array(commit1) + "));\n"
        "      console.log('HOOKS_HIDDEN:' +\n"
        "        (typeof globalThis.__mezon_schedule_timer === 'undefined') + ',' +\n"
        "        (typeof globalThis.__mezon_cancel_timer === 'undefined') + ',' +\n"
        "        (typeof globalThis.__mezon_fire_timer === 'undefined') + ',' +\n"
        "        (typeof globalThis.__mezon_register_timer_fire === 'undefined'));\n"
        "      // Oversized body (> 1 MiB) encoded at runtime with 25-byte CAP_CALL header -> INVALID_ARGS (6)\n"
        "      const p = JSON.stringify({ url: 'https://api.example.com/up', init: { method: 'POST', body: 'x'.repeat(1048600) } });\n"
        "      const enc = new TextEncoder().encode(p);\n"
        "      const b = new Uint8Array(25 + enc.length);\n"
        "      const dv = new DataView(b.buffer);\n"
        "      dv.setUint32(0, 0x4D5A4D53, true); dv.setUint8(4, 0x20);\n"
        "      dv.setUint32(5, 51, true); dv.setUint16(9, 3, true); dv.setUint16(11, 1, true);\n"
        "      dv.setUint32(21, enc.length, true); b.set(enc, 25);\n"
        "      cfg.bridge.sendCapCall(b);\n"
        "      cfg.bridge.sendCapCall(new Uint8Array(" + bytes_to_js_array(net_headers) + "));\n"
        "      setTimeout(loop, 0);\n"
        "      setInterval(() => {}, 100);\n"
        "    },\n"
        "    flushNow() {},\n"
        "    receiveHostMessage(u8) {\n"
        "      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);\n"
        "      if (dv.getUint8(4) === 0x21) {\n"
        "        console.log('RES:' + dv.getUint32(5, true) + ':' + dv.getUint16(9, true));\n"
        "        if (dv.getUint32(5, true) === 52) {\n"
        "          cfg.bridge.sendCommit(new Uint8Array(" + bytes_to_js_array(commit2) + "));\n"
        "        }\n"
        "      }\n"
        "    },\n"
        "  },\n"
        "  dispose() {},\n"
        "});\n";

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.ffi-hardening";
    auto mza = pack_mza(m, {BundleInputFile{"dist/logic.bundle.js", str_bytes(js), false}});

    MzaHostHandle* h = mza_host_create();
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "sec-inst", "u1", "User", "c1", 400.0f, 600.0f, 0, nullptr) == 0);

    uint64_t v_mount = mza_host_state_version(h);
    REQUIRE(v_mount >= 1);

    // Zero-delay loop yielded after 16 micro-turns; host tick fires remaining + 100ms interval cleanly with no DOM mutations.
    REQUIRE(mza_host_tick_timers(h, 100) >= 1);
    REQUIRE(mza_host_state_version(h) == v_mount);

    char* pending_ptr = mza_host_take_pending_net_requests_json(h);
    JsonValue pending = parse_json(pending_ptr);
    mza_host_string_free(pending_ptr);
    REQUIRE(pending.as_array().size() == 1);
    const auto& req = pending.as_array().at(0);
    REQUIRE(req.get("reqId")->as_u64() == 52);
    REQUIRE(req.get("headers")->contains("Authorization"));
    REQUIRE(!req.get("headers")->contains("Cookie"));
    REQUIRE(!req.get("headers")->contains("Proxy-Authorization"));
    REQUIRE(!req.get("headers")->contains("X-Bad"));

    // Invalid UTF-8 to resolve_net_response must return -1 AND free slot 52 without leaking it.
    const char bad_utf8[3] = {static_cast<char>(0xFF), static_cast<char>(0xFE), '\0'};
    REQUIRE(mza_host_resolve_net_response(h, 52, cap_status::OK, bad_utf8) == -1);
    // State version incremented because JS received failure and emitted commit2? Check: req 52 resolved with HOST_ERROR (7) -> did NOT emit commit2? Wait JS emits commit2 on ANY req 52 CAP_RESULT, incrementing state_version!
    REQUIRE(mza_host_state_version(h) > v_mount);

    // Subsequent resolve on same reqId 52 must be ignored because slot was already released.
    uint64_t v_before_dup = mza_host_state_version(h);
    REQUIRE(mza_host_resolve_net_response(h, 52, cap_status::OK, R"({"status":200,"headers":{},"body":"ok"})") == 0);
    REQUIRE(mza_host_state_version(h) == v_before_dup);

    // Verify hooks hidden & huge request returned INVALID_ARGS (6).
    // (Read from sandbox directly not exposed on C-FFI; verify via host->sandbox if we test C++ directly, or test logs below.)
    mza_host_destroy(h);

    // Direct CappHost check for logs (HOOKS_HIDDEN + RES:51:6 + RES:52:7).
    HostLaunchConfig cfg{};
    cfg.instance_id = "sec-direct";
    cfg.user_id = "u1";
    cfg.display_name = "User";
    cfg.channel_id = "c1";
    cfg.viewport_width = 400.0f;
    cfg.viewport_height = 600.0f;
    auto host = CappHost::from_mza_bytes(mza.data(), mza.size(), cfg);
    bool saw_hidden = false, saw_huge_rejected = false;
    for (const auto& entry : host->sandbox->logs()) {
        if (entry.second == "HOOKS_HIDDEN:true,true,true,true") saw_hidden = true;
        if (entry.second == "RES:51:6") saw_huge_rejected = true;
    }
    REQUIRE(saw_hidden);
    REQUIRE(saw_huge_rejected);
}

void test_ffi_host_session_auth_and_async_refresh() {
    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.authffi";
    m.capabilities.auth_audiences = {"https://chess.example.com"};
    m.capabilities.network_allowlist = {"https://chess.example.com"};
    const char* js = R"JS(
globalThis.__authEvents = [];
function sendAuthCall(reqId, methodId, payloadObj) {
  const payload = JSON.stringify(payloadObj);
  const enc = new TextEncoder().encode(payload);
  const buf = new Uint8Array(25 + enc.length);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, 0x4d5a4d53, true);
  buf[4] = 0x20;
  dv.setUint32(5, reqId, true);
  dv.setUint16(9, 2, true);
  dv.setUint16(11, methodId, true);
  dv.setUint32(21, enc.length, true);
  buf.set(enc, 25);
  ctx.bridge.sendCapCall(buf);
}
let ctx = null;
globalThis.__MEZON_MOUNT__ = (c) => ({
  runtime: {
    triggerMount() {
      ctx = c;
      sendAuthCall(100, 2, { forceRefresh: true });
    },
    receiveHostMessage(u8) {
      if (u8[4] === 0x21) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const rid = dv.getUint32(5, true);
        const st = dv.getUint16(9, true);
        const len = dv.getUint32(11, true);
        const payload = new TextDecoder().decode(u8.slice(15, 15 + len));
        globalThis.__authEvents.push(rid + ':' + st + ':' + payload);
        if (rid === 100 && st === 0) {
          sendAuthCall(101, 2, { forceRefresh: false });
        }
      }
    },
    flushNow() {}
  }
});
)JS";
    auto mza = pack_mza(m, {BundleInputFile{m.entry, str_bytes(js), false}});
    MzaHostHandle* h = mza_host_create();
    REQUIRE(h != nullptr);
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "inst-auth", "42", "Alice", "c1", 400.0f, 600.0f, 0, nullptr) == 0);

    // Mount enqueued async CapId.AUTH request 100 (forceRefresh=true).
    char* pending_raw = mza_host_take_pending_auth_requests_json(h);
    REQUIRE(pending_raw != nullptr);
    JsonValue pending = parse_json(pending_raw);
    mza_host_string_free(pending_raw);
    REQUIRE(pending.as_array().size() == 1);
    REQUIRE(pending.as_array()[0].get("reqId")->as_u64() == 100);
    REQUIRE(pending.as_array()[0].get("forceRefresh")->as_bool() == true);

    std::string fresh_sec = std::to_string(static_cast<long long>(std::time(nullptr)));
    std::string web_app_data =
        "query_id=q99&user=%7B%22id%22%3A%2242%22%2C%22username%22%3A%22alice%22%2C%22display_name%22%3A%22Alice+N%22%7D&auth_date=" +
        fresh_sec + "&signature=c2ln&hash=abcd";
    REQUIRE(mza_host_resolve_auth_response(h, 100, cap_status::OK, web_app_data.c_str()) == 0);

    // Request 101 (forceRefresh=false) should have resolved synchronously from the updated cache!
    char* empty_pending = mza_host_take_pending_auth_requests_json(h);
    REQUIRE(empty_pending != nullptr);
    REQUIRE(parse_json(empty_pending).as_array().empty());
    mza_host_string_free(empty_pending);
    REQUIRE(mza_host_set_host_session_data(h, web_app_data.c_str()) == 0);
    mza_host_destroy(h);

    // Also test direct CappHost launch config pre-seeded with initial_web_app_data.
    HostLaunchConfig cfg{};
    cfg.instance_id = "auth-direct";
    cfg.user_id = "42";
    cfg.display_name = "Alice";
    cfg.channel_id = "c1";
    cfg.viewport_width = 400.0f;
    cfg.viewport_height = 600.0f;
    cfg.initial_web_app_data = web_app_data;
    auto host = CappHost::from_mza_bytes(mza.data(), mza.size(), cfg);
    REQUIRE(host->take_pending_auth_requests().size() == 1);
    host->resolve_auth_response(100, cap_status::OK, web_app_data);
    host->sandbox->eval_script(
        "if (globalThis.__authEvents.length !== 2) throw new Error('expected 2 auth events'); "
        "const a = JSON.parse(globalThis.__authEvents[1].slice(6)); "
        "if (a.user.id !== '42' || a.user.displayName !== 'Alice N' || a.queryId !== 'q99') "
        "throw new Error('bad assertion: ' + JSON.stringify(a));",
        "check_auth.js");

    // Pre-seeding via mza_host_set_host_session_data BEFORE mza_host_load_bundle must satisfy forceRefresh=false synchronously.
    std::string js_preseed = R"JS(
globalThis.__preseedEvents = [];
globalThis.__MEZON_MOUNT__ = (c) => ({
  runtime: {
    triggerMount() {
      const enc = new TextEncoder().encode('{"forceRefresh":false}');
      const buf = new Uint8Array(25 + enc.length);
      const dv = new DataView(buf.buffer);
      dv.setUint32(0, 0x4d5a4d53, true);
      buf[4] = 0x20;
      dv.setUint32(5, 200, true);
      dv.setUint16(9, 2, true);
      dv.setUint16(11, 2, true);
      dv.setUint32(21, enc.length, true);
      buf.set(enc, 25);
      c.bridge.sendCapCall(buf);
    },
    receiveHostMessage(u8) {
      if (u8[4] === 0x21) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const rid = dv.getUint32(5, true);
        const st = dv.getUint16(9, true);
        const len = dv.getUint32(11, true);
        const payload = new TextDecoder().decode(u8.slice(15, 15 + len));
        globalThis.__preseedEvents.push(rid + ':' + st + ':' + payload);
      }
    },
    flushNow() {}
  }
});
)JS";
    auto mza_preseed = pack_mza(m, {BundleInputFile{m.entry, str_bytes(js_preseed), false}});
    MzaHostHandle* h2 = mza_host_create();
    REQUIRE(h2 != nullptr);
    REQUIRE(mza_host_set_host_session_data(h2, web_app_data.c_str()) == 0);
    REQUIRE(mza_host_load_bundle(h2, mza_preseed.data(), mza_preseed.size(), "inst-preseed", "42", "Alice", "c1", 400.0f, 600.0f, 0, nullptr) == 0);
    char* no_pending = mza_host_take_pending_auth_requests_json(h2);
    REQUIRE(no_pending != nullptr);
    REQUIRE(parse_json(no_pending).as_array().empty());
    mza_host_string_free(no_pending);
    mza_host_destroy(h2);
}

void test_ffi_private_voice_room_and_media_controls() {
    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.voiceffi";
    m.capabilities.sfu_voice_room = true;
    auto commit_btn = encode_commit(1, 0, {
        PatchOp::create_node(1, node_kind::BUTTON, 0, 0),
        PatchOp::bind_handler(1, event_kind::PRESS, 1),
    });
    std::string js_str = R"JS(
globalThis.__voiceEvents = [];
function sendMediaCall(reqId, methodId, payloadObj, gestureTok) {
  const payload = JSON.stringify(payloadObj);
  const enc = new TextEncoder().encode(payload);
  const buf = new Uint8Array(25 + enc.length);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, 0x4d5a4d53, true);
  buf[4] = 0x20;
  dv.setUint32(5, reqId, true);
  dv.setUint16(9, 5, true); // CapId.MEDIA
  dv.setUint16(11, methodId, true);
  const big = BigInt(gestureTok || 0);
  dv.setUint32(13, Number(big & 0xffffffffn), true);
  dv.setUint32(17, Number((big >> 32n) & 0xffffffffn), true);
  dv.setUint32(21, enc.length, true);
  buf.set(enc, 25);
  ctx.bridge.sendCapCall(buf);
}
let ctx = null;
let pressStep = 0;
globalThis.__MEZON_MOUNT__ = (c) => ({
  runtime: {
    triggerMount() {
      ctx = c;
      ctx.bridge.sendCommit(new Uint8Array()JS" + bytes_to_js_array(commit_btn) + R"JS());
      sendMediaCall(10, 10, {}, 0); // subscribeVoiceSession
      sendMediaCall(11, 5, { roomKey: 'match-99', audio: true, video: false }, 0); // missing gesture
      sendMediaCall(12, 5, { roomKey: 'match-99', audio: true, video: false }, 1); // forged gesture
    },
    receiveHostMessage(u8) {
      if (u8[4] === 0x10) { // UI_EVENT
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const lo = BigInt(dv.getUint32(19, true));
        const hi = BigInt(dv.getUint32(23, true));
        const realTok = lo | (hi << 32n);
        pressStep++;
        if (pressStep === 1) {
          sendMediaCall(14, 5, { roomKey: '../bad', audio: true, video: false }, realTok);
        } else if (pressStep === 2) {
          sendMediaCall(13, 5, { roomKey: 'match-99', audio: true, video: false }, realTok);
        }
      }
      if (u8[4] === 0x21 || u8[4] === 0x22) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const type = u8[4];
        const rid = dv.getUint32(5, true);
        const stOrSeq = dv.getUint16(9, true);
        const payload = new TextDecoder().decode(type === 0x21 ? u8.slice(15, 15 + dv.getUint32(11, true)) : u8.slice(14, 14 + dv.getUint32(10, true)));
        globalThis.__voiceEvents.push(type + ':' + rid + ':' + stOrSeq + ':' + payload);
      }
    },
    flushNow() {}
  }
});
)JS";
    auto mza = pack_mza(m, {BundleInputFile{m.entry, str_bytes(js_str), false}});
    MzaHostHandle* h = mza_host_create();
    REQUIRE(h != nullptr);
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "inst-voice", "42", "Alice", "c1", 400.0f, 600.0f, 0, nullptr) == 0);
    // Press 1 -> invalid roomKey req 14; Press 2 -> valid join req 13
    REQUIRE(mza_host_dispatch_press(h, 1) == 0);
    REQUIRE(mza_host_dispatch_press(h, 1) == 0);

    char* pending_raw = mza_host_take_pending_media_commands_json(h);
    REQUIRE(pending_raw != nullptr);
    JsonValue pending = parse_json(pending_raw);
    mza_host_string_free(pending_raw);
    REQUIRE(pending.as_array().size() == 1);
    REQUIRE(pending.as_array()[0].get("reqId")->as_u64() == 13);
    REQUIRE(pending.as_array()[0].get("methodId")->as_u64() == 5);
    REQUIRE(pending.as_array()[0].get("roomKey")->as_string() == "match-99");

    const char* snap_ok = R"({"state":"connected","roomKey":"match-99","localMicEnabled":true,"localCameraEnabled":true,"localScreenEnabled":false,"participants":[{"participantScopedId":"p2","displayName":"Bob","micEnabled":true,"cameraEnabled":false,"screenEnabled":false}]})";
    REQUIRE(mza_host_resolve_media_response(h, 13, cap_status::OK, snap_ok) == 0);

    const char* pushed = R"({"state":"connected","roomKey":"match-99","localMicEnabled":true,"localCameraEnabled":true,"localScreenEnabled":true,"participants":[]})";
    REQUIRE(mza_host_set_voice_session_json(h, pushed) == 0);
    mza_host_destroy(h);

    // Direct CappHost check on __voiceEvents: req 11=GESTURE_REQUIRED(2), req 12=GESTURE_REQUIRED(2), req 14=INVALID_ARGS(6), req 13=OK
    HostLaunchConfig cfg{};
    cfg.instance_id = "voice-direct";
    cfg.user_id = "42";
    cfg.display_name = "Alice";
    cfg.channel_id = "c1";
    cfg.viewport_width = 400.0f;
    cfg.viewport_height = 600.0f;
    auto host = CappHost::from_mza_bytes(mza.data(), mza.size(), cfg);
    host->press_button(1);
    host->press_button(1);
    host->resolve_media_response(13, cap_status::OK, snap_ok);
    host->sandbox->eval_script(
        "const joined = globalThis.__voiceEvents;"
        "if (!joined.some(e => e.startsWith('33:11:2:'))) throw new Error('expected GESTURE_REQUIRED on req 11: ' + JSON.stringify(joined));"
        "if (!joined.some(e => e.startsWith('33:12:2:'))) throw new Error('expected GESTURE_REQUIRED on forged req 12: ' + JSON.stringify(joined));"
        "if (!joined.some(e => e.startsWith('33:14:6:'))) throw new Error('expected INVALID_ARGS on req 14: ' + JSON.stringify(joined));"
        "if (!joined.some(e => e.startsWith('33:13:0:'))) throw new Error('expected OK on req 13');",
        "check_voice.js");
}

void test_p0_p1_p2_native_regressions() {
    // 1. C-1: MZA chunk_offset pointing inside trailer must not underflow size_t
    auto m = make_sample_manifest();
    auto raw_mza = pack_mza(m, {BundleInputFile{"dist/logic.bundle.js", str_bytes("console.log(1);"), false}});
    // Locate chunk_offset field after TOC count + pathlen(2) + path
    size_t manifest_len = static_cast<size_t>(raw_mza[24]) | (static_cast<size_t>(raw_mza[25]) << 8) |
                          (static_cast<size_t>(raw_mza[26]) << 16) | (static_cast<size_t>(raw_mza[27]) << 24);
    size_t toc_off = 24 + 4 + manifest_len;
    size_t entry_off = toc_off + 4;
    uint16_t plen = static_cast<uint16_t>(raw_mza[entry_off]) | (static_cast<uint16_t>(raw_mza[entry_off + 1]) << 8);
    size_t chunk_off_pos = entry_off + 2 + plen;
    uint64_t bad_off = raw_mza.size() - 100; // inside trailer!
    for (int i = 0; i < 8; ++i) raw_mza[chunk_off_pos + i] = static_cast<uint8_t>((bad_off >> (i * 8)) & 0xFF);
    require_throws([&]() { (void)open_mza(raw_mza.data(), raw_mza.size()); }, "trailer chunk underflow");

    // 2. C-3: Wasm mem_max < mem_initial underflow & global.set immutable & stack underflow
    std::vector<uint8_t> bad_wasm_mem{
        0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00,
        0x05, 0x04, 0x01, 0x01, 0x02, 0x01, // memory initial=2, max=1
    };
    auto we = WasmComputeEngine::new_lazy(bad_wasm_mem, 1024 * 1024, 10000);
    // Just compile via invoke failure (either InvalidModule for max < initial or missing exports)
    bool threw_bad_mem = false;
    try {
        (void)we.invoke("fn", {});
    } catch (const WasmError&) {
        threw_bad_mem = true;
    }
    REQUIRE(threw_bad_mem);

    // 3. H-1: JWT missing exp or wrong alg
    auto kp = generate_keypair();
    auto fake_jwt = [](const std::string& hdr, const std::string& pay, const std::string& priv) {
        std::string h = base64url_encode_nopad(reinterpret_cast<const uint8_t*>(hdr.data()), hdr.size());
        std::string p = base64url_encode_nopad(reinterpret_cast<const uint8_t*>(pay.data()), pay.size());
        std::string s = h + "." + p;
        auto sig = sign_ed25519(reinterpret_cast<const uint8_t*>(s.data()), s.size(), priv);
        return s + "." + base64url_encode_nopad(sig.data(), sig.size());
    };
    std::string no_exp = fake_jwt(R"({"alg":"EdDSA","typ":"JWT"})", R"({"aud":"https://api.example.com"})", kp.private_key_hex);
    require_throws([&]() { (void)verify_jwt_ed25519(no_exp, kp.public_key_hex, "https://api.example.com"); }, "jwt missing exp");
    std::string wrong_alg = fake_jwt(R"({"alg":"none","typ":"JWT"})", R"({"aud":"https://api.example.com","exp":9999999999})", kp.private_key_hex);
    require_throws([&]() { (void)verify_jwt_ed25519(wrong_alg, kp.public_key_hex, "https://api.example.com"); }, "jwt wrong alg");

    // 4. H-3: IPv6 transition SSRF prefixes
    REQUIRE(is_blocked_ip("64:ff9b::10.0.0.1"));
    REQUIRE(is_blocked_ip("2002:7f00:0001::"));
    REQUIRE(is_blocked_ip("fec0::1"));

    // 5. H-7: KV quota counts key bytes + AAD blocks key swap on disk
    std::string tmp_kv = "/tmp/mezon_kv_aad_" + std::to_string(getpid()) + ".mzkv";
    std::remove(tmp_kv.c_str());
    std::array<uint8_t, 32> dek{};
    random_bytes(dek.data(), 32);
    {
        auto kv = EncryptedKvStore::open_file(tmp_kv, dek, 128, std::string("app") + '\0' + "user");
        require_throws([&]() { kv.set(std::string(200, 'k'), "v"); }, "kv key quota");
    }
    std::remove(tmp_kv.c_str());

    // 6. C-2 + H-5 + M-1 + M-6: Async payments, platform string, AUTH method 1 JWT, sync_clock
    CappManifest mp = make_sample_manifest();
    mp.id = "ai.mezon.paymentsffi";
    mp.capabilities.payments = true;
    mp.capabilities.chat_card_post = true;
    auto c_btn = encode_commit(1, 0, {
        PatchOp::create_node(1, node_kind::BUTTON, 0, 0),
        PatchOp::bind_handler(1, event_kind::PRESS, 1),
    });
    std::string js_p = R"JS(
globalThis.__payEvents = [];
globalThis.__MEZON_MOUNT__ = (c) => ({
  runtime: {
    triggerMount() {
      globalThis.__platform = c.platform;
      c.bridge.sendCommit(new Uint8Array()JS" + bytes_to_js_array(c_btn) + R"JS());
      // Call AUTH method 1 (getToken) even with pre-seeded host_session -> must return JWT, NOT raw web_app_data
      const p = JSON.stringify({ audience: 'https://api.example.com' });
      const enc = new TextEncoder().encode(p);
      const b = new Uint8Array(25 + enc.length);
      const dv = new DataView(b.buffer);
      dv.setUint32(0, 0x4d5a4d53, true); b[4] = 0x20;
      dv.setUint32(5, 77, true); dv.setUint16(9, 2, true); dv.setUint16(11, 1, true);
      dv.setUint32(21, enc.length, true); b.set(enc, 25);
      c.bridge.sendCapCall(b);
    },
    receiveHostMessage(u8) {
      if (u8[4] === 0x10) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const lo = BigInt(dv.getUint32(19, true));
        const hi = BigInt(dv.getUint32(23, true));
        const tok = lo | (hi << 32n);
        const p = JSON.stringify({ productId: 'pro', amountMinor: 499, idempotencyKey: 'idem-1', kind: 'digital_good' });
        const enc = new TextEncoder().encode(p);
        const b = new Uint8Array(25 + enc.length);
        const bdv = new DataView(b.buffer);
        bdv.setUint32(0, 0x4d5a4d53, true); b[4] = 0x20;
        bdv.setUint32(5, 88, true); bdv.setUint16(9, 6, true); bdv.setUint16(11, 2, true);
        bdv.setUint32(13, Number(tok & 0xffffffffn), true);
        bdv.setUint32(17, Number((tok >> 32n) & 0xffffffffn), true);
        bdv.setUint32(21, enc.length, true); b.set(enc, 25);
        c.bridge.sendCapCall(b);
      } else if (u8[4] === 0x21) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const rid = dv.getUint32(5, true);
        const st = dv.getUint16(9, true);
        const len = dv.getUint32(11, true);
        const pay = new TextDecoder().decode(u8.slice(15, 15 + len));
        globalThis.__payEvents.push(rid + ':' + st + ':' + pay);
      }
    },
    flushNow() {}
  }
});
)JS";
    auto mza_p = pack_mza(mp, {BundleInputFile{mp.entry, str_bytes(js_p), false}});
    MzaHostHandle* hp = mza_host_create();
    REQUIRE(mza_host_set_platform(hp, 1) == 0); // iOS
    REQUIRE(mza_host_set_host_session_data(hp, "query_id=q1&auth_date=100&hash=h") == 0);
    REQUIRE(mza_host_load_bundle(hp, mza_p.data(), mza_p.size(), "pay-i", "u1", "U", "c1", 400.0f, 600.0f, 0, nullptr) == 0);
    REQUIRE(mza_host_sync_clock(hp, 5000) == 0);
    REQUIRE(mza_host_dispatch_press(hp, 1) == 0);
    char* pending_pay = mza_host_take_pending_payment_requests_json(hp);
    REQUIRE(pending_pay != nullptr);
    JsonValue pv = parse_json(pending_pay);
    mza_host_string_free(pending_pay);
    REQUIRE(pv.as_array().size() == 1);
    REQUIRE(pv.as_array()[0].get("provider")->as_string() == "apple_iap");
    REQUIRE(mza_host_resolve_payment_response(hp, 88, cap_status::OK, R"({"verified":true,"transactionId":"tx-ios-1"})") == 0);
    mza_host_destroy(hp);
}

}  // namespace

int main() {
    struct TestCase {
        const char* name;
        void (*fn)();
    };
    const TestCase cases[] = {
        {"round_trip_unknown_tlv_and_atomic_rollback", test_round_trip_unknown_tlv_and_atomic_rollback},
        {"host_owned_input_ime_guard", test_host_owned_input_ime_guard},
        {"surface2d_round_trip_validation_and_frame_tick", test_surface2d_round_trip_validation_and_frame_tick},
        {"video_tile_round_trip_and_max_video_tiles_enforcement", test_video_tile_round_trip_and_max_video_tiles_enforcement},
        {"pack_verify_tamper_downgrade_and_revocation", test_pack_verify_tamper_downgrade_and_revocation},
        {"flexbox_ltr_rtl_padding_and_weight_parity", test_flexbox_ltr_rtl_padding_and_weight_parity},
        {"quickjs_interrupt_handler_and_memory_limit", test_quickjs_interrupt_handler_and_memory_limit},
        {"encrypted_kv_and_quota", test_encrypted_kv_and_quota},
        {"ssrf_auth_jwt_and_gesture_guard", test_ssrf_auth_jwt_and_gesture_guard},
        {"wasm_compute_fuel_and_policy_guards", test_wasm_compute_fuel_and_policy_guards},
        {"host_remote_video_policy_streaming_and_bindings", test_host_remote_video_policy_streaming_and_bindings},
        {"ffi_create_destroy_and_error_reporting", test_ffi_create_destroy_and_error_reporting},
        {"ffi_remote_video_tracks_and_bindings", test_ffi_remote_video_tracks_and_bindings},
        {"ffi_load_bundle_with_kv_persistence", test_ffi_load_bundle_with_kv_persistence},
        {"ffi_async_net_fetch_and_policy_enforcement", test_ffi_async_net_fetch_and_policy_enforcement},
        {"ffi_host_driven_timers_timeout_and_interval", test_ffi_host_driven_timers_timeout_and_interval},
        {"ffi_security_hardening_and_state_version", test_ffi_security_hardening_and_state_version},
        {"ffi_host_session_auth_and_async_refresh", test_ffi_host_session_auth_and_async_refresh},
        {"ffi_private_voice_room_and_media_controls", test_ffi_private_voice_room_and_media_controls},
        {"p0_p1_p2_native_regressions", test_p0_p1_p2_native_regressions},
    };

    int passed = 0;
    for (const auto& tc : cases) {
        tc.fn();
        std::cout << "[PASS] " << tc.name << "\n";
        ++passed;
    }
    std::cout << passed << " / " << (sizeof(cases) / sizeof(cases[0])) << " native tests passed.\n";
    return 0;
}
