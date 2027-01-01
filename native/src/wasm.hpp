#pragma once

#include <cstdint>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace mezon::capp {

inline constexpr size_t DEFAULT_WASM_MAX_BYTES = 4 * 1024 * 1024;
inline constexpr uint64_t DEFAULT_WASM_FUEL = 5'000'000;

class WasmError : public std::runtime_error {
public:
    enum class Kind { InvalidModule, FuelExhausted, Runtime };
    Kind kind;
    WasmError(Kind k, const std::string& msg) : std::runtime_error(msg), kind(k) {}
};

struct CompiledWasmModule;

/// Lazy zero-import Core Wasm compute engine backed by WAMR (Option 2 Fast-JIT / Fast-Interpreter).
class WasmComputeEngine {
public:
    WasmComputeEngine(std::vector<uint8_t> raw_bytes, size_t max_bytes, uint64_t fuel_limit);
    WasmComputeEngine(WasmComputeEngine&& o) noexcept;
    WasmComputeEngine& operator=(WasmComputeEngine&& o) noexcept;
    ~WasmComputeEngine();

    static WasmComputeEngine new_lazy(
        std::vector<uint8_t> raw_bytes, size_t max_bytes, uint64_t fuel_limit) {
        return WasmComputeEngine(std::move(raw_bytes), max_bytes, fuel_limit);
    }

    bool is_loaded() const;
    std::vector<uint8_t> invoke(std::string_view fn_name, const uint8_t* input, size_t input_len) const;
    std::vector<uint8_t> invoke(std::string_view fn_name, const std::vector<uint8_t>& input) const {
        return invoke(fn_name, input.data(), input.size());
    }

private:
    std::vector<uint8_t> raw_bytes_;
    size_t max_bytes_;
    uint64_t fuel_limit_;
    mutable std::mutex mu_;
    mutable std::shared_ptr<const CompiledWasmModule> compiled_;

    std::shared_ptr<const CompiledWasmModule> ensure_compiled() const;
};

}  // namespace mezon::capp
