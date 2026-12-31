#include "crypto.hpp"

#include <openssl/evp.h>
#include <openssl/rand.h>

#include <cstring>
#include <memory>
#include <stdexcept>

namespace mezon::capp {

namespace {

struct EvpPkeyDeleter {
    void operator()(EVP_PKEY* p) const { EVP_PKEY_free(p); }
};
struct EvpMdCtxDeleter {
    void operator()(EVP_MD_CTX* p) const { EVP_MD_CTX_free(p); }
};
struct EvpCipherCtxDeleter {
    void operator()(EVP_CIPHER_CTX* p) const { EVP_CIPHER_CTX_free(p); }
};

using EvpPkeyPtr = std::unique_ptr<EVP_PKEY, EvpPkeyDeleter>;
using EvpMdCtxPtr = std::unique_ptr<EVP_MD_CTX, EvpMdCtxDeleter>;
using EvpCipherCtxPtr = std::unique_ptr<EVP_CIPHER_CTX, EvpCipherCtxDeleter>;

int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

int b64_val(char c, bool url_safe) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (url_safe) {
        if (c == '-') return 62;
        if (c == '_') return 63;
    } else {
        if (c == '+') return 62;
        if (c == '/') return 63;
    }
    return -1;
}

std::string b64_encode_impl(const uint8_t* data, size_t len, const char* alphabet, bool pad) {
    std::string out;
    out.reserve(((len + 2) / 3) * 4);
    for (size_t i = 0; i < len; i += 3) {
        uint32_t b0 = data[i];
        uint32_t b1 = (i + 1 < len) ? data[i + 1] : 0;
        uint32_t b2 = (i + 2 < len) ? data[i + 2] : 0;
        uint32_t triple = (b0 << 16) | (b1 << 8) | b2;
        out.push_back(alphabet[(triple >> 18) & 0x3F]);
        out.push_back(alphabet[(triple >> 12) & 0x3F]);
        if (i + 1 < len) {
            out.push_back(alphabet[(triple >> 6) & 0x3F]);
        } else if (pad) {
            out.push_back('=');
        }
        if (i + 2 < len) {
            out.push_back(alphabet[triple & 0x3F]);
        } else if (pad) {
            out.push_back('=');
        }
    }
    return out;
}

std::vector<uint8_t> b64_decode_impl(std::string_view input, bool url_safe) {
    while (!input.empty() && input.back() == '=') {
        input.remove_suffix(1);
    }
    if (input.size() % 4 == 1) {
        throw std::runtime_error("Invalid base64 length");
    }
    std::vector<uint8_t> out;
    out.reserve((input.size() * 3) / 4);
    uint32_t buf = 0;
    int bits = 0;
    for (char c : input) {
        if (c == '\n' || c == '\r' || c == ' ' || c == '\t') continue;
        int v = b64_val(c, url_safe);
        if (v < 0) throw std::runtime_error("Invalid base64 character");
        buf = (buf << 6) | static_cast<uint32_t>(v);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push_back(static_cast<uint8_t>((buf >> bits) & 0xFF));
        }
    }
    return out;
}

JsonValue canonical_key_manifest_json(const IntermediateKeyManifestBody& body) {
    JsonValue obj = JsonValue::object();
    obj.set("version", JsonValue(body.version));
    obj.set("issued_at", JsonValue(body.issued_at));
    obj.set("expires_at", JsonValue(body.expires_at));
    JsonValue arr = JsonValue::array();
    for (const auto& k : body.keys) {
        JsonValue ko = JsonValue::object();
        ko.set("key_id_hex", JsonValue(k.key_id_hex));
        ko.set("public_key_hex", JsonValue(k.public_key_hex));
        arr.push_back(std::move(ko));
    }
    obj.set("keys", std::move(arr));
    return obj;
}

JsonValue canonical_revocation_json(const RevocationListBody& body) {
    JsonValue obj = JsonValue::object();
    obj.set("version", JsonValue(body.version));
    obj.set("issued_at", JsonValue(body.issued_at));
    JsonValue arr = JsonValue::array();
    for (const auto& e : body.entries) {
        JsonValue eo = JsonValue::object();
        eo.set("app_id", JsonValue(e.app_id));
        if (e.max_revoked_version_code.has_value()) {
            eo.set("max_revoked_version_code", JsonValue(*e.max_revoked_version_code));
        }
        if (e.exact_version_code.has_value()) {
            eo.set("exact_version_code", JsonValue(*e.exact_version_code));
        }
        eo.set("reason", JsonValue(e.reason));
        arr.push_back(std::move(eo));
    }
    obj.set("entries", std::move(arr));
    return obj;
}

}  // namespace

std::array<uint8_t, 32> sha256_bytes(const uint8_t* data, size_t len) {
    std::array<uint8_t, 32> digest{};
    EvpMdCtxPtr ctx(EVP_MD_CTX_new());
    if (!ctx) throw std::runtime_error("EVP_MD_CTX_new failed");
    unsigned int out_len = 0;
    if (EVP_DigestInit_ex(ctx.get(), EVP_sha256(), nullptr) != 1 ||
        (len > 0 && EVP_DigestUpdate(ctx.get(), data, len) != 1) ||
        EVP_DigestFinal_ex(ctx.get(), digest.data(), &out_len) != 1 ||
        out_len != 32) {
        throw std::runtime_error("SHA-256 computation failed");
    }
    return digest;
}

void random_bytes(uint8_t* out, size_t len) {
    if (len == 0) return;
    if (RAND_bytes(out, static_cast<int>(len)) != 1) {
        throw std::runtime_error("CSPRNG RAND_bytes failed");
    }
}

std::string hex_encode(const uint8_t* data, size_t len) {
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out;
    out.reserve(len * 2);
    for (size_t i = 0; i < len; ++i) {
        out.push_back(kHex[(data[i] >> 4) & 0xF]);
        out.push_back(kHex[data[i] & 0xF]);
    }
    return out;
}

std::vector<uint8_t> hex_decode(std::string_view hex_str) {
    if (hex_str.size() % 2 != 0) {
        throw std::runtime_error("Odd-length hex string");
    }
    std::vector<uint8_t> out;
    out.reserve(hex_str.size() / 2);
    for (size_t i = 0; i < hex_str.size(); i += 2) {
        int hi = hex_nibble(hex_str[i]);
        int lo = hex_nibble(hex_str[i + 1]);
        if (hi < 0 || lo < 0) throw std::runtime_error("Invalid hex character");
        out.push_back(static_cast<uint8_t>((hi << 4) | lo));
    }
    return out;
}

std::string base64_encode(const uint8_t* data, size_t len) {
    static constexpr char kStd[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    return b64_encode_impl(data, len, kStd, true);
}

std::vector<uint8_t> base64_decode(std::string_view b64) {
    return b64_decode_impl(b64, false);
}

std::string base64url_encode_nopad(const uint8_t* data, size_t len) {
    static constexpr char kUrl[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    return b64_encode_impl(data, len, kUrl, false);
}

std::vector<uint8_t> base64url_decode_nopad(std::string_view b64url) {
    return b64_decode_impl(b64url, true);
}

std::array<uint8_t, 16> key_id_from_public_hex(std::string_view public_hex) {
    auto pub_bytes = hex_decode(public_hex);
    if (pub_bytes.size() != 32) {
        throw std::runtime_error("Public key must be 32 bytes");
    }
    auto digest = sha256_bytes(pub_bytes);
    std::array<uint8_t, 16> out{};
    std::memcpy(out.data(), digest.data(), 16);
    return out;
}

Ed25519KeyPairHex generate_keypair() {
    std::array<uint8_t, 32> seed{};
    random_bytes(seed.data(), seed.size());
    EvpPkeyPtr pkey(EVP_PKEY_new_raw_private_key(EVP_PKEY_ED25519, nullptr, seed.data(), seed.size()));
    if (!pkey) throw std::runtime_error("Failed to create Ed25519 private key");

    std::array<uint8_t, 32> pub{};
    size_t pub_len = pub.size();
    if (EVP_PKEY_get_raw_public_key(pkey.get(), pub.data(), &pub_len) != 1 || pub_len != 32) {
        throw std::runtime_error("Failed to extract Ed25519 public key");
    }
    std::string pub_hex = hex_encode(pub.data(), pub.size());
    auto kid = key_id_from_public_hex(pub_hex);
    return Ed25519KeyPairHex{
        hex_encode(kid.data(), kid.size()),
        std::move(pub_hex),
        hex_encode(seed.data(), seed.size()),
    };
}

std::array<uint8_t, 64> sign_ed25519(
    const uint8_t* msg, size_t msg_len, std::string_view private_hex) {
    auto priv_bytes = hex_decode(private_hex);
    if (priv_bytes.size() != 32) {
        throw std::runtime_error("Private seed must be 32 bytes");
    }
    EvpPkeyPtr pkey(EVP_PKEY_new_raw_private_key(
        EVP_PKEY_ED25519, nullptr, priv_bytes.data(), priv_bytes.size()));
    if (!pkey) throw std::runtime_error("Invalid Ed25519 private seed");

    EvpMdCtxPtr mdctx(EVP_MD_CTX_new());
    if (!mdctx) throw std::runtime_error("EVP_MD_CTX_new failed");
    if (EVP_DigestSignInit(mdctx.get(), nullptr, nullptr, nullptr, pkey.get()) != 1) {
        throw std::runtime_error("EVP_DigestSignInit failed");
    }
    std::array<uint8_t, 64> sig{};
    size_t sig_len = sig.size();
    if (EVP_DigestSign(mdctx.get(), sig.data(), &sig_len, msg, msg_len) != 1 || sig_len != 64) {
        throw std::runtime_error("EVP_DigestSign Ed25519 failed");
    }
    return sig;
}

bool verify_ed25519(
    const uint8_t* msg, size_t msg_len,
    const uint8_t* sig, size_t sig_len,
    std::string_view public_hex) {
    if (sig_len != 64) return false;
    std::vector<uint8_t> pub_bytes;
    try {
        pub_bytes = hex_decode(public_hex);
    } catch (...) {
        return false;
    }
    if (pub_bytes.size() != 32) return false;
    EvpPkeyPtr pkey(EVP_PKEY_new_raw_public_key(
        EVP_PKEY_ED25519, nullptr, pub_bytes.data(), pub_bytes.size()));
    if (!pkey) return false;
    EvpMdCtxPtr mdctx(EVP_MD_CTX_new());
    if (!mdctx) return false;
    if (EVP_DigestVerifyInit(mdctx.get(), nullptr, nullptr, nullptr, pkey.get()) != 1) {
        return false;
    }
    return EVP_DigestVerify(mdctx.get(), sig, sig_len, msg, msg_len) == 1;
}

std::vector<uint8_t> aes256_gcm_encrypt(
    const std::array<uint8_t, 32>& key,
    const std::array<uint8_t, 12>& nonce,
    const uint8_t* plaintext,
    size_t len,
    const uint8_t* aad,
    size_t aad_len) {
    EvpCipherCtxPtr ctx(EVP_CIPHER_CTX_new());
    if (!ctx) throw std::runtime_error("EVP_CIPHER_CTX_new failed");
    if (EVP_EncryptInit_ex(ctx.get(), EVP_aes_256_gcm(), nullptr, nullptr, nullptr) != 1 ||
        EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_SET_IVLEN, 12, nullptr) != 1 ||
        EVP_EncryptInit_ex(ctx.get(), nullptr, nullptr, key.data(), nonce.data()) != 1) {
        throw std::runtime_error("AES-256-GCM encrypt init failed");
    }
    int out_len = 0;
    if (aad && aad_len > 0) {
        if (EVP_EncryptUpdate(ctx.get(), nullptr, &out_len, aad, static_cast<int>(aad_len)) != 1) {
            throw std::runtime_error("AES-256-GCM AAD failed");
        }
    }
    std::vector<uint8_t> out(len + 16);
    out_len = 0;
    if (len > 0) {
        if (EVP_EncryptUpdate(ctx.get(), out.data(), &out_len, plaintext, static_cast<int>(len)) != 1) {
            throw std::runtime_error("AES-256-GCM EncryptUpdate failed");
        }
    }
    int final_len = 0;
    if (EVP_EncryptFinal_ex(ctx.get(), out.data() + out_len, &final_len) != 1) {
        throw std::runtime_error("AES-256-GCM EncryptFinal failed");
    }
    size_t ct_len = static_cast<size_t>(out_len + final_len);
    if (EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_GET_TAG, 16, out.data() + ct_len) != 1) {
        throw std::runtime_error("AES-256-GCM GET_TAG failed");
    }
    out.resize(ct_len + 16);
    return out;
}

std::vector<uint8_t> aes256_gcm_decrypt(
    const std::array<uint8_t, 32>& key,
    const std::array<uint8_t, 12>& nonce,
    const uint8_t* ciphertext_and_tag,
    size_t len,
    const uint8_t* aad,
    size_t aad_len) {
    if (len < 16) {
        throw std::runtime_error("AES-256-GCM ciphertext missing 16-byte tag");
    }
    size_t ct_len = len - 16;
    EvpCipherCtxPtr ctx(EVP_CIPHER_CTX_new());
    if (!ctx) throw std::runtime_error("EVP_CIPHER_CTX_new failed");
    if (EVP_DecryptInit_ex(ctx.get(), EVP_aes_256_gcm(), nullptr, nullptr, nullptr) != 1 ||
        EVP_CIPHER_CTX_ctrl(ctx.get(), EVP_CTRL_GCM_SET_IVLEN, 12, nullptr) != 1 ||
        EVP_DecryptInit_ex(ctx.get(), nullptr, nullptr, key.data(), nonce.data()) != 1) {
        throw std::runtime_error("AES-256-GCM decrypt init failed");
    }
    int out_len = 0;
    if (aad && aad_len > 0) {
        if (EVP_DecryptUpdate(ctx.get(), nullptr, &out_len, aad, static_cast<int>(aad_len)) != 1) {
            throw std::runtime_error("AES-256-GCM decrypt AAD failed");
        }
    }
    std::vector<uint8_t> out(ct_len);
    out_len = 0;
    if (ct_len > 0) {
        if (EVP_DecryptUpdate(ctx.get(), out.data(), &out_len, ciphertext_and_tag, static_cast<int>(ct_len)) != 1) {
            throw std::runtime_error("AES-256-GCM DecryptUpdate failed");
        }
    }
    if (EVP_CIPHER_CTX_ctrl(
            ctx.get(), EVP_CTRL_GCM_SET_TAG, 16, const_cast<uint8_t*>(ciphertext_and_tag + ct_len)) != 1) {
        throw std::runtime_error("AES-256-GCM SET_TAG failed");
    }
    int final_len = 0;
    if (EVP_DecryptFinal_ex(ctx.get(), out.data() + out_len, &final_len) != 1) {
        throw std::runtime_error("AES-256-GCM authentication failed");
    }
    out.resize(static_cast<size_t>(out_len + final_len));
    return out;
}

std::map<std::string, std::string> verify_intermediate_key_manifest(
    const SignedIntermediateKeyManifest& manifest,
    std::string_view pinned_root_pub_hex,
    uint64_t now_unix_sec) {
    auto sig = hex_decode(manifest.root_signature_hex);
    std::string body_str = dump_canonical_json(canonical_key_manifest_json(manifest.body));
    if (!verify_ed25519(
            reinterpret_cast<const uint8_t*>(body_str.data()),
            body_str.size(),
            sig.data(),
            sig.size(),
            pinned_root_pub_hex)) {
        throw std::runtime_error("Invalid root signature on key manifest");
    }
    if (now_unix_sec > manifest.body.expires_at) {
        throw std::runtime_error("Intermediate key manifest expired");
    }
    std::map<std::string, std::string> map;
    for (const auto& k : manifest.body.keys) {
        auto kid = key_id_from_public_hex(k.public_key_hex);
        std::string derived = hex_encode(kid.data(), kid.size());
        if (derived != k.key_id_hex) {
            throw std::runtime_error("Key ID mismatch: " + k.key_id_hex);
        }
        map[k.key_id_hex] = k.public_key_hex;
    }
    return map;
}

std::vector<RevocationEntry> verify_revocation_list(
    const SignedRevocationList& list,
    const std::map<std::string, std::string>& trusted_registry_keys) {
    auto it = trusted_registry_keys.find(list.signer_key_id_hex);
    if (it == trusted_registry_keys.end()) {
        throw std::runtime_error("Untrusted revocation list signer");
    }
    auto sig = hex_decode(list.signature_hex);
    std::string body_str = dump_canonical_json(canonical_revocation_json(list.body));
    if (!verify_ed25519(
            reinterpret_cast<const uint8_t*>(body_str.data()),
            body_str.size(),
            sig.data(),
            sig.size(),
            it->second)) {
        throw std::runtime_error("Invalid revocation list signature");
    }
    return list.body.entries;
}

std::optional<std::string> find_revocation_reason(
    const std::vector<RevocationEntry>& entries,
    std::string_view app_id,
    uint64_t version_code) {
    for (const auto& e : entries) {
        if (e.app_id != app_id) continue;
        if (e.exact_version_code.has_value() && *e.exact_version_code == version_code) {
            return e.reason;
        }
        if (e.max_revoked_version_code.has_value() && version_code <= *e.max_revoked_version_code) {
            return e.reason;
        }
    }
    return std::nullopt;
}

}  // namespace mezon::capp
