#include "wamr_runtime.hpp"

#include "sandbox.hpp"

#include "wasm_export.h"

#include <algorithm>
#include <condition_variable>
#include <cstring>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

namespace mezon::capp {

namespace {

inline constexpr uint8_t WASM_MAGIC[4] = {0x00, 0x61, 0x73, 0x6D};

uint32_t read_leb_u32(const uint8_t* data, size_t len, size_t& pos) {
    uint32_t res = 0;
    uint32_t shift = 0;
    while (true) {
        if (pos >= len) {
            throw std::runtime_error("Unexpected EOF while parsing Wasm LEB128 u32");
        }
        uint8_t b = data[pos++];
        if (shift >= 35) {
            throw std::runtime_error("LEB128 u32 overflow in Wasm binary");
        }
        res |= static_cast<uint32_t>(b & 0x7Fu) << shift;
        if ((b & 0x80u) == 0) {
            return res;
        }
        shift += 7;
    }
}

class WasmWatchdog {
public:
    static WasmWatchdog& instance() {
        static WasmWatchdog wd;
        return wd;
    }

    uint64_t arm(wasm_module_inst_t inst, uint64_t timeout_ms, std::atomic<bool>& timed_out) {
        if (!inst) return 0;
        timed_out.store(false, std::memory_order_relaxed);
        uint64_t clamped_ms = std::max<uint64_t>(1, timeout_ms);
        auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(clamped_ms);
        std::lock_guard<std::mutex> lock(mu_);
        uint64_t id = next_id_++;
        entries_.push_back(Entry{id, inst, deadline, &timed_out, false});
        cv_.notify_one();
        return id;
    }

    void disarm(uint64_t id) {
        if (id == 0) return;
        std::lock_guard<std::mutex> lock(mu_);
        entries_.erase(
            std::remove_if(entries_.begin(), entries_.end(),
                           [id](const Entry& e) { return e.id == id; }),
            entries_.end());
    }

private:
    struct Entry {
        uint64_t id = 0;
        wasm_module_inst_t inst = nullptr;
        std::chrono::steady_clock::time_point deadline;
        std::atomic<bool>* timed_out = nullptr;
        bool terminated = false;
    };

    WasmWatchdog() {
        thread_ = std::thread([this]() { run(); });
    }

    ~WasmWatchdog() {
        {
            std::lock_guard<std::mutex> lock(mu_);
            stopping_ = true;
            cv_.notify_all();
        }
        if (thread_.joinable()) {
            thread_.join();
        }
    }

    void run() {
        std::unique_lock<std::mutex> lock(mu_);
        while (!stopping_) {
            if (entries_.empty()) {
                cv_.wait(lock, [this]() { return stopping_ || !entries_.empty(); });
                continue;
            }
            auto now = std::chrono::steady_clock::now();
            auto next_wakeup = now + std::chrono::seconds(60);
            bool has_pending = false;

            for (auto& e : entries_) {
                if (e.terminated) continue;
                if (now >= e.deadline) {
                    e.terminated = true;
                    e.timed_out->store(true, std::memory_order_relaxed);
                    // Terminate while holding mu_ so ~WatchdogScope() cannot return before this finishes.
                    wasm_runtime_terminate(e.inst);
                } else {
                    has_pending = true;
                    if (e.deadline < next_wakeup) {
                        next_wakeup = e.deadline;
                    }
                }
            }

            if (stopping_) break;
            if (!has_pending) {
                cv_.wait(lock);
            } else {
                cv_.wait_until(lock, next_wakeup);
            }
        }
    }

    std::mutex mu_;
    std::condition_variable cv_;
    std::vector<Entry> entries_;
    uint64_t next_id_ = 1;
    bool stopping_ = false;
    std::thread thread_;
};

std::once_flag g_wamr_init_once;
bool g_wamr_init_ok = false;
std::string g_wamr_init_error;

// Host import callbacks registered under module "mezon" — routed via custom_data to WasmSandbox.
int32_t mezon_import_send_commit(wasm_exec_env_t exec_env, int32_t ptr, int32_t len) {
    return wasm_host_send_commit(exec_env, ptr, len);
}
int32_t mezon_import_send_cap_call(wasm_exec_env_t exec_env, int32_t ptr, int32_t len) {
    return wasm_host_send_cap_call(exec_env, ptr, len);
}
int32_t mezon_import_send_surface_frame(wasm_exec_env_t exec_env, int32_t ptr, int32_t len) {
    return wasm_host_send_surface_frame(exec_env, ptr, len);
}
void mezon_import_log(wasm_exec_env_t exec_env, int32_t level, int32_t ptr, int32_t len) {
    wasm_host_log(exec_env, level, ptr, len);
}
int32_t mezon_import_schedule_timer(wasm_exec_env_t exec_env, int32_t timer_id, int32_t delay_ms, int32_t repeat) {
    return wasm_host_schedule_timer(exec_env, timer_id, delay_ms, repeat);
}
void mezon_import_cancel_timer(wasm_exec_env_t exec_env, int32_t timer_id) {
    wasm_host_cancel_timer(exec_env, timer_id);
}
int32_t mezon_import_random_bytes(wasm_exec_env_t exec_env, int32_t ptr, int32_t len) {
    return wasm_host_random_bytes(exec_env, ptr, len);
}
int64_t mezon_import_now_ms(wasm_exec_env_t exec_env) {
    return wasm_host_now_ms(exec_env);
}

NativeSymbol g_mezon_native_symbols[] = {
    {"send_commit", reinterpret_cast<void*>(mezon_import_send_commit), "(ii)i", nullptr},
    {"send_cap_call", reinterpret_cast<void*>(mezon_import_send_cap_call), "(ii)i", nullptr},
    {"send_surface_frame", reinterpret_cast<void*>(mezon_import_send_surface_frame), "(ii)i", nullptr},
    {"log", reinterpret_cast<void*>(mezon_import_log), "(iii)", nullptr},
    {"schedule_timer", reinterpret_cast<void*>(mezon_import_schedule_timer), "(iii)i", nullptr},
    {"cancel_timer", reinterpret_cast<void*>(mezon_import_cancel_timer), "(i)", nullptr},
    {"random_bytes", reinterpret_cast<void*>(mezon_import_random_bytes), "(ii)i", nullptr},
    {"now_ms", reinterpret_cast<void*>(mezon_import_now_ms), "()I", nullptr},
};

}  // namespace

const char* wamr_engine_mode() {
#ifdef MEZON_WASM_ENGINE_MODE
    return MEZON_WASM_ENGINE_MODE;
#elif defined(WASM_ENABLE_FAST_JIT) && WASM_ENABLE_FAST_JIT != 0
    return "wamr-fast-jit";
#else
    return "wamr-fast-interp";
#endif
}

void ensure_wamr_initialized() {
    std::call_once(g_wamr_init_once, []() {
        RuntimeInitArgs init_args;
        std::memset(&init_args, 0, sizeof(init_args));
        init_args.mem_alloc_type = Alloc_With_System_Allocator;
        init_args.native_module_name = "mezon";
        init_args.native_symbols = g_mezon_native_symbols;
        init_args.n_native_symbols = static_cast<uint32_t>(
            sizeof(g_mezon_native_symbols) / sizeof(g_mezon_native_symbols[0]));
        init_args.max_thread_num = 64;
#if defined(WASM_ENABLE_FAST_JIT) && WASM_ENABLE_FAST_JIT != 0
        init_args.running_mode = Mode_Fast_JIT;
#else
        init_args.running_mode = Mode_Interp;
#endif
        if (!wasm_runtime_full_init(&init_args)) {
            g_wamr_init_ok = false;
            g_wamr_init_error = "wasm_runtime_full_init failed";
            return;
        }
        wasm_runtime_set_log_level(WASM_LOG_LEVEL_ERROR);
        g_wamr_init_ok = true;
    });
    if (!g_wamr_init_ok) {
        throw std::runtime_error(g_wamr_init_error.empty() ? "WAMR init failed" : g_wamr_init_error);
    }
}

void validate_wasm_module_limits(
    const uint8_t* bytes,
    size_t len,
    size_t max_bytes,
    uint32_t max_memory_pages) {
    if (!bytes || len < 8 || len > max_bytes) {
        throw std::runtime_error("Invalid Wasm module byte length");
    }
    if (std::memcmp(bytes, WASM_MAGIC, 4) != 0) {
        throw std::runtime_error("Missing Core Wasm \\0asm magic header");
    }
    uint32_t version = static_cast<uint32_t>(bytes[4]) |
                       (static_cast<uint32_t>(bytes[5]) << 8) |
                       (static_cast<uint32_t>(bytes[6]) << 16) |
                       (static_cast<uint32_t>(bytes[7]) << 24);
    if (version != 1) {
        throw std::runtime_error("Unsupported Core Wasm version (expected 1)");
    }

    size_t pos = 8;
    bool seen_sections[13] = {false};
    static constexpr uint32_t kMaxWasmTables = 4;
    static constexpr uint64_t kMaxWasmTableElements = 65536;
    uint64_t total_table_entries = 0;
    while (pos < len) {
        uint8_t sec_id = bytes[pos++];
        uint32_t sec_len = read_leb_u32(bytes, len, pos);
        if (sec_len > len - pos) {
            throw std::runtime_error("Wasm section length exceeds binary size");
        }
        size_t sec_end = pos + sec_len;
        if (sec_id >= 1 && sec_id <= 12) {
            if (seen_sections[sec_id]) {
                throw std::runtime_error("Duplicate Wasm section " + std::to_string(sec_id));
            }
            seen_sections[sec_id] = true;
        }
        if (sec_id == 8) {  // Start section
            throw std::runtime_error("Wasm start section (section 8) is forbidden; use capp_mount");
        }
        if (sec_id == 2) {  // Import section
            size_t ip = pos;
            uint32_t count = read_leb_u32(bytes, sec_end, ip);
            for (uint32_t i = 0; i < count; ++i) {
                uint32_t mod_len = read_leb_u32(bytes, sec_end, ip);
                if (mod_len > sec_end - ip) {
                    throw std::runtime_error("Truncated Wasm import module name");
                }
                ip += mod_len;
                uint32_t field_len = read_leb_u32(bytes, sec_end, ip);
                if (field_len > sec_end - ip) {
                    throw std::runtime_error("Truncated Wasm import field name");
                }
                ip += field_len;
                if (ip >= sec_end) {
                    throw std::runtime_error("Truncated Wasm import kind");
                }
                uint8_t kind = bytes[ip++];
                switch (kind) {
                    case 0:  // function
                        (void)read_leb_u32(bytes, sec_end, ip);
                        break;
                    case 1:  // table
                    case 2:  // memory
                        throw std::runtime_error("Imported Wasm tables/memories are forbidden");
                    case 3:  // global (valtype + mutability)
                        if (sec_end - ip < 2) {
                            throw std::runtime_error("Truncated Wasm global import");
                        }
                        ip += 2;
                        break;
                    case 4:  // tag (attribute + type_idx)
                        if (ip >= sec_end) {
                            throw std::runtime_error("Truncated Wasm tag import");
                        }
                        ++ip;
                        (void)read_leb_u32(bytes, sec_end, ip);
                        break;
                    default:
                        throw std::runtime_error("Unsupported Wasm import kind");
                }
            }
            if (ip != sec_end) {
                throw std::runtime_error("Trailing bytes in Wasm import section");
            }
        }
        if (sec_id == 4) {  // Table section (tabletype := reftype limits)
            size_t tp = pos;
            uint32_t count = read_leb_u32(bytes, sec_end, tp);
            if (count > kMaxWasmTables) {
                throw std::runtime_error("Wasm table count exceeds ceiling (" +
                                         std::to_string(count) + " > " +
                                         std::to_string(kMaxWasmTables) + ")");
            }
            for (uint32_t i = 0; i < count; ++i) {
                if (tp >= sec_end) {
                    throw std::runtime_error("Truncated Wasm table reftype");
                }
                uint8_t reftype = bytes[tp++];
                if (reftype != 0x70u && reftype != 0x6Fu) {
                    throw std::runtime_error("Unsupported Wasm table reftype");
                }
                if (tp >= sec_end) {
                    throw std::runtime_error("Truncated Wasm table limits");
                }
                uint8_t flags = bytes[tp++];
                if ((flags & ~0x01u) != 0) {
                    throw std::runtime_error("Unsupported Wasm table flags");
                }
                uint32_t init_entries = read_leb_u32(bytes, sec_end, tp);
                uint32_t effective_entries = init_entries;
                if (flags & 0x01u) {
                    uint32_t max_entries = read_leb_u32(bytes, sec_end, tp);
                    if (max_entries < init_entries) {
                        throw std::runtime_error("Wasm table max entries < initial entries");
                    }
                    if (max_entries > kMaxWasmTableElements) {
                        throw std::runtime_error("Wasm table max entries exceeds ceiling (" +
                                                 std::to_string(max_entries) + " > " +
                                                 std::to_string(kMaxWasmTableElements) + ")");
                    }
                    effective_entries = max_entries;
                }
                if (init_entries > kMaxWasmTableElements) {
                    throw std::runtime_error("Wasm table initial entries exceeds ceiling (" +
                                             std::to_string(init_entries) + " > " +
                                             std::to_string(kMaxWasmTableElements) + ")");
                }
                total_table_entries += effective_entries;
                if (total_table_entries > kMaxWasmTableElements) {
                    throw std::runtime_error("Cumulative Wasm table entries exceed ceiling");
                }
            }
            if (tp != sec_end) {
                throw std::runtime_error("Trailing bytes in Wasm table section");
            }
        }
        if (sec_id == 5) {  // Memory section
            size_t sp = pos;
            uint32_t count = read_leb_u32(bytes, sec_end, sp);
            if (count > 1) {
                throw std::runtime_error("Multiple Wasm memories are not supported");
            }
            for (uint32_t i = 0; i < count; ++i) {
                if (sp >= sec_end) {
                    throw std::runtime_error("Truncated Wasm memory limits");
                }
                uint8_t flags = bytes[sp++];
                if ((flags & ~0x01u) != 0) {
                    throw std::runtime_error("Unsupported Wasm memory flags");
                }
                uint32_t init_pages = read_leb_u32(bytes, sec_end, sp);
                if (flags & 0x01u) {
                    uint32_t max_pages = read_leb_u32(bytes, sec_end, sp);
                    if (max_pages < init_pages) {
                        throw std::runtime_error("Wasm memory max pages < initial pages");
                    }
                }
                if (init_pages > max_memory_pages) {
                    throw std::runtime_error(
                        "Wasm initial memory exceeds ceiling (" +
                        std::to_string(init_pages) + " > " +
                        std::to_string(max_memory_pages) + " pages)");
                }
            }
        }
        pos = sec_end;
    }
}

WatchdogScope::WatchdogScope(
    wasm_module_inst_t inst,
    uint64_t timeout_ms,
    std::atomic<bool>& timed_out_flag)
    : id_(WasmWatchdog::instance().arm(inst, timeout_ms, timed_out_flag)) {}

WatchdogScope::~WatchdogScope() {
    WasmWatchdog::instance().disarm(id_);
}

}  // namespace mezon::capp
