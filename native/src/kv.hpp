#pragma once

#include <array>
#include <cstdint>
#include <map>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

namespace mezon::capp {

class KvError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

class KvQuotaExceededError : public KvError {
public:
    size_t used;
    size_t quota;
    KvQuotaExceededError(size_t u, size_t q)
        : KvError("KV quota exceeded"), used(u), quota(q) {}
};

class KeyringProvider {
public:
    virtual ~KeyringProvider() = default;
    virtual std::array<uint8_t, 32> get_or_create_dek(
        const std::string& app_id, const std::string& user_id) = 0;
};

class InMemoryKeyring : public KeyringProvider {
public:
    std::array<uint8_t, 32> get_or_create_dek(
        const std::string& app_id, const std::string& user_id) override;

private:
    std::mutex mu_;
    std::map<std::pair<std::string, std::string>, std::array<uint8_t, 32>> keys_;
};

class EncryptedKvStore {
public:
    size_t quota_bytes = 0;

    EncryptedKvStore(EncryptedKvStore&& o) noexcept;
    EncryptedKvStore& operator=(EncryptedKvStore&& o) noexcept;
    EncryptedKvStore(const EncryptedKvStore&) = delete;
    EncryptedKvStore& operator=(const EncryptedKvStore&) = delete;

    static EncryptedKvStore open_in_memory(
        KeyringProvider& keyring,
        const std::string& app_id,
        const std::string& user_id,
        size_t quota_bytes);

    static EncryptedKvStore open_in_memory_with_dek(
        const std::array<uint8_t, 32>& dek,
        size_t quota_bytes,
        std::string scope_aad = {});

    static EncryptedKvStore open_file(
        const std::string& db_path,
        const std::array<uint8_t, 32>& dek,
        size_t quota_bytes,
        std::string scope_aad = {});

    size_t usage_bytes() const;
    std::optional<std::string> get(const std::string& key) const;
    void set(const std::string& key, const std::string& value);
    void del(const std::string& key);
    std::vector<std::string> list_keys(std::optional<std::string_view> prefix) const;

private:
    EncryptedKvStore(
        std::array<uint8_t, 32> dek,
        size_t quota,
        std::optional<std::string> file_path,
        std::string scope_aad)
        : quota_bytes(quota),
          dek_(dek),
          file_path_(std::move(file_path)),
          scope_aad_(std::move(scope_aad)) {}

    std::string build_aad(const std::string& key) const;
    std::vector<uint8_t> encrypt(const std::string& key, const std::string& plaintext) const;
    std::string decrypt(const std::string& key, const std::vector<uint8_t>& blob, bool use_aad) const;
    void load_from_disk_locked();
    void flush_to_disk_locked(const std::map<std::string, std::vector<uint8_t>>& entries) const;

    mutable std::mutex mu_;
    std::array<uint8_t, 32> dek_{};
    std::optional<std::string> file_path_;
    std::string scope_aad_;
    uint16_t disk_version_ = 2;
    std::map<std::string, std::vector<uint8_t>> entries_;
};

}  // namespace mezon::capp
