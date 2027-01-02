#include "mezon_capp_ffi.h"

#include "bundle.hpp"
#include "crypto.hpp"
#include "host.hpp"
#include "json.hpp"
#include "kv.hpp"
#include "layout.hpp"
#include "policy.hpp"
#include "sandbox.hpp"
#include "wamr_runtime.hpp"
#include "wasm.hpp"
#include "wire.hpp"

#include <cassert>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <iostream>
#include <map>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <unistd.h>
#include <vector>
#include <zstd.h>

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

void push_leb_u32(std::vector<uint8_t>& buf, uint32_t n) {
    do {
        uint8_t b = static_cast<uint8_t>(n & 0x7Fu);
        n >>= 7;
        if (n != 0) b |= 0x80u;
        buf.push_back(b);
    } while (n != 0);
}

void push_leb_i32(std::vector<uint8_t>& buf, int32_t n) {
    bool more = true;
    while (more) {
        uint8_t b = static_cast<uint8_t>(n & 0x7F);
        n >>= 7;
        if ((n == 0 && (b & 0x40) == 0) || (n == -1 && (b & 0x40) != 0)) {
            more = false;
        } else {
            b |= 0x80;
        }
        buf.push_back(b);
    }
}

void push_str(std::vector<uint8_t>& buf, const std::string& s) {
    push_leb_u32(buf, static_cast<uint32_t>(s.size()));
    buf.insert(buf.end(), s.begin(), s.end());
}

void push_i32_const(std::vector<uint8_t>& b, int32_t v) {
    b.push_back(0x41);
    push_leb_i32(b, v);
}

void push_call(std::vector<uint8_t>& b, uint32_t idx) {
    b.push_back(0x10);
    push_leb_u32(b, idx);
}

void push_local_get(std::vector<uint8_t>& b, uint32_t idx) {
    b.push_back(0x20);
    push_leb_u32(b, idx);
}

void push_global_get(std::vector<uint8_t>& b, uint32_t idx) {
    b.push_back(0x23);
    push_leb_u32(b, idx);
}

void push_global_set(std::vector<uint8_t>& b, uint32_t idx) {
    b.push_back(0x24);
    push_leb_u32(b, idx);
}

void push_i32_load(std::vector<uint8_t>& b, uint32_t offset = 0) {
    b.push_back(0x28);
    b.push_back(0x00);
    push_leb_u32(b, offset);
}

void push_i32_load8_u(std::vector<uint8_t>& b, uint32_t offset = 0) {
    b.push_back(0x2D);
    b.push_back(0x00);
    push_leb_u32(b, offset);
}

void push_i32_load16_u(std::vector<uint8_t>& b, uint32_t offset = 0) {
    b.push_back(0x2F);
    b.push_back(0x00);
    push_leb_u32(b, offset);
}

void push_i64_load(std::vector<uint8_t>& b, uint32_t offset = 0) {
    b.push_back(0x29);
    b.push_back(0x00);
    push_leb_u32(b, offset);
}

void push_i64_store(std::vector<uint8_t>& b, uint32_t offset = 0) {
    b.push_back(0x37);
    b.push_back(0x00);
    push_leb_u32(b, offset);
}

class WasmTestBuilder {
public:
    struct FuncSig {
        std::vector<uint8_t> params;
        std::vector<uint8_t> results;
        bool operator==(const FuncSig& o) const {
            return params == o.params && results == o.results;
        }
    };
    struct ImportEntry {
        std::string module;
        std::string name;
        uint32_t type_idx;
    };
    struct GlobalEntry {
        uint8_t val_type;
        bool is_mut;
        int32_t init_i32;
    };
    struct FuncEntry {
        uint32_t type_idx;
        std::vector<uint8_t> locals;  // flat list of valtypes
        std::vector<uint8_t> body;
    };
    struct ExportEntry {
        std::string name;
        uint8_t kind;
        uint32_t idx;
    };
    struct DataSeg {
        uint32_t offset;
        std::vector<uint8_t> bytes;
    };

    uint32_t init_pages = 2;
    std::optional<uint32_t> max_pages;
    bool export_memory = true;

    uint32_t add_type(const std::vector<uint8_t>& params, const std::vector<uint8_t>& results) {
        FuncSig s{params, results};
        for (uint32_t i = 0; i < types_.size(); ++i) {
            if (types_[i] == s) return i;
        }
        types_.push_back(std::move(s));
        return static_cast<uint32_t>(types_.size() - 1);
    }

    uint32_t add_import(
        const std::string& mod,
        const std::string& name,
        const std::vector<uint8_t>& params,
        const std::vector<uint8_t>& results) {
        uint32_t tid = add_type(params, results);
        imports_.push_back(ImportEntry{mod, name, tid});
        return static_cast<uint32_t>(imports_.size() - 1);
    }

    // Registers standard "mezon" ABI imports at fixed indices 0..7
    void add_mezon_imports() {
        (void)add_import("mezon", "send_commit", {0x7F, 0x7F}, {0x7F});         // 0
        (void)add_import("mezon", "send_cap_call", {0x7F, 0x7F}, {0x7F});       // 1
        (void)add_import("mezon", "send_surface_frame", {0x7F, 0x7F}, {0x7F});  // 2
        (void)add_import("mezon", "log", {0x7F, 0x7F, 0x7F}, {});               // 3
        (void)add_import("mezon", "schedule_timer", {0x7F, 0x7F, 0x7F}, {0x7F});// 4
        (void)add_import("mezon", "cancel_timer", {0x7F}, {});                  // 5
        (void)add_import("mezon", "random_bytes", {0x7F, 0x7F}, {0x7F});        // 6
        (void)add_import("mezon", "now_ms", {}, {0x7E});                        // 7
    }

    uint32_t add_global_i32(int32_t init, bool is_mut = true) {
        globals_.push_back(GlobalEntry{0x7F, is_mut, init});
        return static_cast<uint32_t>(globals_.size() - 1);
    }

    uint32_t add_func(
        const std::vector<uint8_t>& params,
        const std::vector<uint8_t>& results,
        const std::vector<uint8_t>& locals,
        const std::vector<uint8_t>& body) {
        uint32_t tid = add_type(params, results);
        funcs_.push_back(FuncEntry{tid, locals, body});
        return static_cast<uint32_t>(imports_.size() + funcs_.size() - 1);
    }

    void export_func(const std::string& name, uint32_t func_idx) {
        exports_.push_back(ExportEntry{name, 0x00, func_idx});
    }

    uint32_t add_data(const std::vector<uint8_t>& bytes) {
        uint32_t off = next_data_off_;
        data_.push_back(DataSeg{off, bytes});
        next_data_off_ += static_cast<uint32_t>((bytes.size() + 7) & ~size_t(7));
        return off;
    }

    uint32_t add_str(const std::string& s) {
        return add_data(std::vector<uint8_t>(s.begin(), s.end()));
    }

    uint32_t next_data_offset() const { return next_data_off_; }

    void add_bump_alloc(uint32_t heap_start = 16384) {
        // Ensure heap_start is strictly past all static data segments.
        if (heap_start < next_data_off_ + 64) {
            heap_start = (next_data_off_ + 4095) & ~4095u;
        }
        uint32_t hp_global = add_global_i32(static_cast<int32_t>(heap_start), true);
        std::vector<uint8_t> abody;
        // res = hp; hp = hp + ((len + 7) & ~7); return res
        push_global_get(abody, hp_global);
        push_global_get(abody, hp_global);
        push_local_get(abody, 0);
        push_i32_const(abody, 7);
        abody.push_back(0x6A);  // i32.add
        push_i32_const(abody, -8);
        abody.push_back(0x71);  // i32.and
        abody.push_back(0x6A);  // i32.add
        push_global_set(abody, hp_global);
        abody.push_back(0x0B);
        uint32_t f_alloc = add_func({0x7F}, {0x7F}, {}, abody);
        export_func("capp_alloc", f_alloc);
        uint32_t f_dealloc = add_func({0x7F, 0x7F}, {}, {}, {0x0B});
        export_func("capp_dealloc", f_dealloc);
    }

    std::vector<uint8_t> build() const {
        std::vector<uint8_t> out{0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00};
        auto emit_sec = [&](uint8_t id, const std::vector<uint8_t>& body) {
            if (body.empty()) return;
            out.push_back(id);
            push_leb_u32(out, static_cast<uint32_t>(body.size()));
            out.insert(out.end(), body.begin(), body.end());
        };

        // 1: Type
        if (!types_.empty()) {
            std::vector<uint8_t> s;
            push_leb_u32(s, static_cast<uint32_t>(types_.size()));
            for (const auto& t : types_) {
                s.push_back(0x60);
                push_leb_u32(s, static_cast<uint32_t>(t.params.size()));
                s.insert(s.end(), t.params.begin(), t.params.end());
                push_leb_u32(s, static_cast<uint32_t>(t.results.size()));
                s.insert(s.end(), t.results.begin(), t.results.end());
            }
            emit_sec(1, s);
        }

        // 2: Import
        if (!imports_.empty()) {
            std::vector<uint8_t> s;
            push_leb_u32(s, static_cast<uint32_t>(imports_.size()));
            for (const auto& imp : imports_) {
                push_str(s, imp.module);
                push_str(s, imp.name);
                s.push_back(0x00);
                push_leb_u32(s, imp.type_idx);
            }
            emit_sec(2, s);
        }

        // 3: Function
        if (!funcs_.empty()) {
            std::vector<uint8_t> s;
            push_leb_u32(s, static_cast<uint32_t>(funcs_.size()));
            for (const auto& f : funcs_) {
                push_leb_u32(s, f.type_idx);
            }
            emit_sec(3, s);
        }

        // 5: Memory
        {
            std::vector<uint8_t> s;
            push_leb_u32(s, 1);
            if (max_pages.has_value()) {
                s.push_back(0x01);
                push_leb_u32(s, init_pages);
                push_leb_u32(s, *max_pages);
            } else {
                s.push_back(0x00);
                push_leb_u32(s, init_pages);
            }
            emit_sec(5, s);
        }

        // 6: Global
        if (!globals_.empty()) {
            std::vector<uint8_t> s;
            push_leb_u32(s, static_cast<uint32_t>(globals_.size()));
            for (const auto& g : globals_) {
                s.push_back(g.val_type);
                s.push_back(g.is_mut ? 1 : 0);
                push_i32_const(s, g.init_i32);
                s.push_back(0x0B);
            }
            emit_sec(6, s);
        }

        // 7: Export
        {
            std::vector<uint8_t> s;
            uint32_t count = static_cast<uint32_t>(exports_.size()) + (export_memory ? 1 : 0);
            push_leb_u32(s, count);
            if (export_memory) {
                push_str(s, "memory");
                s.push_back(0x02);
                push_leb_u32(s, 0);
            }
            for (const auto& e : exports_) {
                push_str(s, e.name);
                s.push_back(e.kind);
                push_leb_u32(s, e.idx);
            }
            emit_sec(7, s);
        }

        // 10: Code
        if (!funcs_.empty()) {
            std::vector<uint8_t> s;
            push_leb_u32(s, static_cast<uint32_t>(funcs_.size()));
            for (const auto& f : funcs_) {
                std::vector<uint8_t> fb;
                push_leb_u32(fb, static_cast<uint32_t>(f.locals.size()));
                for (uint8_t lt : f.locals) {
                    push_leb_u32(fb, 1);
                    fb.push_back(lt);
                }
                fb.insert(fb.end(), f.body.begin(), f.body.end());
                push_leb_u32(s, static_cast<uint32_t>(fb.size()));
                s.insert(s.end(), fb.begin(), fb.end());
            }
            emit_sec(10, s);
        }

        // 11: Data
        if (!data_.empty()) {
            std::vector<uint8_t> s;
            push_leb_u32(s, static_cast<uint32_t>(data_.size()));
            for (const auto& d : data_) {
                push_leb_u32(s, 0);
                push_i32_const(s, static_cast<int32_t>(d.offset));
                s.push_back(0x0B);
                push_leb_u32(s, static_cast<uint32_t>(d.bytes.size()));
                s.insert(s.end(), d.bytes.begin(), d.bytes.end());
            }
            emit_sec(11, s);
        }

        return out;
    }

private:
    std::vector<FuncSig> types_;
    std::vector<ImportEntry> imports_;
    std::vector<GlobalEntry> globals_;
    std::vector<FuncEntry> funcs_;
    std::vector<ExportEntry> exports_;
    std::vector<DataSeg> data_;
    uint32_t next_data_off_ = 64;
};

void emit_send_commit_data(std::vector<uint8_t>& body, uint32_t off, uint32_t len) {
    push_i32_const(body, static_cast<int32_t>(off));
    push_i32_const(body, static_cast<int32_t>(len));
    push_call(body, 0);  // mezon.send_commit
    body.push_back(0x1A);  // drop
}

void emit_send_cap_data(std::vector<uint8_t>& body, uint32_t off, uint32_t len) {
    push_i32_const(body, static_cast<int32_t>(off));
    push_i32_const(body, static_cast<int32_t>(len));
    push_call(body, 1);  // mezon.send_cap_call
    body.push_back(0x1A);  // drop
}

void emit_log_data(std::vector<uint8_t>& body, int32_t level, uint32_t off, uint32_t len) {
    push_i32_const(body, level);
    push_i32_const(body, static_cast<int32_t>(off));
    push_i32_const(body, static_cast<int32_t>(len));
    push_call(body, 3);  // mezon.log
}

std::vector<uint8_t> make_noop_app_wasm() {
    WasmTestBuilder wb;
    wb.init_pages = 1;
    wb.add_mezon_imports();
    wb.add_bump_alloc(4096);
    wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
    wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
    return wb.build();
}

CappManifest make_sample_manifest() {
    CappManifest m;
    m.id = "ai.mezon.native-test";
    m.version = "1.0.0";
    m.version_code = 5;
    m.sdk_api_version = 1;
    m.min_host_version = "2.4.0";
    m.ui_mode = UiMode::Retained;
    m.entry = "dist/app.wasm";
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
    auto dummy_wasm = make_noop_app_wasm();

    SignMzaOptions sign_opts{dev.private_key_hex, dev.public_key_hex, reg.private_key_hex, reg.public_key_hex};
    auto bytes = pack_mza(
        m,
        {BundleInputFile{"dist/app.wasm", dummy_wasm, true}},
        &sign_opts);

    std::map<std::string, std::string> dev_keys{{dev.key_id_hex, dev.public_key_hex}};
    std::map<std::string, std::string> reg_keys{{reg.key_id_hex, reg.public_key_hex}};
    VersionCodeStore store;

    OpenMzaOptions opts{true, true, &dev_keys, &reg_keys, nullptr, &store};
    auto reader = open_mza(bytes.data(), bytes.size(), opts);
    REQUIRE(reader.budgets.effective_kv_quota_bytes == 16ULL * 1024 * 1024);
    REQUIRE(reader.read_file("dist/app.wasm") == dummy_wasm);

    // Retained .js entry must be rejected
    auto js_m = make_sample_manifest();
    js_m.entry = "dist/logic.bundle.js";
    require_throws(
        [&]() {
            (void)pack_mza(js_m, {BundleInputFile{"dist/logic.bundle.js", str_bytes("x"), false}});
        },
        "retained js entry rejected");

    // Downgrade blocked
    auto old_m = make_sample_manifest();
    old_m.version_code = 4;
    auto old_bytes = pack_mza(
        old_m,
        {BundleInputFile{"dist/app.wasm", dummy_wasm, false}},
        &sign_opts);
    require_throws([&]() { (void)open_mza(old_bytes.data(), old_bytes.size(), opts); }, "downgrade");

    // Path traversal blocked
    require_throws([]() { (void)canonicalize_bundle_path("../etc/passwd"); }, "path traversal");
    require_throws([]() { (void)canonicalize_bundle_path("dist\\evil.wasm"); }, "backslash");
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

void test_wasm_sandbox_timeout_memory_and_import_isolation() {
    const char* mode = mza_host_wasm_engine_mode();
    REQUIRE(mode != nullptr);
    REQUIRE(std::string(mode) == "wamr-fast-jit" || std::string(mode) == "wamr-fast-interp");

    // 1. Infinite loop in capp_mount terminated by WasmWatchdog (tests THREAD_MGR suspend checks in both JIT and Fast-Interp!)
    {
        WasmTestBuilder wb;
        wb.init_pages = 1;
        wb.add_mezon_imports();
        wb.add_bump_alloc(4096);
        wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, {0x03, 0x40, 0x0C, 0x00, 0x0B, 0x0B}));
        wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
        WasmSandbox sb(wb.build(), 4 * 1024 * 1024, 40);
        bool timed_out = false;
        try {
            sb.mount_app("inst", "u", "User", "c");
        } catch (const SandboxError& e) {
            timed_out = (e.kind == SandboxError::Kind::Timeout && e.timeout_ms == 40);
        }
        REQUIRE(timed_out);
    }

    // 2. Initial memory exceeding max_heap_bytes rejected BEFORE WAMR allocates
    {
        WasmTestBuilder wb;
        wb.init_pages = 64;  // 4 MiB > 2 MiB limit
        wb.add_mezon_imports();
        wb.add_bump_alloc(4096);
        wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
        wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
        require_throws(
            [&]() { WasmSandbox sb(wb.build(), 2 * 1024 * 1024, 200); },
            "initial memory > cap");
    }

    // 3. memory.grow past max_memory_pages returns -1
    {
        WasmTestBuilder wb;
        wb.init_pages = 1;
        wb.add_mezon_imports();
        wb.add_bump_alloc(4096);
        std::vector<uint8_t> grow_body;
        push_i32_const(grow_body, 1024);  // 64 MiB > 2 MiB cap
        grow_body.push_back(0x40);
        grow_body.push_back(0x00);
        // Check result == -1 -> log "GROW_DENIED"
        push_i32_const(grow_body, -1);
        grow_body.push_back(0x46);  // eq
        grow_body.push_back(0x04);
        grow_body.push_back(0x40);
        uint32_t ok_off = wb.add_str("GROW_DENIED");
        emit_log_data(grow_body, 1, ok_off, 11);
        grow_body.push_back(0x0B);
        grow_body.push_back(0x0B);
        wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, grow_body));
        wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
        WasmSandbox sb(wb.build(), 2 * 1024 * 1024, 200);
        sb.mount_app("inst", "u", "User", "c");
        bool denied = false;
        for (const auto& entry : sb.logs()) {
            if (entry.second == "GROW_DENIED") denied = true;
        }
        REQUIRE(denied);
    }

    // 4. Non-"mezon" import module (e.g., wasi_snapshot_preview1) rejected
    {
        WasmTestBuilder wb;
        wb.init_pages = 1;
        wb.add_import("wasi_snapshot_preview1", "fd_write", {0x7F}, {0x7F});
        wb.add_bump_alloc(4096);
        wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
        wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
        require_throws(
            [&]() { WasmSandbox sb(wb.build(), 4 * 1024 * 1024, 200); },
            "forbidden import module");
    }

    // 5. Section 8 (start section) rejected before instantiation
    {
        std::vector<uint8_t> start_wasm = {
            0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00,
            0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
            0x03, 0x02, 0x01, 0x00,
            0x08, 0x01, 0x00,
            0x0A, 0x04, 0x01, 0x02, 0x00, 0x0B,
        };
        require_throws(
            [&]() { WasmSandbox sb(start_wasm, 4 * 1024 * 1024, 200); },
            "start section forbidden");
    }

    // 6. capp_alloc returning 0 (null) rejected instead of corrupting memory offset 0
    {
        WasmTestBuilder wb;
        wb.init_pages = 1;
        wb.add_mezon_imports();
        wb.export_func("capp_alloc", wb.add_func({0x7F}, {0x7F}, {}, {0x41, 0x00, 0x0B}));
        wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
        wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
        WasmSandbox sb(wb.build(), 4 * 1024 * 1024, 200);
        require_throws(
            [&]() { sb.mount_app("inst", "u", "User", "c"); },
            "null pointer from capp_alloc");
    }

    // 7. send_commit returns -1 once outbound commit queue limit (64) is reached
    {
        WasmTestBuilder wb;
        wb.init_pages = 1;
        wb.add_mezon_imports();
        wb.add_bump_alloc(4096);
        std::vector<uint8_t> body;
        // local 2: counter i = 0, local 3: fail_seen = 0
        body.push_back(0x03);
        body.push_back(0x40);
        push_i32_const(body, 0);
        push_i32_const(body, 1);
        body.push_back(0x10);  // call send_commit(0, 1) -> func idx 0
        body.push_back(0x00);
        push_i32_const(body, -1);
        body.push_back(0x46);  // eq -1
        body.push_back(0x04);
        body.push_back(0x40);
        push_i32_const(body, 1);
        body.push_back(0x21);
        body.push_back(0x03);
        body.push_back(0x0B);
        body.push_back(0x20);
        body.push_back(0x02);
        push_i32_const(body, 1);
        body.push_back(0x6A);
        body.push_back(0x22);
        body.push_back(0x02);
        push_i32_const(body, 70);
        body.push_back(0x48);  // i32.lt_s
        body.push_back(0x0D);
        body.push_back(0x00);
        body.push_back(0x0B);
        body.push_back(0x20);
        body.push_back(0x03);
        body.push_back(0x04);
        body.push_back(0x40);
        uint32_t off = wb.add_str("QUEUE_CAPPED");
        emit_log_data(body, 1, off, 12);
        body.push_back(0x0B);
        body.push_back(0x0B);
        wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {0x7F, 0x7F}, body));
        wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));
        WasmSandbox sb(wb.build(), 4 * 1024 * 1024, 200);
        sb.mount_app("inst", "u", "User", "c");
        bool capped = false;
        for (const auto& entry : sb.logs()) {
            if (entry.second == "QUEUE_CAPPED") capped = true;
        }
        REQUIRE(capped);
        REQUIRE(sb.drain_commits().size() == 64);
    }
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

    // Verify full Core Wasm (f32 + i64 + bulk-memory memory.copy) runs on WAMR
    {
        WasmTestBuilder wb;
        wb.init_pages = 1;
        uint32_t hp = wb.add_global_i32(1024, true);
        std::vector<uint8_t> ab;
        push_global_get(ab, hp);
        push_global_get(ab, hp);
        push_local_get(ab, 0);
        ab.push_back(0x6A);
        push_global_set(ab, hp);
        ab.push_back(0x0B);
        wb.export_func("alloc", wb.add_func({0x7F}, {0x7F}, {}, ab));

        // compute_f32_copy(in_ptr, in_len, out_ptr, out_cap) -> copies input via bulk-memory and writes f32 1.5 + 2.5 = 4.0
        std::vector<uint8_t> fb;
        push_local_get(fb, 2);
        push_local_get(fb, 0);
        push_local_get(fb, 1);
        fb.insert(fb.end(), {0xFC, 0x0A, 0x00, 0x00});  // memory.copy
        push_local_get(fb, 2);
        fb.insert(fb.end(), {0x43, 0x00, 0x00, 0xC0, 0x3F});  // f32.const 1.5
        fb.insert(fb.end(), {0x43, 0x00, 0x00, 0x20, 0x40});  // f32.const 2.5
        fb.push_back(0x92);  // f32.add => 4.0f (0x40800000)
        fb.insert(fb.end(), {0x38, 0x02, 0x00});  // f32.store
        push_i32_const(fb, 4);
        fb.push_back(0x0B);
        wb.export_func("compute_f32_copy", wb.add_func({0x7F, 0x7F, 0x7F, 0x7F}, {0x7F}, {}, fb));

        auto eng2 = WasmComputeEngine::new_lazy(wb.build(), 1024 * 1024, 100'000);
        auto res = eng2.invoke("compute_f32_copy", {1, 2, 3, 4});
        REQUIRE(res.size() == 4);
        float fv = 0.0f;
        std::memcpy(&fv, res.data(), 4);
        REQUIRE(std::fabs(fv - 4.0f) < 1e-5f);
    }

    // Verify compute module rejects "mezon" imports (strictly zero imports)
    {
        WasmTestBuilder wb;
        wb.init_pages = 1;
        wb.add_mezon_imports();
        wb.add_bump_alloc(4096);
        auto bad_compute = WasmComputeEngine::new_lazy(wb.build(), 1024 * 1024, 100'000);
        bool threw = false;
        try {
            (void)bad_compute.invoke("capp_alloc", {});
        } catch (const WasmError& e) {
            threw = (e.kind == WasmError::Kind::InvalidModule);
        }
        REQUIRE(threw);
    }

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

    CappManifest bad_entry = make_sample_manifest();
    bad_entry.entry = "index.html";
    require_throws([&]() { validate_manifest(bad_entry); }, "non-wasm entry rejected");

    JsonValue wv_json = manifest_to_json(make_sample_manifest());
    wv_json.set("ui_mode", JsonValue("webview"));
    require_throws([&]() { (void)manifest_from_json(wv_json); }, "webview ui_mode rejected");

    JsonValue wv_block = manifest_to_json(make_sample_manifest());
    wv_block.set("webview", JsonValue::object());
    require_throws([&]() { (void)manifest_from_json(wv_block); }, "webview block rejected");
}

void test_permissions_and_wallet_policy_guards() {
    PermissionPolicyGuard perms(true, false, true);
    REQUIRE(perms.status(PermissionScope::Camera) == PermissionStatus::Prompt);
    REQUIRE(perms.status(PermissionScope::Audio) == PermissionStatus::Undeclared);
    REQUIRE(perms.status(PermissionScope::WalletSendToken) == PermissionStatus::Prompt);
    require_throws([&]() {
        perms.set_grant(PermissionScope::Audio, true, PermissionGrantMode::Once);
    }, "undeclared audio");
    perms.set_grant(PermissionScope::Camera, true, PermissionGrantMode::Once);
    REQUIRE(perms.status(PermissionScope::Camera) == PermissionStatus::Granted);
    perms.consume_if_once(PermissionScope::Camera);
    REQUIRE(perms.status(PermissionScope::Camera) == PermissionStatus::Prompt);
    perms.set_grant(PermissionScope::Camera, true, PermissionGrantMode::Always);
    perms.consume_if_once(PermissionScope::Camera);
    REQUIRE(perms.status(PermissionScope::Camera) == PermissionStatus::Granted);
    perms.revoke(PermissionScope::Camera);
    REQUIRE(perms.status(PermissionScope::Camera) == PermissionStatus::Prompt);

    WalletPolicyGuard wallet(true, HostPlatformKind::Android);
    ChatGestureGuard gestures(true);
    WalletTransferParams wp;
    wp.recipient_id = "user_bob";
    wp.amount = "50000";
    wp.token = "MEZON";
    wp.purpose = WalletTransferPurpose::Tip;
    wp.memo = "Coffee";
    wp.idempotency_key = "tip-native-1";

    // Without wallet grant -> denied
    require_throws([&]() {
        wallet.authorize_transfer(gestures, perms, gestures.mint_token(), wp, true);
    }, "wallet permission required");

    perms.set_grant(PermissionScope::WalletSendToken, true, PermissionGrantMode::Once);

    // Float amount rejected
    WalletTransferParams bad_amt = wp;
    bad_amt.amount = "12.5";
    require_throws([&]() { wallet.validate_transfer_params(bad_amt); }, "float amount rejected");

    // Store compliance blocks digital_good on Android
    WalletTransferParams dig = wp;
    dig.purpose = WalletTransferPurpose::DigitalGood;
    require_throws([&]() { wallet.validate_transfer_params(dig); }, "android digital_good blocked");

    // Missing confirmation rejected even when permission granted (and consumes "once")
    require_throws([&]() {
        wallet.authorize_transfer(gestures, perms, gestures.mint_token(), wp, false);
    }, "confirmation required");
    REQUIRE(perms.status(PermissionScope::WalletSendToken) == PermissionStatus::Prompt);

    perms.set_grant(PermissionScope::WalletSendToken, true, PermissionGrantMode::Always);

    // Valid confirmed transfer + idempotent replay + mismatch rejection
    auto r1 = wallet.authorize_transfer(gestures, perms, gestures.mint_token(), wp, true);
    REQUIRE(!r1.cached);
    REQUIRE(!r1.tx_hash.empty());
    auto r2 = wallet.authorize_transfer(gestures, perms, gestures.mint_token(), wp, true);
    REQUIRE(r2.cached);
    REQUIRE(r2.transaction_id == r1.transaction_id);

    WalletTransferParams wp_direct = wp;
    wp_direct.idempotency_key = "tip-native-direct";
    auto r_direct = wallet.record_confirmed_transfer(wp_direct, "tx-direct-1");
    REQUIRE(!r_direct.cached);
    REQUIRE(r_direct.transaction_id == "tx-direct-1");
    auto r_direct_replay = wallet.find_cached_receipt(wp_direct);
    REQUIRE(r_direct_replay.has_value() && r_direct_replay->cached && r_direct_replay->transaction_id == "tx-direct-1");

    WalletTransferParams mismatch = wp;
    mismatch.amount = "99999";
    require_throws([&]() {
        wallet.authorize_transfer(gestures, perms, gestures.mint_token(), mismatch, true);
    }, "idempotency mismatch");
}

void test_ffi_permissions_and_wallet_lifecycle() {
    auto commit_btn = encode_commit(1, 0, {
        PatchOp::create_node(1, node_kind::BUTTON, 0, 0),
        PatchOp::bind_handler(1, event_kind::PRESS, 1),
    });
    auto call_query = encode_control_message(ControlMessage::cap_call(
        10, cap_id::PERMISSIONS, 1, 0, R"({"scopes":["camera","audio","wallet.send_token"]})"));
    auto call_cam1 = encode_control_message(ControlMessage::cap_call(
        20, cap_id::MEDIA, 2, 0, R"({"source":"camera"})"));
    auto call_cam2 = encode_control_message(ControlMessage::cap_call(
        21, cap_id::MEDIA, 2, 0, R"({"source":"camera"})"));
    auto call_req_wallet = encode_control_message(ControlMessage::cap_call(
        22, cap_id::PERMISSIONS, 2, 0, R"({"scope":"wallet.send_token","reason":"Tip"})"));
    auto call_float = encode_control_message(ControlMessage::cap_call(
        23, cap_id::WALLET, 2, 0,
        R"({"recipientId":" user_bob ","amount":12.5,"token":"mezon","purpose":"tip","idempotencyKey":"k-float"})"));
    auto call_send = encode_control_message(ControlMessage::cap_call(
        24, cap_id::WALLET, 2, 0,
        R"({"recipientId":" user_bob ","amount":"50000","token":"mezon","purpose":"tip","memo":"Coffee","idempotencyKey":" k-1 "})"));
    auto call_replay = encode_control_message(ControlMessage::cap_call(
        25, cap_id::WALLET, 2, 0,
        R"({"recipientId":"user_bob","amount":"50000","token":"MEZON","purpose":"tip","memo":"Coffee","idempotencyKey":"k-1"})"));
    auto call_mismatch = encode_control_message(ControlMessage::cap_call(
        26, cap_id::WALLET, 2, 0,
        R"({"recipientId":"user_bob","amount":"99999","token":"MEZON","purpose":"tip","memo":"Coffee","idempotencyKey":"k-1"})"));
    auto call_ios_dig = encode_control_message(ControlMessage::cap_call(
        27, cap_id::WALLET, 2, 0,
        R"({"recipientId":"user_bob","amount":"500","token":"MEZON","purpose":"digital_good","idempotencyKey":"k-dig"})"));

    WasmTestBuilder wb;
    wb.add_mezon_imports();
    uint32_t g_step = wb.add_global_i32(0, true);
    uint32_t btn_off = wb.add_data(commit_btn);
    uint32_t q_off = wb.add_data(call_query);
    uint32_t c1_off = wb.add_data(call_cam1);
    uint32_t c2_off = wb.add_data(call_cam2);
    uint32_t rw_off = wb.add_data(call_req_wallet);
    uint32_t fl_off = wb.add_data(call_float);
    uint32_t sd_off = wb.add_data(call_send);
    uint32_t rp_off = wb.add_data(call_replay);
    uint32_t mm_off = wb.add_data(call_mismatch);
    uint32_t dg_off = wb.add_data(call_ios_dig);

    uint32_t l_10 = wb.add_str("10:0");
    uint32_t l_20 = wb.add_str("20:0");
    uint32_t l_21 = wb.add_str("21:1");
    uint32_t l_22 = wb.add_str("22:0");
    uint32_t l_23 = wb.add_str("23:6");
    uint32_t l_24 = wb.add_str("24:0");
    uint32_t l_25 = wb.add_str("25:0");
    uint32_t l_26 = wb.add_str("26:6");
    uint32_t l_27 = wb.add_str("27:1");
    wb.add_bump_alloc();

    std::vector<uint8_t> mb;
    emit_send_commit_data(mb, btn_off, static_cast<uint32_t>(commit_btn.size()));
    emit_send_cap_data(mb, q_off, static_cast<uint32_t>(call_query.size()));
    mb.push_back(0x0B);
    wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mb));

    std::vector<uint8_t> msg;
    auto emit_step = [&](int32_t step_num, uint32_t off, uint32_t sz) {
        push_global_get(msg, g_step); push_i32_const(msg, step_num); msg.push_back(0x46);
        msg.push_back(0x04); msg.push_back(0x40);
        push_i32_const(msg, static_cast<int32_t>(off));
        push_local_get(msg, 0); push_i64_load(msg, 19);
        push_i64_store(msg, 13);
        emit_send_cap_data(msg, off, sz);
        msg.push_back(0x0F);  // return
        msg.push_back(0x0B);
    };
    push_local_get(msg, 0); push_i32_load8_u(msg, 4); push_i32_const(msg, 0x10); msg.push_back(0x46);
    msg.push_back(0x04); msg.push_back(0x40);
    push_global_get(msg, g_step); push_i32_const(msg, 1); msg.push_back(0x6A); push_global_set(msg, g_step);
    emit_step(1, c1_off, static_cast<uint32_t>(call_cam1.size()));
    emit_step(2, c2_off, static_cast<uint32_t>(call_cam2.size()));
    emit_step(3, rw_off, static_cast<uint32_t>(call_req_wallet.size()));
    emit_step(4, fl_off, static_cast<uint32_t>(call_float.size()));
    emit_step(5, sd_off, static_cast<uint32_t>(call_send.size()));
    emit_step(6, rp_off, static_cast<uint32_t>(call_replay.size()));
    emit_step(7, mm_off, static_cast<uint32_t>(call_mismatch.size()));
    emit_step(8, dg_off, static_cast<uint32_t>(call_ios_dig.size()));
    msg.push_back(0x0B);

    auto emit_cap_check = [&](int32_t rid, int32_t st, uint32_t loff) {
        push_local_get(msg, 0); push_i32_load(msg, 5); push_i32_const(msg, rid); msg.push_back(0x46);
        msg.push_back(0x04); msg.push_back(0x40);
        push_local_get(msg, 0); push_i32_load16_u(msg, 9); push_i32_const(msg, st); msg.push_back(0x46);
        msg.push_back(0x04); msg.push_back(0x40);
        emit_log_data(msg, 1, loff, 4);
        msg.push_back(0x0B); msg.push_back(0x0B);
    };
    push_local_get(msg, 0); push_i32_load8_u(msg, 4); push_i32_const(msg, 0x21); msg.push_back(0x46);
    msg.push_back(0x04); msg.push_back(0x40);
    emit_cap_check(10, 0, l_10);
    emit_cap_check(20, 0, l_20);
    emit_cap_check(21, 1, l_21);
    emit_cap_check(22, 0, l_22);
    emit_cap_check(23, 6, l_23);
    emit_cap_check(24, 0, l_24);
    emit_cap_check(25, 0, l_25);
    emit_cap_check(26, 6, l_26);
    emit_cap_check(27, 1, l_27);
    msg.push_back(0x0B);
    msg.push_back(0x0B);
    wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, msg));

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.walletffi";
    m.capabilities.camera = true;
    m.capabilities.audio = false;
    m.capabilities.wallet_send_token = true;
    auto wasm_bytes = wb.build();
    auto mza = pack_mza(m, {BundleInputFile{"dist/app.wasm", wasm_bytes, false}});

    // Non-boolean capability field rejected by manifest_from_json
    require_throws([&]() {
        JsonValue bad = manifest_to_json(m);
        JsonValue caps_obj = *bad.get("capabilities");
        caps_obj.set("camera", JsonValue("yes"));
        bad.set("capabilities", std::move(caps_obj));
        (void)manifest_from_json(bad);
    }, "non-boolean camera rejected");

    // 1. C-FFI lifecycle: preload grants before load, resolve perm & wallet, post-load platform switch
    MzaHostHandle* h = mza_host_create();
    REQUIRE(h != nullptr);
    REQUIRE(mza_host_set_permission_grants_json(h, R"({"camera":{"status":"granted","mode":"once"}})") == 0);
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "inst-wf", "u1", "Alice", "c1", 400.0f, 600.0f, 0, nullptr) == 0);
    REQUIRE(mza_host_dispatch_press(h, 1) == 0);  // step 1: camera once consumed -> ok
    REQUIRE(mza_host_dispatch_press(h, 1) == 0);  // step 2: camera prompt fail-closed -> denied
    REQUIRE(mza_host_dispatch_press(h, 1) == 0);  // step 3: request wallet.send_token

    char* p_perm_raw = mza_host_take_pending_permission_requests_json(h);
    REQUIRE(p_perm_raw != nullptr);
    JsonValue p_perm = parse_json(p_perm_raw);
    mza_host_string_free(p_perm_raw);
    REQUIRE(p_perm.as_array().size() == 1);
    REQUIRE(p_perm.as_array()[0].get("reqId")->as_u64() == 22);
    REQUIRE(p_perm.as_array()[0].get("scope")->as_string() == "wallet.send_token");
    REQUIRE(mza_host_resolve_permission_response(h, 22, cap_status::OK, R"({"granted":true,"mode":"once"})") == 0);

    REQUIRE(mza_host_dispatch_press(h, 1) == 0);  // step 4: float amount rejected
    char* p_none = mza_host_take_pending_wallet_requests_json(h);
    REQUIRE(p_none != nullptr);
    REQUIRE(parse_json(p_none).as_array().empty());
    mza_host_string_free(p_none);

    REQUIRE(mza_host_dispatch_press(h, 1) == 0);  // step 5: normalized wallet send queued
    char* p_wal_raw = mza_host_take_pending_wallet_requests_json(h);
    REQUIRE(p_wal_raw != nullptr);
    JsonValue p_wal = parse_json(p_wal_raw);
    mza_host_string_free(p_wal_raw);
    REQUIRE(p_wal.as_array().size() == 1);
    const auto& w0 = p_wal.as_array()[0];
    REQUIRE(w0.get("reqId")->as_u64() == 24);
    REQUIRE(w0.get("recipientId")->as_string() == "user_bob");
    REQUIRE(w0.get("token")->as_string() == "MEZON");
    REQUIRE(w0.get("idempotencyKey")->as_string() == "k-1");
    REQUIRE(w0.get("permissionStatus")->as_string() == "granted");
    REQUIRE(mza_host_resolve_wallet_response(h, 24, cap_status::OK, R"({"transactionId":"tx-ffi-1"})") == 0);

    REQUIRE(mza_host_dispatch_press(h, 1) == 0);  // step 6: replay hits cached receipt synchronously
    char* p_replay = mza_host_take_pending_wallet_requests_json(h);
    REQUIRE(p_replay != nullptr);
    REQUIRE(parse_json(p_replay).as_array().empty());
    mza_host_string_free(p_replay);

    REQUIRE(mza_host_dispatch_press(h, 1) == 0);  // step 7: mismatch rejected
    REQUIRE(mza_host_set_platform(h, 1) == 0);    // post-load switch to iOS
    REQUIRE(mza_host_dispatch_press(h, 1) == 0);  // step 8: digital_good blocked on iOS
    char* p_ios = mza_host_take_pending_wallet_requests_json(h);
    REQUIRE(p_ios != nullptr);
    REQUIRE(parse_json(p_ios).as_array().empty());
    mza_host_string_free(p_ios);
    mza_host_destroy(h);

    // 2. Direct CappHost run to assert every guest-visible CAP_RESULT status code and once consumption
    HostLaunchConfig cfg{};
    cfg.instance_id = "wf-direct";
    cfg.user_id = "u1";
    cfg.display_name = "Alice";
    cfg.channel_id = "c1";
    cfg.viewport_width = 400.0f;
    cfg.viewport_height = 600.0f;
    cfg.initial_permission_grants_json = R"({"camera":{"status":"granted","mode":"once"}})";
    auto host = CappHost::from_mza_bytes(mza.data(), mza.size(), cfg);
    REQUIRE(host->permissions.status(PermissionScope::Camera) == PermissionStatus::Granted);
    host->press_button(1);
    REQUIRE(host->permissions.status(PermissionScope::Camera) == PermissionStatus::Prompt);
    host->press_button(1);
    host->press_button(1);
    host->resolve_permission_response(22, cap_status::OK, R"({"granted":true,"mode":"once"})");
    REQUIRE(host->permissions.status(PermissionScope::WalletSendToken) == PermissionStatus::Granted);
    host->press_button(1);
    host->press_button(1);
    host->resolve_wallet_response(24, cap_status::OK, R"({"transactionId":"tx-ffi-2"})");
    REQUIRE(host->permissions.status(PermissionScope::WalletSendToken) == PermissionStatus::Prompt);
    host->press_button(1);
    host->press_button(1);
    host->wallet.set_platform(HostPlatformKind::Ios);
    host->press_button(1);

    std::vector<std::string> expected{"10:0", "20:0", "21:1", "22:0", "23:6", "24:0", "25:0", "26:6", "27:1"};
    for (const auto& tag : expected) {
        bool found = false;
        for (const auto& entry : host->sandbox->logs()) {
            if (entry.second == tag) { found = true; break; }
        }
        REQUIRE(found);
    }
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

    WasmTestBuilder wb;
    wb.add_mezon_imports();
    uint32_t commit_off = wb.add_data(commit_video);
    uint32_t cap_off = wb.add_data(cap_sub);
    uint32_t chunk_log_off = wb.add_str("VIDEO_CHUNK");
    wb.add_bump_alloc();

    std::vector<uint8_t> mount_body;
    emit_send_commit_data(mount_body, commit_off, static_cast<uint32_t>(commit_video.size()));
    emit_send_cap_data(mount_body, cap_off, static_cast<uint32_t>(cap_sub.size()));
    mount_body.push_back(0x0B);
    wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mount_body));

    // On CAP_STREAM_CHUNK (0x22), log "VIDEO_CHUNK"
    std::vector<uint8_t> msg_body;
    push_local_get(msg_body, 0);
    push_i32_load8_u(msg_body, 4);
    push_i32_const(msg_body, 0x22);
    msg_body.push_back(0x46);
    msg_body.push_back(0x04);
    msg_body.push_back(0x40);
    emit_log_data(msg_body, 1, chunk_log_off, 11);
    msg_body.push_back(0x0B);
    msg_body.push_back(0x0B);
    wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, msg_body));

    auto wasm_ok = wb.build();
    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.chess-video";
    m.capabilities.sfu_remote_video = true;
    auto mza_ok = pack_mza(m, {BundleInputFile{"dist/app.wasm", wasm_ok, false}});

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
    bool saw_chunk = false;
    for (const auto& entry : host->sandbox->logs()) {
        if (entry.second == "VIDEO_CHUNK") saw_chunk = true;
    }
    REQUIRE(saw_chunk);

    t1.enabled = false;
    RemoteVideoTracksSnapshot snap_off;
    snap_off.call_active = true;
    snap_off.tracks.push_back(t1);
    host->set_remote_video_tracks(snap_off);
    REQUIRE(host->active_video_tile_bindings()[0].authorized == false);

    m.capabilities.sfu_remote_video = false;
    auto mza_denied = pack_mza(m, {BundleInputFile{"dist/app.wasm", wasm_ok, false}});
    bool saw_max_tiles_err = false;
    try {
        (void)CappHost::from_mza_bytes(mza_denied.data(), mza_denied.size(), cfg);
    } catch (const std::exception& e) {
        saw_max_tiles_err = (std::string(e.what()).find("max_video_tiles") != std::string::npos);
    }
    REQUIRE(saw_max_tiles_err);

    WasmTestBuilder wb2;
    wb2.add_mezon_imports();
    uint32_t cap2_off = wb2.add_data(cap_sub);
    uint32_t denied_off = wb2.add_str("CAP_STATUS_1");
    wb2.add_bump_alloc();
    std::vector<uint8_t> m2;
    emit_send_cap_data(m2, cap2_off, static_cast<uint32_t>(cap_sub.size()));
    m2.push_back(0x0B);
    wb2.export_func("capp_mount", wb2.add_func({0x7F, 0x7F}, {}, {}, m2));
    std::vector<uint8_t> msg2;
    push_local_get(msg2, 0);
    push_i32_load8_u(msg2, 4);
    push_i32_const(msg2, 0x21);
    msg2.push_back(0x46);
    msg2.push_back(0x04);
    msg2.push_back(0x40);
    push_local_get(msg2, 0);
    push_i32_load16_u(msg2, 9);
    push_i32_const(msg2, 1);
    msg2.push_back(0x46);
    msg2.push_back(0x04);
    msg2.push_back(0x40);
    emit_log_data(msg2, 1, denied_off, 12);
    msg2.push_back(0x0B);
    msg2.push_back(0x0B);
    msg2.push_back(0x0B);
    wb2.export_func("capp_on_host_message", wb2.add_func({0x7F, 0x7F}, {}, {}, msg2));
    auto mza_cap_denied = pack_mza(m, {BundleInputFile{"dist/app.wasm", wb2.build(), false}});
    auto denied_host = CappHost::from_mza_bytes(mza_cap_denied.data(), mza_cap_denied.size(), cfg);
    bool saw_denied = false;
    for (const auto& entry : denied_host->sandbox->logs()) {
        if (entry.second == "CAP_STATUS_1") saw_denied = true;
    }
    REQUIRE(saw_denied);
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
    WasmTestBuilder wb;
    wb.add_mezon_imports();
    uint32_t off = wb.add_data(commit);
    wb.add_bump_alloc();
    std::vector<uint8_t> mb;
    emit_send_commit_data(mb, off, static_cast<uint32_t>(commit.size()));
    mb.push_back(0x0B);
    wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mb));
    wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.ffi-video";
    m.capabilities.sfu_remote_video = true;
    auto mza = pack_mza(m, {BundleInputFile{"dist/app.wasm", wb.build(), false}});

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

    WasmTestBuilder wb;
    wb.add_mezon_imports();
    uint32_t get_off = wb.add_data(cap_get);
    uint32_t set_off = wb.add_data(cap_set);
    wb.add_bump_alloc();

    std::vector<uint8_t> mb;
    emit_send_cap_data(mb, get_off, static_cast<uint32_t>(cap_get.size()));
    mb.push_back(0x0B);
    wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mb));

    // If CAP_RESULT(0x21) for req 2 returns payload "null" (first byte 'n' = 0x6E at offset 15), send cap_set
    std::vector<uint8_t> msg;
    push_local_get(msg, 0);
    push_i32_load8_u(msg, 4);
    push_i32_const(msg, 0x21);
    msg.push_back(0x46);
    msg.push_back(0x04);
    msg.push_back(0x40);
    push_local_get(msg, 0);
    push_i32_load(msg, 5);
    push_i32_const(msg, 2);
    msg.push_back(0x46);
    msg.push_back(0x04);
    msg.push_back(0x40);
    push_local_get(msg, 0);
    push_i32_load8_u(msg, 15);
    push_i32_const(msg, 'n');
    msg.push_back(0x46);
    msg.push_back(0x04);
    msg.push_back(0x40);
    emit_send_cap_data(msg, set_off, static_cast<uint32_t>(cap_set.size()));
    msg.push_back(0x0B);
    msg.push_back(0x0B);
    msg.push_back(0x0B);
    msg.push_back(0x0B);
    wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, msg));

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.ffi-kv-persist";
    auto mza = pack_mza(m, {BundleInputFile{"dist/app.wasm", wb.build(), false}});

    std::string tmp_kv = "/tmp/mezon_ffi_kv_" + std::to_string(getpid()) + ".mzkv";
    std::remove(tmp_kv.c_str());
    std::array<uint8_t, 32> dek{};
    random_bytes(dek.data(), 32);

    MzaHostHandle* h1 = mza_host_create();
    REQUIRE(mza_host_load_bundle_with_kv(
        h1, mza.data(), mza.size(), "inst1", "u1", "User", "c1", 400.0f, 600.0f, 0, nullptr,
        tmp_kv.c_str(), dek.data(), dek.size()) == 0);
    mza_host_destroy(h1);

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
    auto commit_initial = encode_commit(1, 0, {PatchOp::create_node(1, node_kind::TEXT, 0, 0)});
    auto commit_after_net = encode_commit(2, 0, {PatchOp::set_text(1, 0, "move-confirmed", 0)});

    WasmTestBuilder wb;
    wb.add_mezon_imports();
    uint32_t c1_off = wb.add_data(commit_initial);
    uint32_t c2_off = wb.add_data(commit_after_net);
    uint32_t evil_off = wb.add_data(net_evil_origin);
    uint32_t ssrf_off = wb.add_data(net_ssrf);
    uint32_t ok_off = wb.add_data(net_ok);
    wb.add_bump_alloc();

    std::vector<uint8_t> mb;
    emit_send_commit_data(mb, c1_off, static_cast<uint32_t>(commit_initial.size()));
    emit_send_cap_data(mb, evil_off, static_cast<uint32_t>(net_evil_origin.size()));
    emit_send_cap_data(mb, ssrf_off, static_cast<uint32_t>(net_ssrf.size()));
    emit_send_cap_data(mb, ok_off, static_cast<uint32_t>(net_ok.size()));
    mb.push_back(0x0B);
    wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mb));

    // When CAP_RESULT(0x21) for req 10 has status 0 -> send commit_after_net
    std::vector<uint8_t> msg;
    push_local_get(msg, 0);
    push_i32_load8_u(msg, 4);
    push_i32_const(msg, 0x21);
    msg.push_back(0x46);
    msg.push_back(0x04);
    msg.push_back(0x40);
    push_local_get(msg, 0);
    push_i32_load(msg, 5);
    push_i32_const(msg, 10);
    msg.push_back(0x46);
    msg.push_back(0x04);
    msg.push_back(0x40);
    push_local_get(msg, 0);
    push_i32_load16_u(msg, 9);
    msg.push_back(0x45);  // eqz (status == 0)
    msg.push_back(0x04);
    msg.push_back(0x40);
    emit_send_commit_data(msg, c2_off, static_cast<uint32_t>(commit_after_net.size()));
    msg.push_back(0x0B);
    msg.push_back(0x0B);
    msg.push_back(0x0B);
    msg.push_back(0x0B);
    wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, msg));

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.ffi-net";
    auto mza = pack_mza(m, {BundleInputFile{"dist/app.wasm", wb.build(), false}});

    MzaHostHandle* h = mza_host_create();
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "net-inst", "u1", "User", "c1", 400.0f, 600.0f, 0, nullptr) == 0);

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

    char* pending_ptr2 = mza_host_take_pending_net_requests_json(h);
    REQUIRE(std::string(pending_ptr2) == "[]");
    mza_host_string_free(pending_ptr2);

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

    WasmTestBuilder wb;
    wb.add_mezon_imports();
    uint32_t g_ticks = wb.add_global_i32(0, true);
    uint32_t c1_off = wb.add_data(commit1);
    uint32_t c2_off = wb.add_data(commit2);
    uint32_t c3_off = wb.add_data(commit3);
    uint32_t c4_off = wb.add_data(commit4);
    wb.add_bump_alloc();

    std::vector<uint8_t> mb;
    emit_send_commit_data(mb, c1_off, static_cast<uint32_t>(commit1.size()));
    // schedule_timer(1, 1000, 1) -> interval id 1
    push_i32_const(mb, 1); push_i32_const(mb, 1000); push_i32_const(mb, 1); push_call(mb, 4); mb.push_back(0x1A);
    // schedule_timer(2, 1500, 0) -> timeout id 2
    push_i32_const(mb, 2); push_i32_const(mb, 1500); push_i32_const(mb, 0); push_call(mb, 4); mb.push_back(0x1A);
    mb.push_back(0x0B);
    wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mb));
    wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, {0x0B}));

    std::vector<uint8_t> tb;
    push_local_get(tb, 0); push_i32_const(tb, 1); tb.push_back(0x46);
    tb.push_back(0x04); tb.push_back(0x40);
    // ticks++
    push_global_get(tb, g_ticks); push_i32_const(tb, 1); tb.push_back(0x6A); push_global_set(tb, g_ticks);
    push_global_get(tb, g_ticks); push_i32_const(tb, 1); tb.push_back(0x46);
    tb.push_back(0x04); tb.push_back(0x40);
    emit_send_commit_data(tb, c2_off, static_cast<uint32_t>(commit2.size()));
    tb.push_back(0x05);
    emit_send_commit_data(tb, c4_off, static_cast<uint32_t>(commit4.size()));
    push_i32_const(tb, 1); push_call(tb, 5);  // cancel_timer(1)
    tb.push_back(0x0B);
    tb.push_back(0x05);
    emit_send_commit_data(tb, c3_off, static_cast<uint32_t>(commit3.size()));
    tb.push_back(0x0B);
    tb.push_back(0x0B);
    wb.export_func("capp_on_timer", wb.add_func({0x7F}, {}, {}, tb));

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.ffi-timers";
    auto mza = pack_mza(m, {BundleInputFile{"dist/app.wasm", wb.build(), false}});

    MzaHostHandle* h = mza_host_create();
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "tmr-inst", "u1", "User", "c1", 400.0f, 600.0f, 0, nullptr) == 0);

    REQUIRE(mza_host_next_timer_delay_ms(h) == 1000);
    REQUIRE(mza_host_tick_timers(h, 500) == 0);
    REQUIRE(mza_host_next_timer_delay_ms(h) == 500);

    REQUIRE(mza_host_tick_timers(h, 1000) == 1);
    REQUIRE(mza_host_next_timer_delay_ms(h) == 500);

    REQUIRE(mza_host_tick_timers(h, 1500) == 1);
    REQUIRE(mza_host_next_timer_delay_ms(h) == 500);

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

    // Oversized body (> 1 MiB) CAP_CALL constructed at runtime in Wasm linear memory
    WasmTestBuilder wb;
    wb.init_pages = 32;  // 2 MiB fits in standard 32 MiB cap
    wb.add_mezon_imports();
    uint32_t c1_off = wb.add_data(commit1);
    uint32_t c2_off = wb.add_data(commit2);
    uint32_t hdr_off = wb.add_data(net_headers);
    uint32_t huge_log_off = wb.add_str("RES:51:6");
    wb.add_bump_alloc(256 * 1024);

    // Build CAP_CALL(reqId=51, cap=NET(3), method=1, payloadLen=1048600+) prefix & suffix in scratch at 256 KiB
    const std::string p_prefix = R"({"url":"https://api.example.com/up","init":{"method":"POST","body":")";
    const std::string p_suffix = R"("}})";
    const uint32_t body_xs = 1048600;
    const uint32_t pay_len = static_cast<uint32_t>(p_prefix.size()) + body_xs + static_cast<uint32_t>(p_suffix.size());
    std::vector<uint8_t> huge_hdr;
    huge_hdr.push_back(0x53); huge_hdr.push_back(0x4D); huge_hdr.push_back(0x5A); huge_hdr.push_back(0x4D);  // "MZMS"
    huge_hdr.push_back(0x20);
    // req_id = 51 LE
    huge_hdr.push_back(51); huge_hdr.push_back(0); huge_hdr.push_back(0); huge_hdr.push_back(0);
    // cap_id = 3 LE, method_id = 1 LE
    huge_hdr.push_back(3); huge_hdr.push_back(0);
    huge_hdr.push_back(1); huge_hdr.push_back(0);
    // gesture token = 0 (8 bytes)
    for (int i = 0; i < 8; ++i) huge_hdr.push_back(0);
    // payload len LE
    for (int i = 0; i < 4; ++i) huge_hdr.push_back(static_cast<uint8_t>((pay_len >> (i * 8)) & 0xFF));
    huge_hdr.insert(huge_hdr.end(), p_prefix.begin(), p_prefix.end());
    uint32_t huge_hdr_off = wb.add_data(huge_hdr);
    uint32_t huge_suf_off = wb.add_data(std::vector<uint8_t>(p_suffix.begin(), p_suffix.end()));

    // At mount: send commit1, construct huge cap call at 512 KiB using bulk-memory memory.copy/fill, send net_headers, schedule 100ms interval
    const uint32_t buf_base = 512 * 1024;
    std::vector<uint8_t> mb;
    emit_send_commit_data(mb, c1_off, static_cast<uint32_t>(commit1.size()));
    // copy header + prefix
    push_i32_const(mb, buf_base);
    push_i32_const(mb, static_cast<int32_t>(huge_hdr_off));
    push_i32_const(mb, static_cast<int32_t>(huge_hdr.size()));
    mb.insert(mb.end(), {0xFC, 0x0A, 0x00, 0x00});
    // fill 'x' body
    push_i32_const(mb, buf_base + static_cast<int32_t>(huge_hdr.size()));
    push_i32_const(mb, 'x');
    push_i32_const(mb, static_cast<int32_t>(body_xs));
    mb.insert(mb.end(), {0xFC, 0x0B, 0x00});
    // copy suffix
    push_i32_const(mb, buf_base + static_cast<int32_t>(huge_hdr.size()) + static_cast<int32_t>(body_xs));
    push_i32_const(mb, static_cast<int32_t>(huge_suf_off));
    push_i32_const(mb, static_cast<int32_t>(p_suffix.size()));
    mb.insert(mb.end(), {0xFC, 0x0A, 0x00, 0x00});
    // send huge cap call
    push_i32_const(mb, buf_base);
    push_i32_const(mb, static_cast<int32_t>(25 + pay_len));
    push_call(mb, 1);
    mb.push_back(0x1A);
    // send valid net_headers
    emit_send_cap_data(mb, hdr_off, static_cast<uint32_t>(net_headers.size()));
    // schedule interval timer 1 at 100ms
    push_i32_const(mb, 1); push_i32_const(mb, 100); push_i32_const(mb, 1); push_call(mb, 4); mb.push_back(0x1A);
    mb.push_back(0x0B);
    wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mb));

    // On CAP_RESULT: req 51 status 6 -> log "RES:51:6"; req 52 -> send commit2
    std::vector<uint8_t> msg;
    push_local_get(msg, 0); push_i32_load8_u(msg, 4); push_i32_const(msg, 0x21); msg.push_back(0x46);
    msg.push_back(0x04); msg.push_back(0x40);
    // if req 51 && status 6
    push_local_get(msg, 0); push_i32_load(msg, 5); push_i32_const(msg, 51); msg.push_back(0x46);
    msg.push_back(0x04); msg.push_back(0x40);
    push_local_get(msg, 0); push_i32_load16_u(msg, 9); push_i32_const(msg, 6); msg.push_back(0x46);
    msg.push_back(0x04); msg.push_back(0x40);
    emit_log_data(msg, 1, huge_log_off, 8);
    msg.push_back(0x0B); msg.push_back(0x0B);
    // if req 52 -> send commit2
    push_local_get(msg, 0); push_i32_load(msg, 5); push_i32_const(msg, 52); msg.push_back(0x46);
    msg.push_back(0x04); msg.push_back(0x40);
    emit_send_commit_data(msg, c2_off, static_cast<uint32_t>(commit2.size()));
    msg.push_back(0x0B);
    msg.push_back(0x0B); msg.push_back(0x0B);
    wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, msg));
    wb.export_func("capp_on_timer", wb.add_func({0x7F}, {}, {}, {0x0B}));

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.ffi-hardening";
    auto mza = pack_mza(m, {BundleInputFile{"dist/app.wasm", wb.build(), false}});

    MzaHostHandle* h = mza_host_create();
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "sec-inst", "u1", "User", "c1", 400.0f, 600.0f, 0, nullptr) == 0);

    uint64_t v_mount = mza_host_state_version(h);
    REQUIRE(v_mount >= 1);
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

    const char bad_utf8[3] = {static_cast<char>(0xFF), static_cast<char>(0xFE), '\0'};
    REQUIRE(mza_host_resolve_net_response(h, 52, cap_status::OK, bad_utf8) == -1);
    REQUIRE(mza_host_state_version(h) > v_mount);

    uint64_t v_before_dup = mza_host_state_version(h);
    REQUIRE(mza_host_resolve_net_response(h, 52, cap_status::OK, R"({"status":200,"headers":{},"body":"ok"})") == 0);
    REQUIRE(mza_host_state_version(h) == v_before_dup);
    mza_host_destroy(h);

    HostLaunchConfig cfg{};
    cfg.instance_id = "sec-direct";
    cfg.user_id = "u1";
    cfg.display_name = "User";
    cfg.channel_id = "c1";
    cfg.viewport_width = 400.0f;
    cfg.viewport_height = 600.0f;
    auto host = CappHost::from_mza_bytes(mza.data(), mza.size(), cfg);
    bool saw_huge_rejected = false;
    for (const auto& entry : host->sandbox->logs()) {
        if (entry.second == "RES:51:6") saw_huge_rejected = true;
    }
    REQUIRE(saw_huge_rejected);
}

void test_ffi_host_session_auth_and_async_refresh() {
    auto auth100 = encode_control_message(
        ControlMessage::cap_call(100, cap_id::AUTH, 2, 0, R"({"forceRefresh":true})"));
    auto auth101 = encode_control_message(
        ControlMessage::cap_call(101, cap_id::AUTH, 2, 0, R"({"forceRefresh":false})"));
    auto auth200 = encode_control_message(
        ControlMessage::cap_call(200, cap_id::AUTH, 2, 0, R"({"forceRefresh":false})"));

    auto make_auth_wasm = [&](const std::vector<uint8_t>& first_call, bool chain_101) {
        WasmTestBuilder wb;
        wb.add_mezon_imports();
        uint32_t f_off = wb.add_data(first_call);
        uint32_t c_off = wb.add_data(auth101);
        uint32_t log_ok_off = wb.add_str("AUTH_OK");
        wb.add_bump_alloc();

        std::vector<uint8_t> mb;
        emit_send_cap_data(mb, f_off, static_cast<uint32_t>(first_call.size()));
        mb.push_back(0x0B);
        wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mb));

        std::vector<uint8_t> msg;
        push_local_get(msg, 0); push_i32_load8_u(msg, 4); push_i32_const(msg, 0x21); msg.push_back(0x46);
        msg.push_back(0x04); msg.push_back(0x40);
        // Log AUTH_OK when status == 0
        push_local_get(msg, 0); push_i32_load16_u(msg, 9); msg.push_back(0x45);
        msg.push_back(0x04); msg.push_back(0x40);
        emit_log_data(msg, 1, log_ok_off, 7);
        if (chain_101) {
            push_local_get(msg, 0); push_i32_load(msg, 5); push_i32_const(msg, 100); msg.push_back(0x46);
            msg.push_back(0x04); msg.push_back(0x40);
            emit_send_cap_data(msg, c_off, static_cast<uint32_t>(auth101.size()));
            msg.push_back(0x0B);
        }
        msg.push_back(0x0B); msg.push_back(0x0B); msg.push_back(0x0B);
        wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, msg));
        return wb.build();
    };

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.authffi";
    m.capabilities.auth_audiences = {"https://chess.example.com"};
    m.capabilities.network_allowlist = {"https://chess.example.com"};
    auto mza = pack_mza(m, {BundleInputFile{"dist/app.wasm", make_auth_wasm(auth100, true), false}});

    MzaHostHandle* h = mza_host_create();
    REQUIRE(h != nullptr);
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "inst-auth", "42", "Alice", "c1", 400.0f, 600.0f, 0, nullptr) == 0);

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

    char* empty_pending = mza_host_take_pending_auth_requests_json(h);
    REQUIRE(empty_pending != nullptr);
    REQUIRE(parse_json(empty_pending).as_array().empty());
    mza_host_string_free(empty_pending);
    REQUIRE(mza_host_set_host_session_data(h, web_app_data.c_str()) == 0);
    mza_host_destroy(h);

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
    int auth_ok_count = 0;
    for (const auto& entry : host->sandbox->logs()) {
        if (entry.second == "AUTH_OK") ++auth_ok_count;
    }
    REQUIRE(auth_ok_count == 2);

    // Pre-seeding before load satisfies forceRefresh=false synchronously
    auto mza_preseed = pack_mza(m, {BundleInputFile{"dist/app.wasm", make_auth_wasm(auth200, false), false}});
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
    auto commit_btn = encode_commit(1, 0, {
        PatchOp::create_node(1, node_kind::BUTTON, 0, 0),
        PatchOp::bind_handler(1, event_kind::PRESS, 1),
    });
    auto call_sub = encode_control_message(ControlMessage::cap_call(10, cap_id::MEDIA, 10, 0, "{}"));
    auto call_no_g = encode_control_message(ControlMessage::cap_call(11, cap_id::MEDIA, 5, 0, R"({"roomKey":"match-99","audio":true,"video":false})"));
    auto call_bad_g = encode_control_message(ControlMessage::cap_call(12, cap_id::MEDIA, 5, 1, R"({"roomKey":"match-99","audio":true,"video":false})"));
    auto call_bad_key = encode_control_message(ControlMessage::cap_call(14, cap_id::MEDIA, 5, 0, R"({"roomKey":"../bad","audio":true,"video":false})"));
    auto call_ok = encode_control_message(ControlMessage::cap_call(13, cap_id::MEDIA, 5, 0, R"({"roomKey":"match-99","audio":true,"video":false})"));

    WasmTestBuilder wb;
    wb.add_mezon_imports();
    uint32_t g_step = wb.add_global_i32(0, true);
    uint32_t btn_off = wb.add_data(commit_btn);
    uint32_t sub_off = wb.add_data(call_sub);
    uint32_t nog_off = wb.add_data(call_no_g);
    uint32_t badg_off = wb.add_data(call_bad_g);
    uint32_t badk_off = wb.add_data(call_bad_key);
    uint32_t ok_off = wb.add_data(call_ok);
    uint32_t log_11 = wb.add_str("11:2");
    uint32_t log_12 = wb.add_str("12:2");
    uint32_t log_14 = wb.add_str("14:6");
    uint32_t log_13 = wb.add_str("13:0");
    wb.add_bump_alloc();

    std::vector<uint8_t> mb;
    emit_send_commit_data(mb, btn_off, static_cast<uint32_t>(commit_btn.size()));
    emit_send_cap_data(mb, sub_off, static_cast<uint32_t>(call_sub.size()));
    emit_send_cap_data(mb, nog_off, static_cast<uint32_t>(call_no_g.size()));
    emit_send_cap_data(mb, badg_off, static_cast<uint32_t>(call_bad_g.size()));
    mb.push_back(0x0B);
    wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mb));

    // Patch gesture token from UI_EVENT offset 19 (8 bytes) into CAP_CALL offset 13 before sending
    std::vector<uint8_t> msg;
    push_local_get(msg, 0); push_i32_load8_u(msg, 4); push_i32_const(msg, 0x10); msg.push_back(0x46);
    msg.push_back(0x04); msg.push_back(0x40);
    // step++
    push_global_get(msg, g_step); push_i32_const(msg, 1); msg.push_back(0x6A); push_global_set(msg, g_step);
    push_global_get(msg, g_step); push_i32_const(msg, 1); msg.push_back(0x46);
    msg.push_back(0x04); msg.push_back(0x40);
    // patch call_bad_key gesture token at badk_off+13
    push_i32_const(msg, static_cast<int32_t>(badk_off));
    push_local_get(msg, 0); push_i64_load(msg, 19);
    push_i64_store(msg, 13);
    emit_send_cap_data(msg, badk_off, static_cast<uint32_t>(call_bad_key.size()));
    msg.push_back(0x05);
    // patch call_ok gesture token at ok_off+13
    push_i32_const(msg, static_cast<int32_t>(ok_off));
    push_local_get(msg, 0); push_i64_load(msg, 19);
    push_i64_store(msg, 13);
    emit_send_cap_data(msg, ok_off, static_cast<uint32_t>(call_ok.size()));
    msg.push_back(0x0B);
    msg.push_back(0x0B);

    // Log CAP_RESULT statuses for req 11, 12, 14, 13
    auto emit_cap_check = [&](int32_t rid, int32_t st, uint32_t loff) {
        push_local_get(msg, 0); push_i32_load(msg, 5); push_i32_const(msg, rid); msg.push_back(0x46);
        msg.push_back(0x04); msg.push_back(0x40);
        push_local_get(msg, 0); push_i32_load16_u(msg, 9); push_i32_const(msg, st); msg.push_back(0x46);
        msg.push_back(0x04); msg.push_back(0x40);
        emit_log_data(msg, 1, loff, 4);
        msg.push_back(0x0B); msg.push_back(0x0B);
    };
    push_local_get(msg, 0); push_i32_load8_u(msg, 4); push_i32_const(msg, 0x21); msg.push_back(0x46);
    msg.push_back(0x04); msg.push_back(0x40);
    emit_cap_check(11, 2, log_11);
    emit_cap_check(12, 2, log_12);
    emit_cap_check(14, 6, log_14);
    emit_cap_check(13, 0, log_13);
    msg.push_back(0x0B);
    msg.push_back(0x0B);
    wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, msg));

    CappManifest m = make_sample_manifest();
    m.id = "ai.mezon.voiceffi";
    m.capabilities.sfu_voice_room = true;
    auto mza = pack_mza(m, {BundleInputFile{"dist/app.wasm", wb.build(), false}});

    MzaHostHandle* h = mza_host_create();
    REQUIRE(h != nullptr);
    REQUIRE(mza_host_load_bundle(h, mza.data(), mza.size(), "inst-voice", "42", "Alice", "c1", 400.0f, 600.0f, 0, nullptr) == 0);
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
    bool s11 = false, s12 = false, s14 = false, s13 = false;
    for (const auto& entry : host->sandbox->logs()) {
        if (entry.second == "11:2") s11 = true;
        if (entry.second == "12:2") s12 = true;
        if (entry.second == "14:6") s14 = true;
        if (entry.second == "13:0") s13 = true;
    }
    REQUIRE(s11 && s12 && s14 && s13);
}

void test_p0_p1_p2_native_regressions() {
    auto m = make_sample_manifest();
    auto raw_mza = pack_mza(m, {BundleInputFile{"dist/app.wasm", make_noop_app_wasm(), false}});
    size_t manifest_len = static_cast<size_t>(raw_mza[24]) | (static_cast<size_t>(raw_mza[25]) << 8) |
                          (static_cast<size_t>(raw_mza[26]) << 16) | (static_cast<size_t>(raw_mza[27]) << 24);
    size_t toc_off = 24 + 4 + manifest_len;
    size_t entry_off = toc_off + 4;
    uint16_t plen = static_cast<uint16_t>(raw_mza[entry_off]) | (static_cast<uint16_t>(raw_mza[entry_off + 1]) << 8);
    size_t chunk_off_pos = entry_off + 2 + plen;
    uint64_t bad_off = raw_mza.size() - 100;
    for (int i = 0; i < 8; ++i) raw_mza[chunk_off_pos + i] = static_cast<uint8_t>((bad_off >> (i * 8)) & 0xFF);
    require_throws([&]() { (void)open_mza(raw_mza.data(), raw_mza.size()); }, "trailer chunk underflow");

    std::vector<uint8_t> bad_wasm_mem{
        0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00,
        0x05, 0x04, 0x01, 0x01, 0x02, 0x01,
    };
    auto we = WasmComputeEngine::new_lazy(bad_wasm_mem, 1024 * 1024, 10000);
    bool threw_bad_mem = false;
    try {
        (void)we.invoke("fn", {});
    } catch (const WasmError&) {
        threw_bad_mem = true;
    }
    REQUIRE(threw_bad_mem);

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

    REQUIRE(is_blocked_ip("64:ff9b::10.0.0.1"));
    REQUIRE(is_blocked_ip("2002:7f00:0001::"));
    REQUIRE(is_blocked_ip("fec0::1"));

    std::string tmp_kv = "/tmp/mezon_kv_aad_" + std::to_string(getpid()) + ".mzkv";
    std::remove(tmp_kv.c_str());
    std::array<uint8_t, 32> dek{};
    random_bytes(dek.data(), 32);
    {
        auto kv = EncryptedKvStore::open_file(tmp_kv, dek, 128, std::string("app") + '\0' + "user");
        require_throws([&]() { kv.set(std::string(200, 'k'), "v"); }, "kv key quota");
    }
    std::remove(tmp_kv.c_str());

    CappManifest mp = make_sample_manifest();
    mp.id = "ai.mezon.paymentsffi";
    mp.capabilities.payments = true;
    mp.capabilities.chat_card_post = true;
    auto c_btn = encode_commit(1, 0, {
        PatchOp::create_node(1, node_kind::BUTTON, 0, 0),
        PatchOp::bind_handler(1, event_kind::PRESS, 1),
    });
    auto auth_jwt_call = encode_control_message(
        ControlMessage::cap_call(77, cap_id::AUTH, 1, 0, R"({"audience":"https://api.example.com"})"));
    auto pay_call = encode_control_message(
        ControlMessage::cap_call(88, cap_id::PAYMENTS, 2, 0, R"({"productId":"pro","amountMinor":499,"idempotencyKey":"idem-1","kind":"digital_good"})"));

    WasmTestBuilder wb;
    wb.add_mezon_imports();
    uint32_t btn_off = wb.add_data(c_btn);
    uint32_t jwt_off = wb.add_data(auth_jwt_call);
    uint32_t pay_off = wb.add_data(pay_call);
    wb.add_bump_alloc();

    std::vector<uint8_t> mb;
    emit_send_commit_data(mb, btn_off, static_cast<uint32_t>(c_btn.size()));
    emit_send_cap_data(mb, jwt_off, static_cast<uint32_t>(auth_jwt_call.size()));
    mb.push_back(0x0B);
    wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mb));

    std::vector<uint8_t> msg;
    push_local_get(msg, 0); push_i32_load8_u(msg, 4); push_i32_const(msg, 0x10); msg.push_back(0x46);
    msg.push_back(0x04); msg.push_back(0x40);
    push_i32_const(msg, static_cast<int32_t>(pay_off));
    push_local_get(msg, 0); push_i64_load(msg, 19);
    push_i64_store(msg, 13);
    emit_send_cap_data(msg, pay_off, static_cast<uint32_t>(pay_call.size()));
    msg.push_back(0x0B);
    msg.push_back(0x0B);
    wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, msg));

    auto mza_p = pack_mza(mp, {BundleInputFile{mp.entry, wb.build(), false}});
    MzaHostHandle* hp = mza_host_create();
    REQUIRE(mza_host_set_platform(hp, 1) == 0);  // iOS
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

void test_security_audit_hardening() {
    auto push_uleb = [](std::vector<uint8_t>& out, uint32_t v) {
        do {
            uint8_t b = static_cast<uint8_t>(v & 0x7Fu);
            v >>= 7;
            if (v != 0) b |= 0x80u;
            out.push_back(b);
        } while (v != 0);
    };
    auto append_section = [&](std::vector<uint8_t>& mod, uint8_t sec_id, const std::vector<uint8_t>& body) {
        mod.push_back(sec_id);
        push_uleb(mod, static_cast<uint32_t>(body.size()));
        mod.insert(mod.end(), body.begin(), body.end());
    };
    auto base_header = []() {
        return std::vector<uint8_t>{0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00};
    };

    // 1. Section 4 oversized table (init=70000 > 65536) rejected
    {
        auto mod = base_header();
        std::vector<uint8_t> tbl = {0x01, 0x70, 0x00};
        push_uleb(tbl, 70000);
        append_section(mod, 4, tbl);
        require_throws([&]() {
            validate_wasm_module_limits(mod.data(), mod.size(), DEFAULT_WASM_MAX_BYTES, 256);
        }, "oversized wasm table init");
    }
    // 2. Section 4 table64 / unsupported flag rejected
    {
        auto mod = base_header();
        std::vector<uint8_t> tbl = {0x01, 0x70, 0x04, 0x01};
        append_section(mod, 4, tbl);
        require_throws([&]() {
            validate_wasm_module_limits(mod.data(), mod.size(), DEFAULT_WASM_MAX_BYTES, 256);
        }, "table64 flag rejected");
    }
    // 3. Section 2 imported table rejected
    {
        auto mod = base_header();
        std::vector<uint8_t> imp = {0x01, 0x05, 'm', 'e', 'z', 'o', 'n', 0x01, 't', 0x01, 0x70, 0x00, 0x01};
        append_section(mod, 2, imp);
        require_throws([&]() {
            validate_wasm_module_limits(mod.data(), mod.size(), DEFAULT_WASM_MAX_BYTES, 256);
        }, "imported table rejected");
    }
    // 4. Valid small table accepted
    {
        auto mod = base_header();
        std::vector<uint8_t> tbl = {0x01, 0x70, 0x01, 0x02, 0x10};
        append_section(mod, 4, tbl);
        validate_wasm_module_limits(mod.data(), mod.size(), DEFAULT_WASM_MAX_BYTES, 256);
    }

    // 5. Zstd frame requiring windowLog=25 (> 23 = 8 MiB) rejected
    {
        std::vector<uint8_t> big_payload(2048, 'A');
        ZSTD_CCtx* cctx = ZSTD_createCCtx();
        REQUIRE(cctx != nullptr);
        REQUIRE(!ZSTD_isError(ZSTD_CCtx_setParameter(cctx, ZSTD_c_windowLog, 25)));
        std::vector<uint8_t> comp(ZSTD_compressBound(big_payload.size()));
        size_t clen = ZSTD_compress2(cctx, comp.data(), comp.size(), big_payload.data(), big_payload.size());
        ZSTD_freeCCtx(cctx);
        REQUIRE(!ZSTD_isError(clen));
        comp.resize(clen);
        // Verify the compressed frame header actually declares windowLog >= 24 (not shrunk by libzstd for tiny input):
        // Construct a minimal synthetic Zstd frame header declaring windowLog=25 (byte 5 = (25 - 10) << 3 = 0x78)
        std::vector<uint8_t> synth_frame = {0x28, 0xB5, 0x2F, 0xFD, 0x00, 0x78, 0x01, 0x00, 0x00};
        CappManifest mz;
        mz.id = "ai.mezon.zstd-sec";
        mz.version = "1.0.0";
        mz.version_code = 1;
        mz.sdk_api_version = 1;
        mz.min_host_version = "1.0.0";
        mz.ui_mode = UiMode::Retained;
        mz.entry = "dist/app.wasm";
        mz.requested_tier = ResourceTier::Standard;
        std::vector<uint8_t> dummy_wasm = base_header();
        auto raw_mza = pack_mza(mz, {BundleInputFile{"dist/app.wasm", dummy_wasm, false}});
        // Build a bundle whose compressed chunk is synth_frame (windowLog=25) via manual header/TOC patching
        auto raw_zstd_mza = pack_mza(mz, {BundleInputFile{"dist/app.wasm", big_payload, true}});
        // Patch the 1-byte Window_Descriptor in the Zstd frame inside raw_zstd_mza
        std::vector<uint8_t> patched_mza = raw_zstd_mza;
        bool patched_hdr = false;
        for (size_t i = 0; i + 6 < patched_mza.size() - MZA_TRAILER_SIZE; ++i) {
            if (patched_mza[i] == 0x28 && patched_mza[i + 1] == 0xB5 &&
                patched_mza[i + 2] == 0x2F && patched_mza[i + 3] == 0xFD) {
                patched_mza[i + 4] = 0x00;  // single_segment=0, fcs_flag=0, dict=0 -> window descriptor at i+5
                patched_mza[i + 5] = 0x78;  // windowLog=25 (32 MiB > 8 MiB max)
                patched_hdr = true;
                break;
            }
        }
        REQUIRE(patched_hdr);
        OpenMzaOptions open_opts;
        open_opts.require_developer_sig = false;
        open_opts.require_registry_sig = false;
        auto reader = open_mza(patched_mza.data(), patched_mza.size(), open_opts);
        require_throws([&]() { (void)reader.read_file("dist/app.wasm"); }, "zstd windowLog>23 rejected");
    }

    // 6. WasmComputeEngine rejects overlapping alloc buffers (alloc always returns same ptr 1024)
    {
        WasmTestBuilder wb;
        wb.init_pages = 2;
        wb.max_pages = 2;
        std::vector<uint8_t> alloc_body;
        push_i32_const(alloc_body, 1024);
        alloc_body.push_back(0x0B);
        wb.export_func("alloc", wb.add_func({0x7F}, {0x7F}, {}, alloc_body));
        std::vector<uint8_t> fn_body;
        push_i32_const(fn_body, 0);
        fn_body.push_back(0x0B);
        wb.export_func("noop", wb.add_func({0x7F, 0x7F, 0x7F, 0x7F}, {0x7F}, {}, fn_body));
        WasmComputeEngine eng(wb.build(), DEFAULT_WASM_MAX_BYTES, DEFAULT_WASM_FUEL);
        const uint8_t sample[4] = {1, 2, 3, 4};
        require_throws([&]() { (void)eng.invoke("noop", sample, sizeof(sample)); }, "overlapping compute alloc");
    }

    // 7. openDeepLink requires gesture token and blocks javascript: and recursive install routes,
    //    and subscribeAudioMeter fails closed on PermissionStatus::Prompt until audio is granted.
    {
        auto commit_btn = encode_commit(1, 0, {
            PatchOp::create_node(1, node_kind::BUTTON, 0, 0),
            PatchOp::bind_handler(1, event_kind::PRESS, 1),
        });
        auto call_dl_no_g = encode_control_message(ControlMessage::cap_call(
            30, cap_id::CHAT, 4, 0, R"({"target":"https://example.com"})"));
        auto call_dl_js = encode_control_message(ControlMessage::cap_call(
            31, cap_id::CHAT, 4, 0, R"__({"target":"javascript:alert(1)"})__"));
        auto call_dl_install = encode_control_message(ControlMessage::cap_call(
            32, cap_id::CHAT, 4, 0, R"({"target":"mezon://capp/install?url=https://evil.example/a.mza"})"));
        auto call_dl_ok = encode_control_message(ControlMessage::cap_call(
            33, cap_id::CHAT, 4, 0, R"({"target":"https://example.com/docs"})"));
        auto call_meter = encode_control_message(ControlMessage::cap_call(
            34, cap_id::MEDIA, 1, 0, "{}"));

        WasmTestBuilder wb;
        wb.add_mezon_imports();
        uint32_t btn_off = wb.add_data(commit_btn);
        uint32_t meter_off = wb.add_data(call_meter);
        uint32_t dl_nog_off = wb.add_data(call_dl_no_g);
        uint32_t dl_js_off = wb.add_data(call_dl_js);
        uint32_t dl_inst_off = wb.add_data(call_dl_install);
        uint32_t dl_ok_off = wb.add_data(call_dl_ok);
        uint32_t g_step = wb.add_global_i32(0, true);
        uint32_t log_30 = wb.add_str("30:2");
        uint32_t log_31 = wb.add_str("31:6");
        uint32_t log_32 = wb.add_str("32:6");
        uint32_t log_33 = wb.add_str("33:0");
        uint32_t log_34_den = wb.add_str("34:1");
        uint32_t log_34_ok = wb.add_str("34:0");
        wb.add_bump_alloc();

        std::vector<uint8_t> mb;
        emit_send_commit_data(mb, btn_off, static_cast<uint32_t>(commit_btn.size()));
        emit_send_cap_data(mb, meter_off, static_cast<uint32_t>(call_meter.size()));
        emit_send_cap_data(mb, dl_nog_off, static_cast<uint32_t>(call_dl_no_g.size()));
        mb.push_back(0x0B);
        wb.export_func("capp_mount", wb.add_func({0x7F, 0x7F}, {}, {}, mb));

        std::vector<uint8_t> msg;
        push_local_get(msg, 0); push_i32_load8_u(msg, 4); push_i32_const(msg, 0x10); msg.push_back(0x46);
        msg.push_back(0x04); msg.push_back(0x40);
        push_global_get(msg, g_step); push_i32_const(msg, 1); msg.push_back(0x6A); push_global_set(msg, g_step);
        auto dispatch_with_gesture = [&](uint32_t step_val, uint32_t off, uint32_t len) {
            push_global_get(msg, g_step); push_i32_const(msg, static_cast<int32_t>(step_val)); msg.push_back(0x46);
            msg.push_back(0x04); msg.push_back(0x40);
            push_i32_const(msg, static_cast<int32_t>(off));
            push_local_get(msg, 0); push_i64_load(msg, 19);
            push_i64_store(msg, 13);
            emit_send_cap_data(msg, off, len);
            msg.push_back(0x0B);
        };
        dispatch_with_gesture(1, dl_js_off, static_cast<uint32_t>(call_dl_js.size()));
        dispatch_with_gesture(2, dl_inst_off, static_cast<uint32_t>(call_dl_install.size()));
        dispatch_with_gesture(3, dl_ok_off, static_cast<uint32_t>(call_dl_ok.size()));
        push_global_get(msg, g_step); push_i32_const(msg, 4); msg.push_back(0x46);
        msg.push_back(0x04); msg.push_back(0x40);
        emit_send_cap_data(msg, meter_off, static_cast<uint32_t>(call_meter.size()));
        msg.push_back(0x0B);
        msg.push_back(0x0B);

        auto emit_cap_check = [&](int32_t rid, int32_t st, uint32_t loff) {
            push_local_get(msg, 0); push_i32_load(msg, 5); push_i32_const(msg, rid); msg.push_back(0x46);
            msg.push_back(0x04); msg.push_back(0x40);
            push_local_get(msg, 0); push_i32_load16_u(msg, 9); push_i32_const(msg, st); msg.push_back(0x46);
            msg.push_back(0x04); msg.push_back(0x40);
            emit_log_data(msg, 1, loff, 4);
            msg.push_back(0x0B); msg.push_back(0x0B);
        };
        push_local_get(msg, 0); push_i32_load8_u(msg, 4); push_i32_const(msg, 0x21); msg.push_back(0x46);
        msg.push_back(0x04); msg.push_back(0x40);
        emit_cap_check(30, 2, log_30);
        emit_cap_check(31, 6, log_31);
        emit_cap_check(32, 6, log_32);
        emit_cap_check(33, 0, log_33);
        emit_cap_check(34, 1, log_34_den);
        emit_cap_check(34, 0, log_34_ok);
        msg.push_back(0x0B);
        msg.push_back(0x0B);
        wb.export_func("capp_on_host_message", wb.add_func({0x7F, 0x7F}, {}, {}, msg));

        CappManifest sm;
        sm.id = "ai.mezon.sec-dl-meter";
        sm.version = "1.0.0";
        sm.version_code = 1;
        sm.sdk_api_version = 1;
        sm.min_host_version = "1.0.0";
        sm.ui_mode = UiMode::Retained;
        sm.entry = "dist/app.wasm";
        sm.requested_tier = ResourceTier::Standard;
        sm.capabilities.sfu_audio_meter = true;
        sm.capabilities.audio = true;
        auto mza_s = pack_mza(sm, {BundleInputFile{sm.entry, wb.build(), false}});
        HostLaunchConfig cfg;
        cfg.instance_id = "sec-dl-meter";
        cfg.user_id = "u1";
        cfg.display_name = "U";
        cfg.channel_id = "c1";
        cfg.require_developer_sig = false;
        cfg.require_registry_sig = false;
        auto host = CappHost::from_mza_bytes(mza_s.data(), mza_s.size(), cfg);
        host->press_button(1);
        host->press_button(1);
        host->press_button(1);
        host->permissions.set_grant(PermissionScope::Audio, true, PermissionGrantMode::Always);
        host->press_button(1);
        auto logs = host->sandbox->logs();
        auto has_log = [&](const std::string& target) {
            for (const auto& kv : logs) {
                if (kv.second == target) return true;
            }
            return false;
        };
        REQUIRE(has_log("30:2"));
        REQUIRE(has_log("31:6"));
        REQUIRE(has_log("32:6"));
        REQUIRE(has_log("33:0"));
        REQUIRE(has_log("34:1"));
        REQUIRE(has_log("34:0"));
    }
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
        {"wasm_sandbox_timeout_memory_and_import_isolation", test_wasm_sandbox_timeout_memory_and_import_isolation},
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
        {"permissions_and_wallet_policy_guards", test_permissions_and_wallet_policy_guards},
        {"ffi_permissions_and_wallet_lifecycle", test_ffi_permissions_and_wallet_lifecycle},
        {"security_audit_hardening", test_security_audit_hardening},
    };

    std::cout << "WAMR engine mode: " << mza_host_wasm_engine_mode() << "\n";
    int passed = 0;
    for (const auto& tc : cases) {
        tc.fn();
        std::cout << "[PASS] " << tc.name << "\n";
        ++passed;
    }
    std::cout << passed << " / " << (sizeof(cases) / sizeof(cases[0])) << " native tests passed.\n";
    return 0;
}
