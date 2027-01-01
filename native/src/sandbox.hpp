#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>
#include <map>
#include <mutex>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

struct WASMModuleCommon;
struct WASMModuleInstanceCommon;
struct WASMExecEnv;

namespace mezon::capp {

class SandboxError : public std::runtime_error {
public:
    enum class Kind { Wasm, Timeout };
    Kind kind;
    uint64_t timeout_ms = 0;

    SandboxError(Kind k, const std::string& msg, uint64_t tmo = 0)
        : std::runtime_error(msg), kind(k), timeout_ms(tmo) {}
};

class WasmSandbox {
public:
    WasmSandbox(std::vector<uint8_t> wasm_bytes, size_t max_heap_bytes, uint64_t tick_timeout_ms);
    ~WasmSandbox();

    WasmSandbox(const WasmSandbox&) = delete;
    WasmSandbox& operator=(const WasmSandbox&) = delete;

    void mount_app(
        const std::string& instance_id,
        const std::string& user_id,
        const std::string& display_name,
        const std::string& channel_id);

    void mount_app_with_features(
        const std::string& instance_id,
        const std::string& user_id,
        const std::string& display_name,
        const std::string& channel_id,
        const std::vector<std::string>& supported_features,
        std::string_view platform_name = "desktop");

    void receive_host_message(const uint8_t* bytes, size_t len);
    void receive_host_message(const std::vector<uint8_t>& bytes) {
        receive_host_message(bytes.data(), bytes.size());
    }

    void call_void_export(const char* name);

    std::vector<std::vector<uint8_t>> drain_commits();
    std::vector<std::vector<uint8_t>> drain_cap_calls();
    std::vector<std::vector<uint8_t>> drain_surface_frames();
    std::vector<std::pair<std::string, std::string>> logs() const;

    void sync_clock(uint64_t elapsed_ms);
    int32_t tick_timers(uint64_t elapsed_ms);
    int64_t next_timer_delay_ms() const;
    bool last_tick_had_exception() const { return last_tick_had_exception_; }

    // Internal callbacks invoked by "mezon" WAMR host imports
    bool push_commit(std::vector<uint8_t> bytes);
    bool push_cap_call(std::vector<uint8_t> bytes);
    bool push_surface_frame(std::vector<uint8_t> bytes);
    void push_log(std::string level, std::string msg);
    bool schedule_timer(uint32_t id, uint64_t delay_ms, bool repeat);
    void cancel_timer(uint32_t id);
    uint64_t clock_ms() const;

private:
    struct ScheduledTimer {
        uint32_t id = 0;
        uint64_t due_ms = 0;
        uint64_t interval_ms = 0;
        bool repeat = false;
    };

    // Keep raw_bytes_ declared before WAMR handles or destroyed strictly after them.
    std::vector<uint8_t> raw_bytes_;
    WASMModuleCommon* module_ = nullptr;
    WASMModuleInstanceCommon* module_inst_ = nullptr;
    WASMExecEnv* exec_env_ = nullptr;
    void* fn_alloc_ = nullptr;
    void* fn_dealloc_ = nullptr;
    void* fn_mount_ = nullptr;
    void* fn_on_host_message_ = nullptr;
    void* fn_on_timer_ = nullptr;
    void* fn_unmount_ = nullptr;

    uint64_t tick_timeout_ms_ = 50;
    std::atomic<bool> timed_out_{false};

    mutable std::mutex mu_;
    std::vector<std::vector<uint8_t>> commits_;
    size_t commits_bytes_ = 0;
    std::vector<std::vector<uint8_t>> cap_calls_;
    size_t cap_calls_bytes_ = 0;
    std::vector<std::vector<uint8_t>> surface_frames_;
    size_t surface_frames_bytes_ = 0;
    std::vector<std::pair<std::string, std::string>> logs_;
    uint64_t clock_ms_ = 0;
    bool last_tick_had_exception_ = false;
    std::map<uint32_t, ScheduledTimer> timers_;

    uint32_t guest_alloc_and_copy(const uint8_t* data, size_t len);
    void guest_dealloc(uint32_t ptr, uint32_t len);
    void invoke_void_guarded(void* fn, uint32_t argc, uint32_t* argv, const char* label);
};

// Free callbacks called by WAMR native symbol registrations in wamr_runtime.cpp
int32_t wasm_host_send_commit(WASMExecEnv* exec_env, int32_t ptr, int32_t len);
int32_t wasm_host_send_cap_call(WASMExecEnv* exec_env, int32_t ptr, int32_t len);
int32_t wasm_host_send_surface_frame(WASMExecEnv* exec_env, int32_t ptr, int32_t len);
void wasm_host_log(WASMExecEnv* exec_env, int32_t level, int32_t ptr, int32_t len);
int32_t wasm_host_schedule_timer(WASMExecEnv* exec_env, int32_t timer_id, int32_t delay_ms, int32_t repeat);
void wasm_host_cancel_timer(WASMExecEnv* exec_env, int32_t timer_id);
int32_t wasm_host_random_bytes(WASMExecEnv* exec_env, int32_t ptr, int32_t len);
int64_t wasm_host_now_ms(WASMExecEnv* exec_env);

}  // namespace mezon::capp
