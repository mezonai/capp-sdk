#pragma once

#include <atomic>
#include <chrono>
#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

struct JSRuntime;
struct JSContext;

namespace mezon::capp {

struct TimerFireHook;

class SandboxError : public std::runtime_error {
public:
    enum class Kind { Js, Timeout };
    Kind kind;
    uint64_t timeout_ms = 0;

    SandboxError(Kind k, const std::string& msg, uint64_t tmo = 0)
        : std::runtime_error(msg), kind(k), timeout_ms(tmo) {}
};

class QuickJsSandbox {
public:
    QuickJsSandbox(size_t max_heap_bytes, uint64_t tick_timeout_ms);
    ~QuickJsSandbox();

    QuickJsSandbox(const QuickJsSandbox&) = delete;
    QuickJsSandbox& operator=(const QuickJsSandbox&) = delete;

    void eval_script(std::string_view code, const char* filename = "<capp>");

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

    std::vector<std::vector<uint8_t>> drain_commits();
    std::vector<std::vector<uint8_t>> drain_cap_calls();
    std::vector<std::vector<uint8_t>> drain_surface_frames();
    std::vector<std::pair<std::string, std::string>> logs() const;

    void sync_clock(uint64_t elapsed_ms);
    int32_t tick_timers(uint64_t elapsed_ms);
    int64_t next_timer_delay_ms() const;
    bool last_tick_had_exception() const { return last_tick_had_exception_; }

    // Internal callbacks used by C hooks
    bool on_interrupt();
    void push_commit(std::vector<uint8_t> bytes);
    void push_cap_call(std::vector<uint8_t> bytes);
    void push_surface_frame(std::vector<uint8_t> bytes);
    void push_log(std::string level, std::string msg);
    bool schedule_timer(uint32_t id, uint64_t delay_ms, bool repeat);
    void cancel_timer(uint32_t id);
    void set_timer_hook(std::unique_ptr<TimerFireHook> hook);

private:
    struct ScheduledTimer {
        uint32_t id = 0;
        uint64_t due_ms = 0;
        uint64_t interval_ms = 0;
        bool repeat = false;
    };

    JSRuntime* rt_ = nullptr;
    JSContext* ctx_ = nullptr;
    std::chrono::steady_clock::time_point start_time_;
    std::atomic<uint64_t> deadline_ms_{UINT64_MAX};
    std::atomic<bool> timed_out_{false};
    uint64_t tick_timeout_ms_;

    mutable std::mutex mu_;
    std::vector<std::vector<uint8_t>> commits_;
    std::vector<std::vector<uint8_t>> cap_calls_;
    std::vector<std::vector<uint8_t>> surface_frames_;
    std::vector<std::pair<std::string, std::string>> logs_;
    uint64_t clock_ms_ = 0;
    bool last_tick_had_exception_ = false;
    std::map<uint32_t, ScheduledTimer> timers_;
    std::unique_ptr<TimerFireHook> timer_hook_;

    void arm_deadline();
    void disarm_deadline();
    void pump_jobs();
};

}  // namespace mezon::capp
