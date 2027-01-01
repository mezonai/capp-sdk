#pragma once

#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>

struct WASMModuleInstanceCommon;
typedef struct WASMModuleInstanceCommon* wasm_module_inst_t;

namespace mezon::capp {

/// Returns the compile-time WAMR execution mode ("wamr-fast-jit" or "wamr-fast-interp").
const char* wamr_engine_mode();

/// Initializes the process-wide WAMR runtime and registers the "mezon" host import ABI once.
void ensure_wamr_initialized();

/// Validates Core Wasm magic/version, byte length cap, and memory section page caps
/// BEFORE passing bytes to WAMR (guards against WAMR's warning-only init > max_memory_pages).
void validate_wasm_module_limits(
    const uint8_t* bytes,
    size_t len,
    size_t max_bytes,
    uint32_t max_memory_pages);

/// RAII scope registering a live Wasm instance with the background watchdog thread.
/// Calls wasm_runtime_terminate(inst) if execution exceeds timeout_ms.
class WatchdogScope {
public:
    WatchdogScope(wasm_module_inst_t inst, uint64_t timeout_ms, std::atomic<bool>& timed_out_flag);
    ~WatchdogScope();

    WatchdogScope(const WatchdogScope&) = delete;
    WatchdogScope& operator=(const WatchdogScope&) = delete;

private:
    uint64_t id_ = 0;
};

}  // namespace mezon::capp
