#include "bundle.hpp"
#include "wire.hpp"

#include <zstd.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <memory>
#include <unordered_set>

namespace mezon::capp {

namespace {

uint16_t read_u16_le(const uint8_t* p) {
    return static_cast<uint16_t>(p[0]) | (static_cast<uint16_t>(p[1]) << 8);
}

uint32_t read_u32_le(const uint8_t* p) {
    return static_cast<uint32_t>(p[0]) |
           (static_cast<uint32_t>(p[1]) << 8) |
           (static_cast<uint32_t>(p[2]) << 16) |
           (static_cast<uint32_t>(p[3]) << 24);
}

uint64_t read_u64_le(const uint8_t* p) {
    uint64_t v = 0;
    for (int i = 0; i < 8; ++i) v |= static_cast<uint64_t>(p[i]) << (i * 8);
    return v;
}

void push_u16_le(std::vector<uint8_t>& out, uint16_t v) {
    out.push_back(static_cast<uint8_t>(v & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
}

void push_u32_le(std::vector<uint8_t>& out, uint32_t v) {
    out.push_back(static_cast<uint8_t>(v & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 16) & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 24) & 0xFF));
}

void push_u64_le(std::vector<uint8_t>& out, uint64_t v) {
    for (int i = 0; i < 8; ++i) out.push_back(static_cast<uint8_t>((v >> (i * 8)) & 0xFF));
}

std::vector<std::string> get_str_array(const JsonValue* v, const char* field) {
    if (!v) return {};
    if (!v->is_array()) throw BundleError(std::string("Expected array for ") + field);
    std::vector<std::string> out;
    for (const auto& item : v->as_array()) {
        if (!item.is_string()) throw BundleError(std::string("Expected string element in ") + field);
        out.push_back(item.as_string());
    }
    return out;
}

struct ZstdDStreamDeleter {
    void operator()(ZSTD_DStream* d) const {
        if (d) ZSTD_freeDStream(d);
    }
};

}  // namespace

std::string canonicalize_bundle_path(std::string_view raw) {
    if (raw.empty()) throw BundleError("Empty bundle path");
    for (unsigned char b : raw) {
        if (b == 0 || b < 0x20 || b == 0x7F) {
            throw BundleError("Control/NUL character in path");
        }
    }
    if (raw.front() == '/' || raw.find('\\') != std::string_view::npos ||
        raw.find("//") != std::string_view::npos) {
        throw BundleError("Illegal path format: " + std::string(raw));
    }
    std::string out;
    size_t start = 0;
    while (start <= raw.size()) {
        size_t slash = raw.find('/', start);
        std::string_view seg = (slash == std::string_view::npos)
            ? raw.substr(start)
            : raw.substr(start, slash - start);
        if (seg.empty() || seg == "." || seg == "..") {
            throw BundleError("Illegal segment in bundle path: " + std::string(raw));
        }
        if (!out.empty()) out.push_back('/');
        out.append(seg);
        if (slash == std::string_view::npos) break;
        start = slash + 1;
    }
    return out;
}

void validate_manifest(CappManifest& m) {
    auto is_semver = [](const std::string& v) {
        if (v.empty()) return false;
        size_t dash = v.find('-');
        std::string_view core = (dash == std::string::npos) ? std::string_view(v) : std::string_view(v).substr(0, dash);
        if (core.empty()) return false;
        size_t dot1 = core.find('.');
        if (dot1 == std::string_view::npos) return false;
        size_t dot2 = core.find('.', dot1 + 1);
        if (dot2 == std::string_view::npos) return false;
        if (core.find('.', dot2 + 1) != std::string_view::npos) return false;
        auto all_digits = [](std::string_view p) {
            if (p.empty()) return false;
            if (p.size() > 1 && p.front() == '0') return false;
            for (unsigned char c : p) {
                if (c < '0' || c > '9') return false;
            }
            return true;
        };
        return all_digits(core.substr(0, dot1)) &&
               all_digits(core.substr(dot1 + 1, dot2 - dot1 - 1)) &&
               all_digits(core.substr(dot2 + 1));
    };

    // Reverse-DNS id matching /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/
    size_t part_count = 0;
    {
        if (m.id.empty() || m.id.size() > 128) {
            throw BundleError("Invalid reverse-DNS id length: " + m.id);
        }
        size_t pos = 0;
        while (true) {
            size_t dot = m.id.find('.', pos);
            std::string_view seg = (dot == std::string::npos)
                ? std::string_view(m.id).substr(pos)
                : std::string_view(m.id).substr(pos, dot - pos);
            if (seg.empty()) {
                throw BundleError("Invalid reverse-DNS id: " + m.id);
            }
            if (part_count == 0 && (seg.front() < 'a' || seg.front() > 'z')) {
                throw BundleError("Invalid reverse-DNS id prefix: " + m.id);
            }
            for (unsigned char c : seg) {
                bool ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
                if (!ok) {
                    throw BundleError("Illegal character in reverse-DNS id: " + m.id);
                }
            }
            ++part_count;
            if (dot == std::string::npos) break;
            pos = dot + 1;
        }
    }
    if (part_count < 2) throw BundleError("Invalid reverse-DNS id: " + m.id);
    if (!is_semver(m.version)) throw BundleError("Invalid SemVer version: " + m.version);
    if (m.version_code < 1) throw BundleError("version_code must be >= 1");
    if (m.sdk_api_version < 1) throw BundleError("sdk_api_version must be >= 1");
    if (!is_semver(m.min_host_version)) throw BundleError("Invalid min_host_version: " + m.min_host_version);
    m.entry = canonicalize_bundle_path(m.entry);
    if (m.ui_mode == UiMode::Retained &&
        (m.entry.size() < 5 || m.entry.compare(m.entry.size() - 5, 5, ".wasm") != 0)) {
        throw BundleError("Retained ui_mode requires a .wasm entry: " + m.entry);
    }
    if (!std::isfinite(m.capabilities.kv_local_quota_mb) || m.capabilities.kv_local_quota_mb < 0.0) {
        throw BundleError("kv_local_quota_mb must be >= 0");
    }
    auto check_origin_syntax = [](const std::string& origin, const char* field, bool allow_wss) {
        bool is_https = origin.rfind("https://", 0) == 0;
        bool is_wss = allow_wss && origin.rfind("wss://", 0) == 0;
        if (!is_https && !is_wss) {
            throw BundleError(std::string("Invalid ") + field + " origin: " + origin);
        }
        std::string_view rest = std::string_view(origin).substr(is_https ? 8 : 6);
        size_t slash = rest.find_first_of("/?#");
        std::string_view authority = (slash == std::string_view::npos) ? rest : rest.substr(0, slash);
        if (authority.empty() || authority.find('@') != std::string_view::npos) {
            throw BundleError(std::string("Malformed authority in ") + field + ": " + origin);
        }
    };
    for (const auto& origin : m.capabilities.network_allowlist) {
        check_origin_syntax(origin, "network_allowlist", true);
    }
    for (const auto& origin : m.capabilities.image_proxy_allowlist) {
        check_origin_syntax(origin, "image_proxy_allowlist", false);
    }
    if (m.assets.has_value()) {
        if (m.assets->icon.has_value()) {
            m.assets->icon = canonicalize_bundle_path(*m.assets->icon);
        }
        if (m.assets->preload.has_value()) {
            for (auto& p : *m.assets->preload) {
                p = canonicalize_bundle_path(p);
            }
        }
    }
    if (m.integrity.has_value()) {
        if (m.integrity->hash_algorithm != "sha256") {
            throw BundleError("integrity.hash_algorithm must be sha256");
        }
        if (m.integrity->wasm_compute.has_value()) {
            m.integrity->wasm_compute = canonicalize_bundle_path(*m.integrity->wasm_compute);
        }
    }
}

EffectiveHostBudgets clamp_host_budgets(const CappManifest& m) {
    TierCeilings c = (m.requested_tier == ResourceTier::Elevated) ? ELEVATED_CEILINGS : STANDARD_CEILINGS;
    double clamped_mb = std::max(0.0, std::min(m.capabilities.kv_local_quota_mb, static_cast<double>(c.max_kv_mb)));
    size_t quota_bytes = static_cast<size_t>(clamped_mb * 1024.0 * 1024.0);
    return EffectiveHostBudgets{c, quota_bytes};
}

CappManifest manifest_from_json(const JsonValue& v) {
    if (!v.is_object()) throw BundleError("Manifest JSON must be object");
    auto req_str = [&](const char* k) -> std::string {
        const auto* f = v.get(k);
        if (!f || !f->is_string()) throw BundleError(std::string("Missing string manifest.") + k);
        return f->as_string();
    };
    CappManifest m;
    m.id = req_str("id");
    m.version = req_str("version");
    const auto* vc = v.get("version_code");
    if (!vc || !vc->is_number()) throw BundleError("Missing version_code");
    m.version_code = vc->as_u64();
    const auto* api = v.get("sdk_api_version");
    if (!api || !api->is_number()) throw BundleError("Missing sdk_api_version");
    m.sdk_api_version = static_cast<uint32_t>(api->as_u64());
    m.min_host_version = req_str("min_host_version");

    std::string um = req_str("ui_mode");
    if (um == "retained") m.ui_mode = UiMode::Retained;
    else if (um == "webview") m.ui_mode = UiMode::Webview;
    else throw BundleError("Invalid ui_mode: " + um);

    m.entry = req_str("entry");
    std::string tier = req_str("requested_tier");
    if (tier == "standard") m.requested_tier = ResourceTier::Standard;
    else if (tier == "elevated") m.requested_tier = ResourceTier::Elevated;
    else throw BundleError("Invalid requested_tier: " + tier);

    const auto* caps = v.get("capabilities");
    if (!caps || !caps->is_object()) throw BundleError("Missing manifest.capabilities");
    if (const auto* q = caps->get("kv_local_quota_mb")) {
        m.capabilities.kv_local_quota_mb = q->as_double();
    }
    m.capabilities.auth_audiences = get_str_array(caps->get("auth_audiences"), "auth_audiences");
    m.capabilities.network_allowlist = get_str_array(caps->get("network_allowlist"), "network_allowlist");
    m.capabilities.image_proxy_allowlist = get_str_array(caps->get("image_proxy_allowlist"), "image_proxy_allowlist");
    if (const auto* b = caps->get("chat_card_post")) m.capabilities.chat_card_post = b->as_bool();
    if (const auto* b = caps->get("sfu_audio_meter")) m.capabilities.sfu_audio_meter = b->as_bool();
    if (const auto* b = caps->get("sfu_remote_video")) m.capabilities.sfu_remote_video = b->as_bool();
    if (const auto* b = caps->get("sfu_voice_room")) m.capabilities.sfu_voice_room = b->as_bool();
    if (const auto* b = caps->get("payments")) m.capabilities.payments = b->as_bool();
    if (const auto* b = caps->get("camera")) {
        if (!b->is_bool()) throw BundleError("capabilities.camera must be boolean");
        m.capabilities.camera = b->as_bool();
    }
    if (const auto* b = caps->get("audio")) {
        if (!b->is_bool()) throw BundleError("capabilities.audio must be boolean");
        m.capabilities.audio = b->as_bool();
    }
    if (const auto* b = caps->get("wallet_send_token")) {
        if (!b->is_bool()) throw BundleError("capabilities.wallet_send_token must be boolean");
        m.capabilities.wallet_send_token = b->as_bool();
    }

    if (const auto* assets = v.get("assets"); assets && !assets->is_null()) {
        if (!assets->is_object()) throw BundleError("manifest.assets must be object");
        ManifestAssets ma;
        if (const auto* ic = assets->get("icon"); ic && ic->is_string()) {
            ma.icon = ic->as_string();
        }
        if (const auto* pl = assets->get("preload"); pl && !pl->is_null()) {
            ma.preload = get_str_array(pl, "preload");
        }
        m.assets = std::move(ma);
    }

    if (const auto* integ = v.get("integrity"); integ && !integ->is_null()) {
        if (!integ->is_object()) throw BundleError("manifest.integrity must be object");
        ManifestIntegrity mi;
        const auto* alg = integ->get("hash_algorithm");
        if (!alg || !alg->is_string()) throw BundleError("Missing integrity.hash_algorithm");
        mi.hash_algorithm = alg->as_string();
        if (const auto* wc = integ->get("wasm_compute"); wc && wc->is_string()) {
            mi.wasm_compute = wc->as_string();
        }
        m.integrity = std::move(mi);
    }

    if (const auto* wv = v.get("webview"); wv && !wv->is_null()) {
        if (!wv->is_object()) throw BundleError("manifest.webview must be object");
        ManifestWebView mw;
        if (const auto* pr = wv->get("presentation"); pr && pr->is_string()) {
            if (pr->as_string() == "stage") mw.presentation = WebViewPresentation::Stage;
            else if (pr->as_string() == "modal") mw.presentation = WebViewPresentation::Modal;
            else throw BundleError("Invalid webview.presentation");
        }
        if (const auto* g = wv->get("webgl")) mw.webgl = g->as_bool();
        if (const auto* g = wv->get("webgpu")) mw.webgpu = g->as_bool();
        if (const auto* ar = wv->get("preferred_aspect_ratio"); ar && ar->is_string()) {
            mw.preferred_aspect_ratio = ar->as_string();
        }
        m.webview = std::move(mw);
    }
    return m;
}

JsonValue manifest_to_json(const CappManifest& m) {
    JsonValue obj = JsonValue::object();
    obj.set("id", JsonValue(m.id));
    obj.set("version", JsonValue(m.version));
    obj.set("version_code", JsonValue(m.version_code));
    obj.set("sdk_api_version", JsonValue(m.sdk_api_version));
    obj.set("min_host_version", JsonValue(m.min_host_version));
    obj.set("ui_mode", JsonValue(m.ui_mode == UiMode::Webview ? "webview" : "retained"));
    obj.set("entry", JsonValue(m.entry));
    obj.set("requested_tier", JsonValue(m.requested_tier == ResourceTier::Elevated ? "elevated" : "standard"));

    JsonValue caps = JsonValue::object();
    caps.set("kv_local_quota_mb", JsonValue(m.capabilities.kv_local_quota_mb));
    auto to_arr = [](const std::vector<std::string>& v) {
        JsonValue a = JsonValue::array();
        for (const auto& s : v) a.push_back(JsonValue(s));
        return a;
    };
    caps.set("auth_audiences", to_arr(m.capabilities.auth_audiences));
    caps.set("network_allowlist", to_arr(m.capabilities.network_allowlist));
    caps.set("image_proxy_allowlist", to_arr(m.capabilities.image_proxy_allowlist));
    caps.set("chat_card_post", JsonValue(m.capabilities.chat_card_post));
    caps.set("sfu_audio_meter", JsonValue(m.capabilities.sfu_audio_meter));
    caps.set("sfu_remote_video", JsonValue(m.capabilities.sfu_remote_video));
    caps.set("sfu_voice_room", JsonValue(m.capabilities.sfu_voice_room));
    caps.set("payments", JsonValue(m.capabilities.payments));
    caps.set("camera", JsonValue(m.capabilities.camera));
    caps.set("audio", JsonValue(m.capabilities.audio));
    caps.set("wallet_send_token", JsonValue(m.capabilities.wallet_send_token));
    obj.set("capabilities", std::move(caps));

    if (m.assets.has_value()) {
        JsonValue a = JsonValue::object();
        if (m.assets->icon.has_value()) a.set("icon", JsonValue(*m.assets->icon));
        if (m.assets->preload.has_value()) a.set("preload", to_arr(*m.assets->preload));
        obj.set("assets", std::move(a));
    }
    if (m.integrity.has_value()) {
        JsonValue i = JsonValue::object();
        i.set("hash_algorithm", JsonValue(m.integrity->hash_algorithm));
        i.set("wasm_compute", m.integrity->wasm_compute.has_value()
                                    ? JsonValue(*m.integrity->wasm_compute)
                                    : JsonValue::null());
        obj.set("integrity", std::move(i));
    }
    if (m.webview.has_value()) {
        JsonValue w = JsonValue::object();
        w.set("presentation", JsonValue(m.webview->presentation == WebViewPresentation::Modal ? "modal" : "stage"));
        w.set("webgl", JsonValue(m.webview->webgl));
        w.set("webgpu", JsonValue(m.webview->webgpu));
        if (m.webview->preferred_aspect_ratio.has_value()) {
            w.set("preferred_aspect_ratio", JsonValue(*m.webview->preferred_aspect_ratio));
        }
        obj.set("webview", std::move(w));
    }
    return obj;
}

void VersionCodeStore::check_and_record(const std::string& app_id, uint64_t version_code) {
    auto it = highest_.find(app_id);
    if (it != highest_.end() && version_code < it->second) {
        throw BundleError("Anti-downgrade violation for " + app_id);
    }
    highest_[app_id] = version_code;
}

std::vector<uint8_t> pack_mza(
    const CappManifest& manifest_in,
    const std::vector<BundleInputFile>& files,
    const SignMzaOptions* sign_opts) {
    CappManifest manifest = manifest_in;
    validate_manifest(manifest);
    EffectiveHostBudgets budgets = clamp_host_budgets(manifest);

    std::unordered_set<std::string> seen;
    size_t total_uncompressed = 0;

    struct Prepared {
        std::string path;
        std::vector<uint8_t> compressed;
        size_t uncompressed_size;
        uint8_t codec;
        std::array<uint8_t, 32> sha256;
    };
    std::vector<Prepared> prepared;
    prepared.reserve(files.size());

    for (const auto& f : files) {
        std::string p = canonicalize_bundle_path(f.path);
        if (!seen.insert(p).second) {
            throw BundleError("Duplicate bundle path " + p);
        }
        if (f.data.size() > budgets.ceilings.max_asset_bytes) {
            throw BundleError("Asset exceeds single-asset limit: " + p);
        }
        total_uncompressed += f.data.size();
        if (total_uncompressed > budgets.ceilings.max_bundle_uncompressed_mb * 1024 * 1024) {
            throw BundleError("Bundle uncompressed size exceeds tier limit");
        }
        std::vector<uint8_t> comp;
        if (f.compress) {
            size_t bound = ZSTD_compressBound(f.data.size());
            comp.resize(bound);
            size_t res = ZSTD_compress(comp.data(), comp.size(), f.data.data(), f.data.size(), 3);
            if (ZSTD_isError(res)) {
                throw BundleError(std::string("Zstd compress error: ") + ZSTD_getErrorName(res));
            }
            comp.resize(res);
        } else {
            comp = f.data;
        }
        prepared.push_back(Prepared{
            std::move(p),
            std::move(comp),
            f.data.size(),
            f.compress ? CODEC_ZSTD : CODEC_RAW,
            sha256_bytes(f.data),
        });
    }

    if (seen.count(manifest.entry) == 0) {
        throw BundleError("Manifest entry missing from bundle");
    }

    std::string manifest_str = manifest_to_json(manifest).dump(false);
    uint64_t manifest_offset = MZA_HEADER_SIZE;
    uint64_t toc_offset = manifest_offset + 4 + manifest_str.size();

    size_t toc_size = 4;
    for (const auto& p : prepared) {
        toc_size += 2 + p.path.size() + 8 + 4 + 4 + 1 + 32;
    }
    size_t chunks_start = static_cast<size_t>(toc_offset) + toc_size;
    uint64_t cur_chunk_off = chunks_start;

    std::vector<uint8_t> out;
    out.reserve(chunks_start + 1024);
    push_u32_le(out, MZA_MAGIC);
    push_u16_le(out, MZA_FORMAT_VERSION);
    push_u16_le(out, 0);
    push_u64_le(out, manifest_offset);
    push_u64_le(out, toc_offset);

    push_u32_le(out, static_cast<uint32_t>(manifest_str.size()));
    out.insert(out.end(), manifest_str.begin(), manifest_str.end());

    push_u32_le(out, static_cast<uint32_t>(prepared.size()));
    for (const auto& p : prepared) {
        push_u16_le(out, static_cast<uint16_t>(p.path.size()));
        out.insert(out.end(), p.path.begin(), p.path.end());
        push_u64_le(out, cur_chunk_off);
        push_u32_le(out, static_cast<uint32_t>(p.compressed.size()));
        push_u32_le(out, static_cast<uint32_t>(p.uncompressed_size));
        out.push_back(p.codec);
        out.insert(out.end(), p.sha256.begin(), p.sha256.end());
        cur_chunk_off += p.compressed.size();
    }

    for (const auto& p : prepared) {
        out.insert(out.end(), p.compressed.begin(), p.compressed.end());
    }

    auto signed_digest = sha256_bytes(out.data(), chunks_start);
    push_u32_le(out, MZA_TRAILER_MAGIC);

    if (sign_opts && sign_opts->developer_private_hex && sign_opts->developer_public_hex) {
        auto kid = key_id_from_public_hex(*sign_opts->developer_public_hex);
        auto sig = sign_ed25519(signed_digest.data(), signed_digest.size(), *sign_opts->developer_private_hex);
        out.insert(out.end(), kid.begin(), kid.end());
        out.insert(out.end(), sig.begin(), sig.end());
    } else {
        out.resize(out.size() + 80, 0);
    }

    if (sign_opts && sign_opts->registry_private_hex && sign_opts->registry_public_hex) {
        auto kid = key_id_from_public_hex(*sign_opts->registry_public_hex);
        auto sig = sign_ed25519(signed_digest.data(), signed_digest.size(), *sign_opts->registry_private_hex);
        out.insert(out.end(), kid.begin(), kid.end());
        out.insert(out.end(), sig.begin(), sig.end());
    } else {
        out.resize(out.size() + 80, 0);
    }

    out.insert(out.end(), signed_digest.begin(), signed_digest.end());
    return out;
}

std::vector<std::string> MzaReader::list_paths() const {
    std::vector<std::string> paths;
    paths.reserve(entries_.size());
    for (const auto& kv : entries_) paths.push_back(kv.first);
    return paths;
}

bool MzaReader::has_file(std::string_view path) const {
    try {
        return entries_.count(canonicalize_bundle_path(path)) > 0;
    } catch (...) {
        return false;
    }
}

std::vector<uint8_t> MzaReader::read_file(std::string_view raw_path) const {
    std::string path = canonicalize_bundle_path(raw_path);
    auto it = entries_.find(path);
    if (it == entries_.end()) {
        throw BundleError("File not found in bundle: " + path);
    }
    const MzaTocEntry& entry = it->second;
    if (entry.uncompressed_size > budgets.ceilings.max_asset_bytes) {
        throw BundleError("Asset uncompressed size exceeds cap");
    }

    const uint8_t* slice = bytes_ + entry.chunk_offset;
    std::vector<uint8_t> out;

    if (entry.codec == CODEC_RAW) {
        out.assign(slice, slice + entry.compressed_size);
    } else {
        // Streaming bounded Zstd decode stopping zip bombs above max_asset_bytes.
        const size_t cap = budgets.ceilings.max_asset_bytes;
        std::unique_ptr<ZSTD_DStream, ZstdDStreamDeleter> dstream(ZSTD_createDStream());
        if (!dstream) throw BundleError("ZSTD_createDStream failed");
        size_t init_res = ZSTD_initDStream(dstream.get());
        if (ZSTD_isError(init_res)) throw BundleError("Zstd init failed");

        ZSTD_inBuffer zin{slice, entry.compressed_size, 0};
        std::vector<uint8_t> scratch(64 * 1024);
        out.reserve(std::min(entry.uncompressed_size, cap));

        while (true) {
            ZSTD_outBuffer zout{scratch.data(), scratch.size(), 0};
            size_t ret = ZSTD_decompressStream(dstream.get(), &zout, &zin);
            if (ZSTD_isError(ret)) {
                throw BundleError(std::string("Zstd decode failed: ") + ZSTD_getErrorName(ret));
            }
            if (out.size() + zout.pos > cap) {
                throw BundleError("Zip-bomb cap exceeded for " + path);
            }
            out.insert(out.end(), scratch.data(), scratch.data() + zout.pos);
            if (ret == 0 && zin.pos == zin.size) break;
            if (ret > 0 && zin.pos == zin.size && zout.pos == 0) {
                throw BundleError("Truncated Zstd frame in bundle");
            }
        }
    }

    if (out.size() != entry.uncompressed_size) {
        throw BundleError("Zip-bomb / size mismatch for " + path);
    }
    if (sha256_bytes(out) != entry.sha256) {
        throw BundleError("SHA-256 verification failed for " + path);
    }
    return out;
}

std::string MzaReader::read_text(std::string_view path) const {
    auto bytes = read_file(path);
    if (!is_valid_utf8(bytes.data(), bytes.size())) {
        throw BundleError("Invalid UTF-8 file in bundle");
    }
    return std::string(reinterpret_cast<const char*>(bytes.data()), bytes.size());
}

MzaReader open_mza(const uint8_t* bytes, size_t len, const OpenMzaOptions& opts) {
    if (!bytes || len < MZA_HEADER_SIZE + MZA_TRAILER_SIZE) {
        throw BundleError("MZA archive too short");
    }
    uint32_t magic = read_u32_le(bytes);
    if (magic != MZA_MAGIC) throw BundleError("Invalid MZA1 magic");
    uint16_t version = read_u16_le(bytes + 4);
    if (version != MZA_FORMAT_VERSION) throw BundleError("Unsupported MZA version");

    uint64_t manifest_offset_u64 = read_u64_le(bytes + 8);
    uint64_t toc_offset_u64 = read_u64_le(bytes + 16);
    size_t trailer_offset = len - MZA_TRAILER_SIZE;

    if (manifest_offset_u64 != MZA_HEADER_SIZE ||
        toc_offset_u64 <= manifest_offset_u64 + 4 ||
        toc_offset_u64 > trailer_offset) {
        throw BundleError("Corrupt MZA offsets");
    }
    size_t manifest_offset = static_cast<size_t>(manifest_offset_u64);
    size_t toc_offset = static_cast<size_t>(toc_offset_u64);
    uint32_t manifest_len = read_u32_le(bytes + manifest_offset);
    if (manifest_offset + 4 + manifest_len != toc_offset) {
        throw BundleError("Manifest length mismatch");
    }

    if (read_u32_le(bytes + trailer_offset) != MZA_TRAILER_MAGIC) {
        throw BundleError("Missing MZAS trailer");
    }
    const uint8_t* dev_key_id = bytes + trailer_offset + 4;
    const uint8_t* dev_sig = bytes + trailer_offset + 20;
    const uint8_t* reg_key_id = bytes + trailer_offset + 84;
    const uint8_t* reg_sig = bytes + trailer_offset + 100;
    const uint8_t* signed_digest = bytes + trailer_offset + 164;

    size_t pos = toc_offset;
    if (pos + 4 > trailer_offset) throw BundleError("Truncated TOC");
    uint32_t entry_count = read_u32_le(bytes + pos);
    pos += 4;

    std::unordered_map<std::string, MzaTocEntry> entries;
    entries.reserve(std::min<size_t>(entry_count, 1024));

    for (uint32_t i = 0; i < entry_count; ++i) {
        if (pos + 2 > trailer_offset) throw BundleError("Truncated TOC entry");
        uint16_t plen = read_u16_le(bytes + pos);
        pos += 2;
        if (pos + plen + 49 > trailer_offset) throw BundleError("Truncated TOC payload");
        if (!is_valid_utf8(bytes + pos, plen)) throw BundleError("Invalid UTF-8 path in TOC");
        std::string raw_path(reinterpret_cast<const char*>(bytes + pos), plen);
        std::string path = canonicalize_bundle_path(raw_path);
        if (entries.count(path) > 0) throw BundleError("Duplicate TOC path: " + path);
        pos += plen;

        uint64_t chunk_offset_u64 = read_u64_le(bytes + pos);
        pos += 8;
        uint32_t compressed_size = read_u32_le(bytes + pos);
        pos += 4;
        uint32_t uncompressed_size = read_u32_le(bytes + pos);
        pos += 4;
        uint8_t codec = bytes[pos++];
        std::array<uint8_t, 32> sha{};
        std::memcpy(sha.data(), bytes + pos, 32);
        pos += 32;

        if (codec != CODEC_RAW && codec != CODEC_ZSTD) {
            throw BundleError("Unknown codec in TOC");
        }
        if (chunk_offset_u64 > trailer_offset) {
            throw BundleError("Chunk offset out of range");
        }

        entries.emplace(path, MzaTocEntry{
            path,
            static_cast<size_t>(chunk_offset_u64),
            compressed_size,
            uncompressed_size,
            codec,
            sha,
        });
    }
    size_t toc_end_offset = pos;

    // Verify digest & signatures BEFORE decompressing/reading any chunk!
    auto actual_digest = sha256_bytes(bytes, toc_end_offset);
    if (std::memcmp(actual_digest.data(), signed_digest, 32) != 0) {
        throw BundleError("Bundle signed_digest mismatch");
    }

    if (opts.require_developer_sig) {
        std::string key_hex = hex_encode(dev_key_id, 16);
        auto it = opts.trusted_developer_keys ? opts.trusted_developer_keys->find(key_hex) : std::map<std::string, std::string>::const_iterator{};
        if (!opts.trusted_developer_keys || it == opts.trusted_developer_keys->end()) {
            throw BundleError("Untrusted developer keyId " + key_hex);
        }
        if (!verify_ed25519(actual_digest.data(), 32, dev_sig, 64, it->second)) {
            throw BundleError("Developer signature invalid");
        }
    }

    if (opts.require_registry_sig) {
        std::string key_hex = hex_encode(reg_key_id, 16);
        auto it = opts.trusted_registry_keys ? opts.trusted_registry_keys->find(key_hex) : std::map<std::string, std::string>::const_iterator{};
        if (!opts.trusted_registry_keys || it == opts.trusted_registry_keys->end()) {
            throw BundleError("Untrusted registry keyId " + key_hex);
        }
        if (!verify_ed25519(actual_digest.data(), 32, reg_sig, 64, it->second)) {
            throw BundleError("Registry countersignature invalid");
        }
    }

    std::string_view manifest_sv(reinterpret_cast<const char*>(bytes + manifest_offset + 4), manifest_len);
    CappManifest manifest = manifest_from_json(parse_json(manifest_sv));
    validate_manifest(manifest);
    EffectiveHostBudgets budgets = clamp_host_budgets(manifest);

    if (entries.count(manifest.entry) == 0) {
        throw BundleError("Manifest entry missing from bundle TOC: " + manifest.entry);
    }

    if (opts.revocations) {
        if (auto reason = find_revocation_reason(*opts.revocations, manifest.id, manifest.version_code)) {
            throw BundleError("App quarantined: " + *reason);
        }
    }

    size_t total_uncompressed = 0;
    for (const auto& kv : entries) {
        const auto& e = kv.second;
        if (e.chunk_offset < toc_end_offset || e.chunk_offset > trailer_offset ||
            e.compressed_size > trailer_offset - e.chunk_offset) {
            throw BundleError("Chunk out of bounds for " + e.path);
        }
        if (e.uncompressed_size > budgets.ceilings.max_asset_bytes) {
            throw BundleError("Asset uncompressed cap exceeded");
        }
        if (e.uncompressed_size > budgets.ceilings.max_bundle_uncompressed_mb * 1024 * 1024 - total_uncompressed) {
            throw BundleError("Total uncompressed size exceeds tier cap");
        }
        total_uncompressed += e.uncompressed_size;
    }

    if (opts.version_store) {
        opts.version_store->check_and_record(manifest.id, manifest.version_code);
    }

    return MzaReader(bytes, len, std::move(manifest), budgets, std::move(entries));
}

}  // namespace mezon::capp
