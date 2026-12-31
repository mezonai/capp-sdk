#pragma once

#include "json.hpp"

#include <array>
#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace mezon::capp {

struct Ed25519KeyPairHex {
    std::string key_id_hex;
    std::string public_key_hex;
    std::string private_key_hex;
};

struct IntermediateRegistryKey {
    std::string key_id_hex;
    std::string public_key_hex;
};

struct IntermediateKeyManifestBody {
    uint64_t version = 0;
    uint64_t issued_at = 0;
    uint64_t expires_at = 0;
    std::vector<IntermediateRegistryKey> keys;
};

struct SignedIntermediateKeyManifest {
    IntermediateKeyManifestBody body;
    std::string root_signature_hex;
};

struct RevocationEntry {
    std::string app_id;
    std::optional<uint64_t> max_revoked_version_code;
    std::optional<uint64_t> exact_version_code;
    std::string reason;
};

struct RevocationListBody {
    uint64_t version = 0;
    uint64_t issued_at = 0;
    std::vector<RevocationEntry> entries;
};

struct SignedRevocationList {
    RevocationListBody body;
    std::string signer_key_id_hex;
    std::string signature_hex;
};

std::array<uint8_t, 32> sha256_bytes(const uint8_t* data, size_t len);
inline std::array<uint8_t, 32> sha256_bytes(const std::vector<uint8_t>& v) {
    return sha256_bytes(v.data(), v.size());
}

void random_bytes(uint8_t* out, size_t len);

std::string hex_encode(const uint8_t* data, size_t len);
std::vector<uint8_t> hex_decode(std::string_view hex_str);

std::string base64_encode(const uint8_t* data, size_t len);
std::vector<uint8_t> base64_decode(std::string_view b64);

std::string base64url_encode_nopad(const uint8_t* data, size_t len);
std::vector<uint8_t> base64url_decode_nopad(std::string_view b64url);

std::array<uint8_t, 16> key_id_from_public_hex(std::string_view public_hex);
Ed25519KeyPairHex generate_keypair();
std::array<uint8_t, 64> sign_ed25519(const uint8_t* msg, size_t msg_len, std::string_view private_hex);
bool verify_ed25519(const uint8_t* msg, size_t msg_len, const uint8_t* sig, size_t sig_len, std::string_view public_hex);

std::vector<uint8_t> aes256_gcm_encrypt(
    const std::array<uint8_t, 32>& key,
    const std::array<uint8_t, 12>& nonce,
    const uint8_t* plaintext,
    size_t len,
    const uint8_t* aad = nullptr,
    size_t aad_len = 0);

std::vector<uint8_t> aes256_gcm_decrypt(
    const std::array<uint8_t, 32>& key,
    const std::array<uint8_t, 12>& nonce,
    const uint8_t* ciphertext_and_tag,
    size_t len,
    const uint8_t* aad = nullptr,
    size_t aad_len = 0);

std::map<std::string, std::string> verify_intermediate_key_manifest(
    const SignedIntermediateKeyManifest& manifest,
    std::string_view pinned_root_pub_hex,
    uint64_t now_unix_sec);

std::vector<RevocationEntry> verify_revocation_list(
    const SignedRevocationList& list,
    const std::map<std::string, std::string>& trusted_registry_keys);

std::optional<std::string> find_revocation_reason(
    const std::vector<RevocationEntry>& entries,
    std::string_view app_id,
    uint64_t version_code);

}  // namespace mezon::capp
