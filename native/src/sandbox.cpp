#include "sandbox.hpp"

#include "crypto.hpp"
#include "json.hpp"
#include "wamr_runtime.hpp"
#include "wasm.hpp"
#include "wire.hpp"

#include "wasm_export.h"

#include <algorithm>
#include <cstring>

namespace mezon::capp {

namespace {

inline constexpr size_t kWasmStackSize = 64 * 1024;
inline constexpr size_t kMaxCommitBytes = 1024 * 1024;
inline constexpr size_t kMaxCapCallBytes = 2 * 1024 * 1024;
inline constexpr size_t kMaxLogMsgBytes = 4096;
inline constexpr size_t kMaxRandomBytes = 65536;
inline constexpr size_t kWasmPageSize = 65536;

WasmSandbox* sandbox_from_exec_env(wasm_exec_env_t exec_env) {
    if (!exec_env) return nullptr;
    wasm_module_inst_t inst = wasm_runtime_get_module_inst(exec_env);
    if (!inst) return nullptr;
    return static_cast<WasmSandbox*>(wasm_runtime_get_custom_data(inst));
}

bool read_guest_bytes(
    wasm_exec_env_t exec_env,
    int32_t ptr_i32,
    int32_t len_i32,
    size_t max_len,
    std::vector<uint8_t>& out) {
    if (len_i32 < 0 || ptr_i32 < 0) return false;
    size_t len = static_cast<size_t>(len_i32);
    if (len > max_len) return false;
    if (len == 0) {
        out.clear();
        return true;
    }
    wasm_module_inst_t inst = wasm_runtime_get_module_inst(exec_env);
    if (!inst) return false;
    uint32_t app_ptr = static_cast<uint32_t>(ptr_i32);
    if (!wasm_runtime_validate_app_addr(inst, app_ptr, len)) {
        return false;
    }
    const void* native_ptr = wasm_runtime_addr_app_to_native(inst, app_ptr);
    if (!native_ptr) return false;
    const auto* src = static_cast<const uint8_t*>(native_ptr);
    out.assign(src, src + len);
    return true;
}

const char* level_to_str(int32_t level) {
    switch (level) {
        case 0: return "debug";
        case 1: return "info";
        case 2: return "warn";
        case 3: return "error";
        default: return "info";
    }
}

std::string utf8_lossy(const uint8_t* s, size_t n) {
    if (n == 0) return {};
    if (is_valid_utf8(s, n)) {
        return std::string(reinterpret_cast<const char*>(s), n);
    }
    std::string out;
    out.reserve(n);
    for (size_t i = 0; i < n;) {
        uint8_t b = s[i];
        if (b <= 0x7F) {
            out.push_back(static_cast<char>(b));
            ++i;
        } else if ((b & 0xE0) == 0xC0 && i + 1 < n && b >= 0xC2 && (s[i + 1] & 0xC0) == 0x80) {
            out.append(reinterpret_cast<const char*>(s + i), 2);
            i += 2;
        } else if ((b & 0xF0) == 0xE0 && i + 2 < n &&
                   (s[i + 1] & 0xC0) == 0x80 && (s[i + 2] & 0xC0) == 0x80 &&
                   !(b == 0xE0 && s[i + 1] < 0xA0) && !(b == 0xED && s[i + 1] >= 0xA0)) {
            out.append(reinterpret_cast<const char*>(s + i), 3);
            i += 3;
        } else if ((b & 0xF8) == 0xF0 && i + 3 < n &&
                   (s[i + 1] & 0xC0) == 0x80 && (s[i + 2] & 0xC0) == 0x80 && (s[i + 3] & 0xC0) == 0x80 &&
                   !(b == 0xF0 && s[i + 1] < 0x90) && !(b > 0xF4 || (b == 0xF4 && s[i + 1] > 0x8F))) {
            out.append(reinterpret_cast<const char*>(s + i), 4);
            i += 4;
        } else {
            out += "\xEF\xBF\xBD";
            ++i;
        }
    }
    return out;
}

}  // namespace

int32_t wasm_host_send_commit(WASMExecEnv* exec_env, int32_t ptr, int32_t len) {
    auto* sb = sandbox_from_exec_env(exec_env);
    if (!sb) return -1;
    std::vector<uint8_t> buf;
    if (!read_guest_bytes(exec_env, ptr, len, kMaxCommitBytes, buf)) {
        return -1;
    }
    return sb->push_commit(std::move(buf)) ? 0 : -1;
}

int32_t wasm_host_send_cap_call(WASMExecEnv* exec_env, int32_t ptr, int32_t len) {
    auto* sb = sandbox_from_exec_env(exec_env);
    if (!sb) return -1;
    std::vector<uint8_t> buf;
    if (!read_guest_bytes(exec_env, ptr, len, kMaxCapCallBytes, buf)) {
        return -1;
    }
    return sb->push_cap_call(std::move(buf)) ? 0 : -1;
}

int32_t wasm_host_send_surface_frame(WASMExecEnv* exec_env, int32_t ptr, int32_t len) {
    auto* sb = sandbox_from_exec_env(exec_env);
    if (!sb) return -1;
    std::vector<uint8_t> buf;
    if (!read_guest_bytes(exec_env, ptr, len, MAX_SURFACE2D_BYTES, buf)) {
        return -1;
    }
    return sb->push_surface_frame(std::move(buf)) ? 0 : -1;
}

void wasm_host_log(WASMExecEnv* exec_env, int32_t level, int32_t ptr, int32_t len) {
    auto* sb = sandbox_from_exec_env(exec_env);
    if (!sb) return;
    std::vector<uint8_t> buf;
    if (!read_guest_bytes(exec_env, ptr, len, kMaxLogMsgBytes, buf)) {
        return;
    }
    sb->push_log(level_to_str(level), utf8_lossy(buf.data(), buf.size()));
}

int32_t wasm_host_schedule_timer(WASMExecEnv* exec_env, int32_t timer_id, int32_t delay_ms, int32_t repeat) {
    auto* sb = sandbox_from_exec_env(exec_env);
    if (!sb) return 0;
    uint64_t delay = delay_ms > 0 ? static_cast<uint64_t>(delay_ms) : 0ULL;
    return sb->schedule_timer(static_cast<uint32_t>(timer_id), delay, repeat != 0) ? 1 : 0;
}

void wasm_host_cancel_timer(WASMExecEnv* exec_env, int32_t timer_id) {
    auto* sb = sandbox_from_exec_env(exec_env);
    if (!sb) return;
    sb->cancel_timer(static_cast<uint32_t>(timer_id));
}

int32_t wasm_host_random_bytes(WASMExecEnv* exec_env, int32_t ptr, int32_t len) {
    if (!exec_env || ptr < 0 || len < 0) return -1;
    size_t n = static_cast<size_t>(len);
    if (n > kMaxRandomBytes) return -1;
    if (n == 0) return 0;
    wasm_module_inst_t inst = wasm_runtime_get_module_inst(exec_env);
    if (!inst) return -1;
    uint32_t app_ptr = static_cast<uint32_t>(ptr);
    if (!wasm_runtime_validate_app_addr(inst, app_ptr, n)) {
        return -1;
    }
    void* native_ptr = wasm_runtime_addr_app_to_native(inst, app_ptr);
    if (!native_ptr) return -1;
    random_bytes(static_cast<uint8_t*>(native_ptr), n);
    return static_cast<int32_t>(n);
}

int64_t wasm_host_now_ms(WASMExecEnv* exec_env) {
    auto* sb = sandbox_from_exec_env(exec_env);
    if (!sb) return 0;
    return static_cast<int64_t>(sb->clock_ms());
}

WasmSandbox::WasmSandbox(std::vector<uint8_t> wasm_bytes, size_t max_heap_bytes, uint64_t tick_timeout_ms)
    : raw_bytes_(std::move(wasm_bytes)),
      tick_timeout_ms_(std::max<uint64_t>(1, tick_timeout_ms)) {
    try {
        ensure_wamr_initialized();
        uint32_t max_pages = static_cast<uint32_t>(
            std::max<size_t>(1, max_heap_bytes / kWasmPageSize));
        validate_wasm_module_limits(raw_bytes_.data(), raw_bytes_.size(), DEFAULT_WASM_MAX_BYTES, max_pages);

        char err_buf[256] = {0};
        module_ = wasm_runtime_load(
            raw_bytes_.data(),
            static_cast<uint32_t>(raw_bytes_.size()),
            err_buf,
            sizeof(err_buf));
        if (!module_) {
            throw SandboxError(SandboxError::Kind::Wasm,
                               err_buf[0] ? err_buf : "wasm_runtime_load failed");
        }

        // Strict import isolation: only module "mezon" is permitted.
        int32_t import_count = wasm_runtime_get_import_count(module_);
        if (import_count < 0) {
            throw SandboxError(SandboxError::Kind::Wasm, "Failed to inspect Wasm imports");
        }
        for (int32_t i = 0; i < import_count; ++i) {
            wasm_import_t imp{};
            wasm_runtime_get_import_type(module_, i, &imp);
            if (!imp.module_name || std::strcmp(imp.module_name, "mezon") != 0) {
                throw SandboxError(
                    SandboxError::Kind::Wasm,
                    std::string("Forbidden Wasm import module: ") +
                        (imp.module_name ? imp.module_name : "<null>"));
            }
        }

        InstantiationArgs2* args = nullptr;
        if (!wasm_runtime_instantiation_args_create(&args) || !args) {
            throw SandboxError(SandboxError::Kind::Wasm, "Failed to allocate WAMR InstantiationArgs2");
        }
        wasm_runtime_instantiation_args_set_default_stack_size(args, static_cast<uint32_t>(kWasmStackSize));
        wasm_runtime_instantiation_args_set_host_managed_heap_size(args, 0);
        wasm_runtime_instantiation_args_set_max_memory_pages(args, max_pages);

        err_buf[0] = '\0';
        module_inst_ = wasm_runtime_instantiate_ex2(module_, args, err_buf, sizeof(err_buf));
        wasm_runtime_instantiation_args_destroy(args);
        if (!module_inst_) {
            throw SandboxError(SandboxError::Kind::Wasm,
                               err_buf[0] ? err_buf : "wasm_runtime_instantiate_ex2 failed");
        }

        wasm_runtime_set_custom_data(module_inst_, this);
#if defined(WASM_ENABLE_FAST_JIT) && WASM_ENABLE_FAST_JIT != 0
        wasm_runtime_set_running_mode(module_inst_, Mode_Fast_JIT);
#else
        wasm_runtime_set_running_mode(module_inst_, Mode_Interp);
#endif

        exec_env_ = wasm_runtime_create_exec_env(module_inst_, static_cast<uint32_t>(kWasmStackSize));
        if (!exec_env_) {
            throw SandboxError(SandboxError::Kind::Wasm, "wasm_exec_env_create failed");
        }

        if (!wasm_runtime_get_default_memory(module_inst_)) {
            throw SandboxError(SandboxError::Kind::Wasm, "Wasm module missing exported 'memory'");
        }

        fn_alloc_ = wasm_runtime_lookup_function(module_inst_, "capp_alloc");
        fn_mount_ = wasm_runtime_lookup_function(module_inst_, "capp_mount");
        fn_on_host_message_ = wasm_runtime_lookup_function(module_inst_, "capp_on_host_message");
        fn_dealloc_ = wasm_runtime_lookup_function(module_inst_, "capp_dealloc");
        fn_on_timer_ = wasm_runtime_lookup_function(module_inst_, "capp_on_timer");
        fn_unmount_ = wasm_runtime_lookup_function(module_inst_, "capp_unmount");

        if (!fn_alloc_) {
            throw SandboxError(SandboxError::Kind::Wasm, "Wasm module missing required export 'capp_alloc'");
        }
        if (!fn_mount_) {
            throw SandboxError(SandboxError::Kind::Wasm, "Wasm module missing required export 'capp_mount'");
        }
        if (!fn_on_host_message_) {
            throw SandboxError(SandboxError::Kind::Wasm,
                               "Wasm module missing required export 'capp_on_host_message'");
        }
    } catch (const SandboxError&) {
        if (exec_env_) { wasm_runtime_destroy_exec_env(exec_env_); exec_env_ = nullptr; }
        if (module_inst_) { wasm_runtime_deinstantiate(module_inst_); module_inst_ = nullptr; }
        if (module_) { wasm_runtime_unload(module_); module_ = nullptr; }
        throw;
    } catch (const std::exception& e) {
        if (exec_env_) { wasm_runtime_destroy_exec_env(exec_env_); exec_env_ = nullptr; }
        if (module_inst_) { wasm_runtime_deinstantiate(module_inst_); module_inst_ = nullptr; }
        if (module_) { wasm_runtime_unload(module_); module_ = nullptr; }
        throw SandboxError(SandboxError::Kind::Wasm, e.what());
    }
}

WasmSandbox::~WasmSandbox() {
    if (exec_env_) {
        wasm_runtime_destroy_exec_env(exec_env_);
        exec_env_ = nullptr;
    }
    if (module_inst_) {
        wasm_runtime_deinstantiate(module_inst_);
        module_inst_ = nullptr;
    }
    if (module_) {
        wasm_runtime_unload(module_);
        module_ = nullptr;
    }
}

uint32_t WasmSandbox::guest_alloc_and_copy(const uint8_t* data, size_t len) {
    if (len == 0) return 0;
    if (len > UINT32_MAX) {
        throw SandboxError(SandboxError::Kind::Wasm, "Guest allocation exceeds u32 max");
    }
    uint32_t argv[1] = {static_cast<uint32_t>(len)};
    wasm_runtime_clear_exception(module_inst_);
    bool ok = false;
    {
        WatchdogScope wd(module_inst_, tick_timeout_ms_, timed_out_);
        ok = wasm_runtime_call_wasm(exec_env_, fn_alloc_, 1, argv);
    }
    if (!ok) {
        if (timed_out_.load(std::memory_order_relaxed)) {
            throw SandboxError(SandboxError::Kind::Timeout,
                               "capp_alloc timed out after " + std::to_string(tick_timeout_ms_) + " ms",
                               tick_timeout_ms_);
        }
        const char* exc = wasm_runtime_get_exception(module_inst_);
        throw SandboxError(SandboxError::Kind::Wasm,
                           exc ? exc : "capp_alloc trapped");
    }
    uint32_t ptr = argv[0];
    if (ptr == 0) {
        throw SandboxError(SandboxError::Kind::Wasm, "capp_alloc returned null pointer");
    }
    if (!wasm_runtime_validate_app_addr(module_inst_, ptr, len)) {
        throw SandboxError(SandboxError::Kind::Wasm, "capp_alloc returned out-of-bounds pointer");
    }
    void* native_ptr = wasm_runtime_addr_app_to_native(module_inst_, ptr);
    if (!native_ptr) {
        throw SandboxError(SandboxError::Kind::Wasm, "capp_alloc pointer translation failed");
    }
    std::memcpy(native_ptr, data, len);
    return ptr;
}

void WasmSandbox::guest_dealloc(uint32_t ptr, uint32_t len) {
    if (!fn_dealloc_ || len == 0) return;
    uint32_t argv[2] = {ptr, len};
    wasm_runtime_clear_exception(module_inst_);
    std::atomic<bool> ignored_timeout{false};
    WatchdogScope wd(module_inst_, tick_timeout_ms_, ignored_timeout);
    (void)wasm_runtime_call_wasm(exec_env_, fn_dealloc_, 2, argv);
    wasm_runtime_clear_exception(module_inst_);
}

void WasmSandbox::invoke_void_guarded(
    void* fn,
    uint32_t argc,
    uint32_t* argv,
    const char* label) {
    wasm_runtime_clear_exception(module_inst_);
    bool ok = false;
    {
        WatchdogScope wd(module_inst_, tick_timeout_ms_, timed_out_);
        ok = wasm_runtime_call_wasm(exec_env_, fn, argc, argv);
    }
    if (!ok) {
        if (timed_out_.load(std::memory_order_relaxed)) {
            throw SandboxError(SandboxError::Kind::Timeout,
                               std::string(label) + " timed out after " +
                                   std::to_string(tick_timeout_ms_) + " ms",
                               tick_timeout_ms_);
        }
        const char* exc = wasm_runtime_get_exception(module_inst_);
        throw SandboxError(SandboxError::Kind::Wasm,
                           exc ? exc : (std::string(label) + " trapped"));
    }
}

void WasmSandbox::mount_app(
    const std::string& instance_id,
    const std::string& user_id,
    const std::string& display_name,
    const std::string& channel_id) {
    mount_app_with_features(
        instance_id, user_id, display_name, channel_id,
        {"surface2d", "wasm_compute", "chat_card_post", "sfu_audio_meter", "sfu_remote_video", "payments"});
}

void WasmSandbox::mount_app_with_features(
    const std::string& instance_id,
    const std::string& user_id,
    const std::string& display_name,
    const std::string& channel_id,
    const std::vector<std::string>& supported_features,
    std::string_view platform_name) {
    JsonValue cfg = JsonValue::object();
    cfg.set("instanceId", JsonValue(instance_id));
    cfg.set("platform", JsonValue(std::string(platform_name)));
    cfg.set("hostVersion", JsonValue("2.4.0"));
    JsonValue feat_arr = JsonValue::array();
    for (const auto& f : supported_features) feat_arr.push_back(JsonValue(f));
    cfg.set("supportedFeatures", std::move(feat_arr));
    JsonValue user = JsonValue::object();
    user.set("scopedId", JsonValue(user_id));
    user.set("displayName", JsonValue(display_name));
    cfg.set("user", std::move(user));
    JsonValue channel = JsonValue::object();
    channel.set("scopedId", JsonValue(channel_id));
    channel.set("type", JsonValue("channel"));
    cfg.set("channel", std::move(channel));

    std::string json_str = cfg.dump(false);
    uint32_t ptr = guest_alloc_and_copy(
        reinterpret_cast<const uint8_t*>(json_str.data()),
        json_str.size());
    uint32_t argv[2] = {ptr, static_cast<uint32_t>(json_str.size())};
    try {
        invoke_void_guarded(fn_mount_, 2, argv, "capp_mount");
    } catch (...) {
        guest_dealloc(ptr, static_cast<uint32_t>(json_str.size()));
        throw;
    }
    guest_dealloc(ptr, static_cast<uint32_t>(json_str.size()));
}

void WasmSandbox::receive_host_message(const uint8_t* bytes, size_t len) {
    uint32_t ptr = guest_alloc_and_copy(bytes, len);
    uint32_t argv[2] = {ptr, static_cast<uint32_t>(len)};
    try {
        invoke_void_guarded(fn_on_host_message_, 2, argv, "capp_on_host_message");
    } catch (...) {
        guest_dealloc(ptr, static_cast<uint32_t>(len));
        throw;
    }
    guest_dealloc(ptr, static_cast<uint32_t>(len));
}

void WasmSandbox::call_void_export(const char* name) {
    if (!name) return;
    void* fn = wasm_runtime_lookup_function(module_inst_, name);
    if (!fn) {
        throw SandboxError(SandboxError::Kind::Wasm, std::string("Missing Wasm export: ") + name);
    }
    invoke_void_guarded(fn, 0, nullptr, name);
}

bool WasmSandbox::push_commit(std::vector<uint8_t> bytes) {
    static constexpr size_t kMaxQueuedCommits = 64;
    static constexpr size_t kMaxQueuedTotalBytes = 8 * 1024 * 1024;
    std::lock_guard<std::mutex> lock(mu_);
    if (commits_.size() >= kMaxQueuedCommits ||
        bytes.size() > kMaxQueuedTotalBytes ||
        commits_bytes_ > kMaxQueuedTotalBytes - bytes.size()) {
        return false;
    }
    commits_bytes_ += bytes.size();
    commits_.push_back(std::move(bytes));
    return true;
}

bool WasmSandbox::push_cap_call(std::vector<uint8_t> bytes) {
    static constexpr size_t kMaxQueuedCapCalls = 128;
    static constexpr size_t kMaxQueuedTotalBytes = 8 * 1024 * 1024;
    std::lock_guard<std::mutex> lock(mu_);
    if (cap_calls_.size() >= kMaxQueuedCapCalls ||
        bytes.size() > kMaxQueuedTotalBytes ||
        cap_calls_bytes_ > kMaxQueuedTotalBytes - bytes.size()) {
        return false;
    }
    cap_calls_bytes_ += bytes.size();
    cap_calls_.push_back(std::move(bytes));
    return true;
}

bool WasmSandbox::push_surface_frame(std::vector<uint8_t> bytes) {
    static constexpr size_t kMaxQueuedSurfaceFrames = 64;
    static constexpr size_t kMaxQueuedTotalBytes = 8 * 1024 * 1024;
    std::lock_guard<std::mutex> lock(mu_);
    if (surface_frames_.size() >= kMaxQueuedSurfaceFrames ||
        bytes.size() > kMaxQueuedTotalBytes ||
        surface_frames_bytes_ > kMaxQueuedTotalBytes - bytes.size()) {
        return false;
    }
    surface_frames_bytes_ += bytes.size();
    surface_frames_.push_back(std::move(bytes));
    return true;
}

void WasmSandbox::push_log(std::string level, std::string msg) {
    static constexpr size_t kMaxLogEntries = 256;
    if (msg.size() > kMaxLogMsgBytes) msg.resize(kMaxLogMsgBytes);
    std::lock_guard<std::mutex> lock(mu_);
    if (logs_.size() >= kMaxLogEntries) {
        logs_.erase(logs_.begin());
    }
    logs_.emplace_back(std::move(level), std::move(msg));
}

std::vector<std::vector<uint8_t>> WasmSandbox::drain_commits() {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<std::vector<uint8_t>> out;
    out.swap(commits_);
    commits_bytes_ = 0;
    return out;
}

std::vector<std::vector<uint8_t>> WasmSandbox::drain_cap_calls() {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<std::vector<uint8_t>> out;
    out.swap(cap_calls_);
    cap_calls_bytes_ = 0;
    return out;
}

std::vector<std::vector<uint8_t>> WasmSandbox::drain_surface_frames() {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<std::vector<uint8_t>> out;
    out.swap(surface_frames_);
    surface_frames_bytes_ = 0;
    return out;
}

std::vector<std::pair<std::string, std::string>> WasmSandbox::logs() const {
    std::lock_guard<std::mutex> lock(mu_);
    return logs_;
}

uint64_t WasmSandbox::clock_ms() const {
    std::lock_guard<std::mutex> lock(mu_);
    return clock_ms_;
}

void WasmSandbox::sync_clock(uint64_t elapsed_ms) {
    std::lock_guard<std::mutex> lock(mu_);
    if (elapsed_ms > clock_ms_) clock_ms_ = elapsed_ms;
}

bool WasmSandbox::schedule_timer(uint32_t id, uint64_t delay_ms, bool repeat) {
    static constexpr size_t kMaxTimers = 64;
    static constexpr uint64_t kMaxDelayMs = 3'600'000ULL;
    uint64_t clamped = std::min(delay_ms, kMaxDelayMs);
    if (repeat) clamped = std::max<uint64_t>(clamped, 50ULL);
    std::lock_guard<std::mutex> lock(mu_);
    if (timers_.size() >= kMaxTimers && timers_.count(id) == 0) {
        return false;
    }
    uint64_t due = (clock_ms_ > UINT64_MAX - clamped) ? UINT64_MAX : (clock_ms_ + clamped);
    timers_[id] = ScheduledTimer{id, due, clamped, repeat};
    return true;
}

void WasmSandbox::cancel_timer(uint32_t id) {
    std::lock_guard<std::mutex> lock(mu_);
    timers_.erase(id);
}

int64_t WasmSandbox::next_timer_delay_ms() const {
    std::lock_guard<std::mutex> lock(mu_);
    if (timers_.empty()) return -1;
    uint64_t min_due = UINT64_MAX;
    for (const auto& kv : timers_) {
        if (kv.second.due_ms < min_due) min_due = kv.second.due_ms;
    }
    if (min_due <= clock_ms_) return 0;
    uint64_t delta = min_due - clock_ms_;
    return static_cast<int64_t>(std::min<uint64_t>(delta, static_cast<uint64_t>(INT64_MAX)));
}

int32_t WasmSandbox::tick_timers(uint64_t elapsed_ms) {
    static constexpr int32_t kMaxFiresPerTick = 64;
    std::vector<uint32_t> due_ids;
    {
        std::lock_guard<std::mutex> lock(mu_);
        if (elapsed_ms > clock_ms_) clock_ms_ = elapsed_ms;
        std::vector<std::pair<uint64_t, uint32_t>> due;
        for (const auto& kv : timers_) {
            if (kv.second.due_ms <= clock_ms_) {
                due.emplace_back(kv.second.due_ms, kv.first);
            }
        }
        std::sort(due.begin(), due.end());
        for (const auto& item : due) {
            if (static_cast<int32_t>(due_ids.size()) >= kMaxFiresPerTick) break;
            uint32_t id = item.second;
            auto it = timers_.find(id);
            if (it == timers_.end()) continue;
            due_ids.push_back(id);
            if (it->second.repeat) {
                uint64_t iv = std::max<uint64_t>(it->second.interval_ms, 50ULL);
                it->second.due_ms = (clock_ms_ > UINT64_MAX - iv) ? UINT64_MAX : (clock_ms_ + iv);
            } else {
                timers_.erase(it);
            }
        }
    }

    last_tick_had_exception_ = false;
    if (due_ids.empty() || !fn_on_timer_) return 0;

    int32_t fired = 0;
    for (uint32_t id : due_ids) {
        uint32_t argv[1] = {id};
        try {
            invoke_void_guarded(fn_on_timer_, 1, argv, "capp_on_timer");
            ++fired;
        } catch (const SandboxError& e) {
            if (e.kind == SandboxError::Kind::Timeout) {
                throw;
            }
            last_tick_had_exception_ = true;
            push_log("error", e.what());
        }
    }
    return fired;
}

}  // namespace mezon::capp
