#pragma once

#include "crypto.hpp"
#include "json.hpp"

#include <array>
#include <cstdint>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace mezon::capp {

inline constexpr uint32_t MZA_MAGIC = 0x31415A4Du;          // "MZA1" LE
inline constexpr uint32_t MZA_TRAILER_MAGIC = 0x53415A4Du;  // "MZAS" LE
inline constexpr uint16_t MZA_FORMAT_VERSION = 1;
inline constexpr size_t MZA_HEADER_SIZE = 24;
inline constexpr size_t MZA_TRAILER_SIZE = 196;
inline constexpr uint8_t CODEC_RAW = 0;
inline constexpr uint8_t CODEC_ZSTD = 1;

enum class UiMode { Retained, Webview };
enum class ResourceTier { Standard, Elevated };
enum class WebViewPresentation { Stage, Modal };

struct ManifestCapabilities {
    double kv_local_quota_mb = 0.0;
    std::vector<std::string> auth_audiences;
    std::vector<std::string> network_allowlist;
    std::vector<std::string> image_proxy_allowlist;
    bool chat_card_post = false;
    bool sfu_audio_meter = false;
    bool sfu_remote_video = false;
    bool sfu_voice_room = false;
    bool payments = false;
    bool camera = false;
    bool audio = false;
    bool wallet_send_token = false;
};

struct ManifestAssets {
    std::optional<std::string> icon;
    std::optional<std::vector<std::string>> preload;
};

struct ManifestIntegrity {
    std::string hash_algorithm;
    std::optional<std::string> wasm_compute;
};

struct ManifestWebView {
    WebViewPresentation presentation = WebViewPresentation::Stage;
    bool webgl = false;
    bool webgpu = false;
    std::optional<std::string> preferred_aspect_ratio;
};

struct CappManifest {
    std::string id;
    std::string version;
    uint64_t version_code = 0;
    uint32_t sdk_api_version = 0;
    std::string min_host_version;
    UiMode ui_mode = UiMode::Retained;
    std::string entry;
    ResourceTier requested_tier = ResourceTier::Standard;
    ManifestCapabilities capabilities;
    std::optional<ManifestAssets> assets;
    std::optional<ManifestIntegrity> integrity;
    std::optional<ManifestWebView> webview;
};

struct TierCeilings {
    size_t max_heap_mb;
    uint64_t frame_patch_ms;
    uint64_t tick_timeout_ms;
    size_t max_nodes;
    size_t max_tree_depth;
    size_t max_kv_mb;
    size_t max_bundle_uncompressed_mb;
    size_t max_asset_bytes;
    size_t max_video_tiles;
};

inline constexpr TierCeilings STANDARD_CEILINGS{
    32, 4, 50, 3000, 64, 16, 20, 4 * 1024 * 1024, 4,
};

inline constexpr TierCeilings ELEVATED_CEILINGS{
    64, 6, 100, 8000, 96, 32, 40, 4 * 1024 * 1024, 9,
};

struct EffectiveHostBudgets {
    TierCeilings ceilings;
    size_t effective_kv_quota_bytes = 0;
};

class BundleError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

std::string canonicalize_bundle_path(std::string_view raw);
void validate_manifest(CappManifest& m);
EffectiveHostBudgets clamp_host_budgets(const CappManifest& m);
CappManifest manifest_from_json(const JsonValue& v);
JsonValue manifest_to_json(const CappManifest& m);

struct BundleInputFile {
    std::string path;
    std::vector<uint8_t> data;
    bool compress = false;
};

struct MzaTocEntry {
    std::string path;
    size_t chunk_offset = 0;
    size_t compressed_size = 0;
    size_t uncompressed_size = 0;
    uint8_t codec = CODEC_RAW;
    std::array<uint8_t, 32> sha256{};
};

struct SignMzaOptions {
    std::optional<std::string> developer_private_hex;
    std::optional<std::string> developer_public_hex;
    std::optional<std::string> registry_private_hex;
    std::optional<std::string> registry_public_hex;
};

class VersionCodeStore {
public:
    void check_and_record(const std::string& app_id, uint64_t version_code);
private:
    std::unordered_map<std::string, uint64_t> highest_;
};

struct OpenMzaOptions {
    bool require_developer_sig = false;
    bool require_registry_sig = false;
    const std::map<std::string, std::string>* trusted_developer_keys = nullptr;
    const std::map<std::string, std::string>* trusted_registry_keys = nullptr;
    const std::vector<RevocationEntry>* revocations = nullptr;
    VersionCodeStore* version_store = nullptr;
};

class MzaReader {
public:
    CappManifest manifest;
    EffectiveHostBudgets budgets{STANDARD_CEILINGS, 0};

    MzaReader(
        const uint8_t* bytes,
        size_t len,
        CappManifest manifest_in,
        EffectiveHostBudgets budgets_in,
        std::unordered_map<std::string, MzaTocEntry> entries)
        : manifest(std::move(manifest_in)),
          budgets(budgets_in),
          bytes_(bytes),
          len_(len),
          entries_(std::move(entries)) {}

    std::vector<std::string> list_paths() const;
    bool has_file(std::string_view path) const;
    std::vector<uint8_t> read_file(std::string_view raw_path) const;
    std::string read_text(std::string_view path) const;

private:
    const uint8_t* bytes_;
    size_t len_;
    std::unordered_map<std::string, MzaTocEntry> entries_;
};

std::vector<uint8_t> pack_mza(
    const CappManifest& manifest_in,
    const std::vector<BundleInputFile>& files,
    const SignMzaOptions* sign_opts = nullptr);

MzaReader open_mza(const uint8_t* bytes, size_t len, const OpenMzaOptions& opts = {});

}  // namespace mezon::capp
