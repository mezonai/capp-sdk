#include "wasm.hpp"

#include "wamr_runtime.hpp"

#include "wasm_export.h"

#include <algorithm>
#include <atomic>
#include <cstring>

namespace mezon::capp {

namespace {

inline constexpr uint32_t MAX_WASM_MEMORY_PAGES = 256;  // 16 MiB cap
inline constexpr uint32_t kComputeStackSize = 64 * 1024;

uint64_t timeout_ms_from_fuel(uint64_t fuel_limit) {
    // Map fuel budget to a deterministic watchdog ceiling (25 ms .. 250 ms)
    return std::clamp<uint64_t>(fuel_limit / 2000ULL, 25ULL, 250ULL);
}

}  // namespace

struct CompiledWasmModule {
    std::vector<uint8_t> bytes;
    wasm_module_t module = nullptr;

    CompiledWasmModule(const std::vector<uint8_t>& raw, size_t max_bytes) : bytes(raw) {
        ensure_wamr_initialized();
        try {
            validate_wasm_module_limits(bytes.data(), bytes.size(), max_bytes, MAX_WASM_MEMORY_PAGES);
        } catch (const std::exception& e) {
            throw WasmError(WasmError::Kind::InvalidModule, e.what());
        }

        char err_buf[256] = {0};
        module = wasm_runtime_load(
            bytes.data(),
            static_cast<uint32_t>(bytes.size()),
            err_buf,
            sizeof(err_buf));
        if (!module) {
            throw WasmError(WasmError::Kind::InvalidModule,
                            err_buf[0] ? err_buf : "wasm_runtime_load failed");
        }

        // Strict zero-import policy for integrity.wasm_compute (blocks even "mezon").
        int32_t import_count = wasm_runtime_get_import_count(module);
        if (import_count != 0) {
            wasm_runtime_unload(module);
            module = nullptr;
            throw WasmError(WasmError::Kind::InvalidModule,
                            "Ambient Wasm imports are forbidden in wasm_compute modules");
        }
    }

    ~CompiledWasmModule() {
        if (module) {
            wasm_runtime_unload(module);
            module = nullptr;
        }
    }

    CompiledWasmModule(const CompiledWasmModule&) = delete;
    CompiledWasmModule& operator=(const CompiledWasmModule&) = delete;
};

WasmComputeEngine::WasmComputeEngine(
    std::vector<uint8_t> raw_bytes, size_t max_bytes, uint64_t fuel_limit)
    : raw_bytes_(std::move(raw_bytes)),
      max_bytes_(max_bytes == 0 ? DEFAULT_WASM_MAX_BYTES : max_bytes),
      fuel_limit_(fuel_limit == 0 ? DEFAULT_WASM_FUEL : fuel_limit) {}

WasmComputeEngine::WasmComputeEngine(WasmComputeEngine&& o) noexcept
    : raw_bytes_(std::move(o.raw_bytes_)),
      max_bytes_(o.max_bytes_),
      fuel_limit_(o.fuel_limit_) {
    std::lock_guard<std::mutex> lock(o.mu_);
    compiled_ = std::move(o.compiled_);
}

WasmComputeEngine& WasmComputeEngine::operator=(WasmComputeEngine&& o) noexcept {
    if (this != &o) {
        std::scoped_lock lock(mu_, o.mu_);
        raw_bytes_ = std::move(o.raw_bytes_);
        max_bytes_ = o.max_bytes_;
        fuel_limit_ = o.fuel_limit_;
        compiled_ = std::move(o.compiled_);
    }
    return *this;
}

WasmComputeEngine::~WasmComputeEngine() = default;

bool WasmComputeEngine::is_loaded() const {
    std::lock_guard<std::mutex> lock(mu_);
    return compiled_ != nullptr;
}

std::shared_ptr<const CompiledWasmModule> WasmComputeEngine::ensure_compiled() const {
    std::lock_guard<std::mutex> lock(mu_);
    if (!compiled_) {
        compiled_ = std::make_shared<CompiledWasmModule>(raw_bytes_, max_bytes_);
    }
    return compiled_;
}

std::vector<uint8_t> WasmComputeEngine::invoke(
    std::string_view fn_name, const uint8_t* input, size_t input_len) const {
    auto mod = ensure_compiled();

    InstantiationArgs2* args = nullptr;
    if (!wasm_runtime_instantiation_args_create(&args) || !args) {
        throw WasmError(WasmError::Kind::Runtime, "Failed to allocate WAMR InstantiationArgs2");
    }
    wasm_runtime_instantiation_args_set_default_stack_size(args, kComputeStackSize);
    wasm_runtime_instantiation_args_set_host_managed_heap_size(args, 0);
    wasm_runtime_instantiation_args_set_max_memory_pages(args, MAX_WASM_MEMORY_PAGES);

    char err_buf[256] = {0};
    wasm_module_inst_t inst = wasm_runtime_instantiate_ex2(mod->module, args, err_buf, sizeof(err_buf));
    wasm_runtime_instantiation_args_destroy(args);
    if (!inst) {
        throw WasmError(WasmError::Kind::InvalidModule,
                        err_buf[0] ? err_buf : "wasm_runtime_instantiate_ex2 failed");
    }

    wasm_exec_env_t exec_env = nullptr;
    struct CleanupGuard {
        wasm_module_inst_t& inst;
        wasm_exec_env_t& env;
        ~CleanupGuard() {
            if (env) wasm_runtime_destroy_exec_env(env);
            if (inst) wasm_runtime_deinstantiate(inst);
        }
    } guard{inst, exec_env};

#if defined(WASM_ENABLE_FAST_JIT) && WASM_ENABLE_FAST_JIT != 0
    wasm_runtime_set_running_mode(inst, Mode_Fast_JIT);
#else
    wasm_runtime_set_running_mode(inst, Mode_Interp);
#endif

    if (!wasm_runtime_get_default_memory(inst)) {
        throw WasmError(WasmError::Kind::InvalidModule, "Wasm module missing 'memory' export");
    }
    auto* fn_alloc = wasm_runtime_lookup_function(inst, "alloc");
    if (!fn_alloc) {
        throw WasmError(WasmError::Kind::InvalidModule, "Missing alloc(i32)->i32");
    }
    std::string fn_key(fn_name);
    auto* fn_target = wasm_runtime_lookup_function(inst, fn_key.c_str());
    if (!fn_target) {
        throw WasmError(WasmError::Kind::Runtime, "Missing compute fn '" + fn_key + "'");
    }
    auto* fn_dealloc = wasm_runtime_lookup_function(inst, "dealloc");

    exec_env = wasm_runtime_create_exec_env(inst, kComputeStackSize);
    if (!exec_env) {
        throw WasmError(WasmError::Kind::Runtime, "wasm_exec_env_create failed");
    }

    uint64_t timeout_ms = timeout_ms_from_fuel(fuel_limit_);
    std::atomic<bool> timed_out{false};
    WatchdogScope wd(inst, timeout_ms, timed_out);

    int32_t in_len = static_cast<int32_t>(input_len);
    int32_t out_cap = static_cast<int32_t>(
        std::min<size_t>(std::max<size_t>(input_len * 2, 65536), 1024 * 1024));

    auto call_checked = [&](wasm_function_inst_t fn, uint32_t argc, uint32_t* argv, const char* what) {
        wasm_runtime_clear_exception(inst);
        if (!wasm_runtime_call_wasm(exec_env, fn, argc, argv)) {
            if (timed_out.load(std::memory_order_relaxed)) {
                throw WasmError(WasmError::Kind::FuelExhausted, "Core Wasm fuel/timeout budget exhausted");
            }
            const char* exc = wasm_runtime_get_exception(inst);
            throw WasmError(WasmError::Kind::Runtime, exc ? exc : (std::string(what) + " trapped"));
        }
    };

    uint32_t in_ptr = 0;
    if (in_len > 0) {
        uint32_t a_argv[1] = {static_cast<uint32_t>(in_len)};
        call_checked(fn_alloc, 1, a_argv, "alloc");
        in_ptr = a_argv[0];
    }
    uint32_t out_ptr = 0;
    {
        uint32_t a_argv[1] = {static_cast<uint32_t>(out_cap)};
        call_checked(fn_alloc, 1, a_argv, "alloc");
        out_ptr = a_argv[0];
    }

    uint64_t mem_bytes = 0;
    {
        wasm_memory_inst_t def_mem = wasm_runtime_get_default_memory(inst);
        if (!def_mem) {
            throw WasmError(WasmError::Kind::Runtime, "Wasm module missing default memory");
        }
        mem_bytes = wasm_memory_get_cur_page_count(def_mem) * 65536ULL;
    }
    if (out_ptr == 0 || static_cast<uint64_t>(out_ptr) >= mem_bytes ||
        !wasm_runtime_validate_app_addr(inst, out_ptr, 1)) {
        throw WasmError(WasmError::Kind::Runtime, "alloc_out returned OOB pointer");
    }
    int32_t bounded_out_cap = static_cast<int32_t>(
        std::min<uint64_t>(static_cast<uint64_t>(out_cap), mem_bytes - static_cast<uint64_t>(out_ptr)));
    if (in_len > 0) {
        if (!wasm_runtime_validate_app_addr(inst, in_ptr, static_cast<uint64_t>(in_len))) {
            throw WasmError(WasmError::Kind::Runtime, "alloc_in returned OOB pointer");
        }
        uint64_t in_start = static_cast<uint64_t>(in_ptr);
        uint64_t in_end = in_start + static_cast<uint64_t>(in_len);
        uint64_t out_start = static_cast<uint64_t>(out_ptr);
        uint64_t out_end = out_start + static_cast<uint64_t>(bounded_out_cap);
        if (in_start < out_end && out_start < in_end) {
            throw WasmError(WasmError::Kind::Runtime, "alloc returned overlapping input/output buffers");
        }
        void* dst = wasm_runtime_addr_app_to_native(inst, in_ptr);
        if (!dst) {
            throw WasmError(WasmError::Kind::Runtime, "alloc_in address translation failed");
        }
        std::memcpy(dst, input, input_len);
    }

    uint32_t f_argv[4] = {in_ptr, static_cast<uint32_t>(in_len), out_ptr, static_cast<uint32_t>(bounded_out_cap)};
    call_checked(fn_target, 4, f_argv, fn_key.c_str());

    int32_t written = static_cast<int32_t>(f_argv[0]);
    if (written < 0 || written > bounded_out_cap ||
        !wasm_runtime_validate_app_addr(inst, out_ptr, static_cast<uint64_t>(written))) {
        throw WasmError(WasmError::Kind::Runtime, "Compute function returned invalid output length");
    }

    std::vector<uint8_t> out_buf;
    if (written > 0) {
        const void* src = wasm_runtime_addr_app_to_native(inst, out_ptr);
        if (!src) {
            throw WasmError(WasmError::Kind::Runtime, "output address translation failed");
        }
        const auto* u8 = static_cast<const uint8_t*>(src);
        out_buf.assign(u8, u8 + written);
    }

    if (fn_dealloc) {
        if (in_len > 0) {
            uint32_t d_argv[2] = {in_ptr, static_cast<uint32_t>(in_len)};
            wasm_runtime_clear_exception(inst);
            (void)wasm_runtime_call_wasm(exec_env, fn_dealloc, 2, d_argv);
        }
        uint32_t d_argv[2] = {out_ptr, static_cast<uint32_t>(out_cap)};
        wasm_runtime_clear_exception(inst);
        (void)wasm_runtime_call_wasm(exec_env, fn_dealloc, 2, d_argv);
    }

    return out_buf;
}

}  // namespace mezon::capp
