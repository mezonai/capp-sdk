#include "kv.hpp"
#include "crypto.hpp"
#include "wire.hpp"

#include <cstdio>
#include <cstring>
#include <fstream>
#include <vector>

#ifndef _WIN32
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace mezon::capp {

namespace {

inline constexpr uint32_t MZKV_MAGIC = 0x564B5A4Du;  // "MZKV" LE
inline constexpr uint16_t MZKV_VERSION_LEGACY = 1;
inline constexpr uint16_t MZKV_VERSION_AAD = 2;

void write_u16_le(std::vector<uint8_t>& out, uint16_t v) {
    out.push_back(static_cast<uint8_t>(v & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
}
void write_u32_le(std::vector<uint8_t>& out, uint32_t v) {
    out.push_back(static_cast<uint8_t>(v & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 8) & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 16) & 0xFF));
    out.push_back(static_cast<uint8_t>((v >> 24) & 0xFF));
}
uint16_t read_u16_le(const uint8_t* p) {
    return static_cast<uint16_t>(p[0]) | (static_cast<uint16_t>(p[1]) << 8);
}
uint32_t read_u32_le(const uint8_t* p) {
    return static_cast<uint32_t>(p[0]) |
           (static_cast<uint32_t>(p[1]) << 8) |
           (static_cast<uint32_t>(p[2]) << 16) |
           (static_cast<uint32_t>(p[3]) << 24);
}

}  // namespace

EncryptedKvStore::EncryptedKvStore(EncryptedKvStore&& o) noexcept
    : quota_bytes(o.quota_bytes) {
    std::lock_guard<std::mutex> lock(o.mu_);
    dek_ = o.dek_;
    file_path_ = std::move(o.file_path_);
    scope_aad_ = std::move(o.scope_aad_);
    disk_version_ = o.disk_version_;
    entries_ = std::move(o.entries_);
}

EncryptedKvStore& EncryptedKvStore::operator=(EncryptedKvStore&& o) noexcept {
    if (this != &o) {
        std::scoped_lock lock(mu_, o.mu_);
        quota_bytes = o.quota_bytes;
        dek_ = o.dek_;
        file_path_ = std::move(o.file_path_);
        scope_aad_ = std::move(o.scope_aad_);
        disk_version_ = o.disk_version_;
        entries_ = std::move(o.entries_);
    }
    return *this;
}

std::array<uint8_t, 32> InMemoryKeyring::get_or_create_dek(
    const std::string& app_id, const std::string& user_id) {
    std::lock_guard<std::mutex> lock(mu_);
    auto key = std::make_pair(app_id, user_id);
    auto it = keys_.find(key);
    if (it != keys_.end()) return it->second;
    std::array<uint8_t, 32> dek{};
    random_bytes(dek.data(), dek.size());
    keys_.emplace(std::move(key), dek);
    return dek;
}

EncryptedKvStore EncryptedKvStore::open_in_memory(
    KeyringProvider& keyring,
    const std::string& app_id,
    const std::string& user_id,
    size_t quota_bytes) {
    auto dek = keyring.get_or_create_dek(app_id, user_id);
    std::string scope = app_id;
    scope.push_back('\0');
    scope.append(user_id);
    return EncryptedKvStore(dek, quota_bytes, std::nullopt, std::move(scope));
}

EncryptedKvStore EncryptedKvStore::open_in_memory_with_dek(
    const std::array<uint8_t, 32>& dek,
    size_t quota_bytes,
    std::string scope_aad) {
    return EncryptedKvStore(dek, quota_bytes, std::nullopt, std::move(scope_aad));
}

EncryptedKvStore EncryptedKvStore::open_file(
    const std::string& db_path,
    const std::array<uint8_t, 32>& dek,
    size_t quota_bytes,
    std::string scope_aad) {
    EncryptedKvStore store(dek, quota_bytes, db_path, std::move(scope_aad));
    store.load_from_disk_locked();
    return store;
}

std::string EncryptedKvStore::build_aad(const std::string& key) const {
    std::string aad;
    aad.reserve(scope_aad_.size() + 1 + key.size());
    aad.append(scope_aad_);
    aad.push_back('\0');
    aad.append(key);
    return aad;
}

std::vector<uint8_t> EncryptedKvStore::encrypt(
    const std::string& key, const std::string& plaintext) const {
    std::array<uint8_t, 12> nonce{};
    random_bytes(nonce.data(), nonce.size());
    std::string aad = build_aad(key);
    auto ct = aes256_gcm_encrypt(
        dek_, nonce,
        reinterpret_cast<const uint8_t*>(plaintext.data()), plaintext.size(),
        reinterpret_cast<const uint8_t*>(aad.data()), aad.size());
    std::vector<uint8_t> out;
    out.reserve(12 + ct.size());
    out.insert(out.end(), nonce.begin(), nonce.end());
    out.insert(out.end(), ct.begin(), ct.end());
    return out;
}

std::string EncryptedKvStore::decrypt(
    const std::string& key, const std::vector<uint8_t>& blob, bool use_aad) const {
    if (blob.size() < 28) {
        throw KvError("Corrupt encrypted KV blob");
    }
    std::array<uint8_t, 12> nonce{};
    std::memcpy(nonce.data(), blob.data(), 12);
    std::string aad = build_aad(key);
    std::vector<uint8_t> pt;
    try {
        pt = aes256_gcm_decrypt(
            dek_, nonce,
            blob.data() + 12, blob.size() - 12,
            use_aad ? reinterpret_cast<const uint8_t*>(aad.data()) : nullptr,
            use_aad ? aad.size() : 0);
    } catch (const std::exception& e) {
        throw KvError(e.what());
    }
    if (!is_valid_utf8(pt.data(), pt.size())) {
        throw KvError("Invalid UTF-8 in decrypted KV entry");
    }
    return std::string(reinterpret_cast<const char*>(pt.data()), pt.size());
}

void EncryptedKvStore::load_from_disk_locked() {
    if (!file_path_.has_value()) return;
    std::ifstream ifs(*file_path_, std::ios::binary | std::ios::ate);
    if (!ifs.is_open()) return;
    std::streamsize sz = ifs.tellg();
    if (sz <= 0) return;
    ifs.seekg(0, std::ios::beg);
    std::vector<uint8_t> data(static_cast<size_t>(sz));
    if (!ifs.read(reinterpret_cast<char*>(data.data()), sz)) {
        throw KvError("Failed to read persistent KV file");
    }
    if (data.size() < 12) throw KvError("Corrupt persistent KV header");
    uint16_t ver = read_u16_le(data.data() + 4);
    if (read_u32_le(data.data()) != MZKV_MAGIC ||
        (ver != MZKV_VERSION_LEGACY && ver != MZKV_VERSION_AAD)) {
        throw KvError("Invalid persistent KV magic/version");
    }
    disk_version_ = ver;
    uint32_t count = read_u32_le(data.data() + 8);
    size_t pos = 12;
    for (uint32_t i = 0; i < count; ++i) {
        if (pos + 4 > data.size()) throw KvError("Truncated KV entry key length");
        uint32_t klen = read_u32_le(data.data() + pos);
        pos += 4;
        if (klen > data.size() - pos || data.size() - pos - klen < 4) {
            throw KvError("Truncated KV entry key");
        }
        std::string key(reinterpret_cast<const char*>(data.data() + pos), klen);
        pos += klen;
        uint32_t blen = read_u32_le(data.data() + pos);
        pos += 4;
        if (blen > data.size() - pos) throw KvError("Truncated KV entry value");
        std::vector<uint8_t> blob(data.data() + pos, data.data() + pos + blen);
        pos += blen;
        entries_.emplace(std::move(key), std::move(blob));
    }
}

void EncryptedKvStore::flush_to_disk_locked(
    const std::map<std::string, std::vector<uint8_t>>& entries) const {
    if (!file_path_.has_value()) return;
    std::vector<uint8_t> buf;
    buf.reserve(64 + entries.size() * 64);
    write_u32_le(buf, MZKV_MAGIC);
    write_u16_le(buf, disk_version_);
    write_u16_le(buf, 0);
    write_u32_le(buf, static_cast<uint32_t>(entries.size()));
    for (const auto& kv : entries) {
        write_u32_le(buf, static_cast<uint32_t>(kv.first.size()));
        buf.insert(buf.end(), kv.first.begin(), kv.first.end());
        write_u32_le(buf, static_cast<uint32_t>(kv.second.size()));
        buf.insert(buf.end(), kv.second.begin(), kv.second.end());
    }

    std::string tmp_path = *file_path_ + ".tmp";
#ifndef _WIN32
    int fd = ::open(tmp_path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0600);
    if (fd < 0) {
        throw KvError("Failed to open KV temp file for write");
    }
    size_t written = 0;
    while (written < buf.size()) {
        ssize_t n = ::write(fd, buf.data() + written, buf.size() - written);
        if (n <= 0) {
            ::close(fd);
            std::remove(tmp_path.c_str());
            throw KvError("Failed writing persistent KV file");
        }
        written += static_cast<size_t>(n);
    }
    (void)::fsync(fd);
    ::close(fd);
#else
    {
        std::ofstream ofs(tmp_path, std::ios::binary | std::ios::trunc);
        if (!ofs.is_open()) {
            throw KvError("Failed to open KV temp file for write");
        }
        ofs.write(reinterpret_cast<const char*>(buf.data()), static_cast<std::streamsize>(buf.size()));
        ofs.flush();
        if (!ofs.good()) {
            std::remove(tmp_path.c_str());
            throw KvError("Failed writing persistent KV file");
        }
    }
#endif
    if (std::rename(tmp_path.c_str(), file_path_->c_str()) != 0) {
        std::remove(tmp_path.c_str());
        throw KvError("Failed atomic rename of KV file");
    }
}

size_t EncryptedKvStore::usage_bytes() const {
    std::lock_guard<std::mutex> lock(mu_);
    size_t total = 0;
    for (const auto& kv : entries_) total += kv.first.size() + kv.second.size();
    return total;
}

std::optional<std::string> EncryptedKvStore::get(const std::string& key) const {
    std::lock_guard<std::mutex> lock(mu_);
    auto it = entries_.find(key);
    if (it == entries_.end()) return std::nullopt;
    return decrypt(key, it->second, disk_version_ >= MZKV_VERSION_AAD);
}

void EncryptedKvStore::set(const std::string& key, const std::string& value) {
    if (key.empty() || key.size() > 4096) {
        throw KvError("KV key length must be 1..4096 bytes");
    }
    auto blob = encrypt(key, value);
    size_t entry_bytes = key.size() + blob.size();
    std::lock_guard<std::mutex> lock(mu_);
    size_t total = 0;
    for (const auto& kv : entries_) total += kv.first.size() + kv.second.size();
    auto existing = entries_.find(key);
    size_t prev_len = (existing != entries_.end()) ? (existing->first.size() + existing->second.size()) : 0;
    size_t next_total = (total >= prev_len ? total - prev_len : 0) + entry_bytes;
    if (next_total > quota_bytes) {
        throw KvQuotaExceededError(next_total, quota_bytes);
    }
    auto next_entries = entries_;
    next_entries[key] = std::move(blob);
    flush_to_disk_locked(next_entries);
    entries_.swap(next_entries);
}

void EncryptedKvStore::del(const std::string& key) {
    std::lock_guard<std::mutex> lock(mu_);
    if (entries_.count(key) > 0) {
        auto next_entries = entries_;
        next_entries.erase(key);
        flush_to_disk_locked(next_entries);
        entries_.swap(next_entries);
    }
}

std::vector<std::string> EncryptedKvStore::list_keys(std::optional<std::string_view> prefix) const {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<std::string> out;
    for (const auto& kv : entries_) {
        if (!prefix.has_value() || kv.first.rfind(*prefix, 0) == 0) {
            out.push_back(kv.first);
        }
    }
    return out;
}

}  // namespace mezon::capp
