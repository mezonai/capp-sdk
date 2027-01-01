cmake_minimum_required(VERSION 3.18)
project(mezon_capp_ffi LANGUAGES C CXX ASM)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_POLICY_VERSION_MINIMUM 3.5 CACHE STRING "Minimum policy version for third-party FetchContent deps")

find_package(OpenSSL REQUIRED)
find_package(Threads REQUIRED)

find_package(zstd QUIET)
if(TARGET zstd::libzstd_shared)
    set(ZSTD_TARGET zstd::libzstd_shared)
elseif(TARGET zstd::libzstd_static)
    set(ZSTD_TARGET zstd::libzstd_static)
else()
    find_path(ZSTD_INCLUDE_DIR zstd.h REQUIRED)
    find_library(ZSTD_LIBRARY zstd REQUIRED)
    add_library(zstd_external UNKNOWN IMPORTED)
    set_target_properties(zstd_external PROPERTIES
        IMPORTED_LOCATION "${ZSTD_LIBRARY}"
        INTERFACE_INCLUDE_DIRECTORIES "${ZSTD_INCLUDE_DIR}"
    )
    set(ZSTD_TARGET zstd_external)
endif()

# ---------------------------------------------------------------------------
# WebAssembly Micro Runtime (WAMR 2.4.6) — Option 2 Hybrid Mode
#   - iOS (or -DMEZON_WASM_FORCE_INTERP=ON): Fast-Interpreter ONLY (zero JIT compiled)
#   - Desktop & Android (x86_64/AMD64, non-Windows): Fast-JIT + Classic Interp
#   - Other non-iOS targets (ARM64/ARM/Windows): Fast-Interpreter
# ---------------------------------------------------------------------------
option(MEZON_WASM_FORCE_INTERP "Force WAMR Fast-Interpreter on all targets" OFF)
set(MEZON_WAMR_ROOT "" CACHE PATH "Optional pre-fetched path to wasm-micro-runtime source tree")

if(MEZON_WAMR_ROOT STREQUAL "")
    include(FetchContent)
    FetchContent_Declare(
        wamr
        GIT_REPOSITORY https://github.com/bytecodealliance/wasm-micro-runtime.git
        GIT_TAG 0fa421193212b3fb45c7f59ec53662cc2851fcc7
    )
    FetchContent_GetProperties(wamr)
    if(NOT wamr_POPULATED)
        FetchContent_Populate(wamr)
    endif()
    set(WAMR_ROOT_DIR "${wamr_SOURCE_DIR}")
else()
    set(WAMR_ROOT_DIR "${MEZON_WAMR_ROOT}")
endif()

if(IOS OR CMAKE_SYSTEM_NAME STREQUAL "iOS")
    set(WAMR_BUILD_PLATFORM "darwin")
    set(_MEZON_IS_IOS TRUE)
elseif(APPLE)
    set(WAMR_BUILD_PLATFORM "darwin")
    set(_MEZON_IS_IOS FALSE)
elseif(ANDROID)
    set(WAMR_BUILD_PLATFORM "android")
    set(_MEZON_IS_IOS FALSE)
elseif(WIN32)
    set(WAMR_BUILD_PLATFORM "windows")
    set(_MEZON_IS_IOS FALSE)
else()
    set(WAMR_BUILD_PLATFORM "linux")
    set(_MEZON_IS_IOS FALSE)
endif()

if(_MEZON_IS_IOS OR MEZON_WASM_FORCE_INTERP)
    set(WAMR_BUILD_FAST_JIT 0)
    set(WAMR_BUILD_INTERP 1)
    set(WAMR_BUILD_FAST_INTERP 1)
    set(MEZON_WASM_ENGINE_MODE "wamr-fast-interp")
elseif(NOT WIN32 AND CMAKE_SYSTEM_PROCESSOR MATCHES "^(x86_64|AMD64|amd64)$")
    set(WAMR_BUILD_FAST_JIT 1)
    set(WAMR_BUILD_INTERP 1)
    set(WAMR_BUILD_FAST_INTERP 0)
    set(MEZON_WASM_ENGINE_MODE "wamr-fast-jit")
else()
    set(WAMR_BUILD_FAST_JIT 0)
    set(WAMR_BUILD_INTERP 1)
    set(WAMR_BUILD_FAST_INTERP 1)
    set(MEZON_WASM_ENGINE_MODE "wamr-fast-interp")
endif()

# Always disable AOT / LLVM JIT / ambient libc / WASI / multi-module
set(WAMR_BUILD_AOT 0)
set(WAMR_BUILD_JIT 0)
set(WAMR_BUILD_SIMD 0)
set(WAMR_BUILD_LIBC_BUILTIN 0)
set(WAMR_BUILD_LIBC_WASI 0)
set(WAMR_BUILD_APP_FRAMEWORK 0)
set(WAMR_BUILD_MULTI_MODULE 0)
set(WAMR_BUILD_MEMORY_PROFILING 0)

# Always enable loop suspend checks (THREAD_MGR) for watchdog wasm_runtime_terminate(),
# plus bulk-memory and reference-types for modern Rust/Clang wasm32 output.
set(WAMR_BUILD_THREAD_MGR 1)
set(WAMR_BUILD_BULK_MEMORY 1)
set(WAMR_BUILD_REF_TYPES 1)

# Build platform defaults without modifying CMAKE_BUILD_TYPE
set(WAMR_BUILD_TARGET_OVERRIDE "" CACHE STRING "Optional WAMR_BUILD_TARGET override")
if(NOT WAMR_BUILD_TARGET_OVERRIDE STREQUAL "")
    set(WAMR_BUILD_TARGET "${WAMR_BUILD_TARGET_OVERRIDE}")
endif()

message(STATUS "Mezon Capp WAMR platform=${WAMR_BUILD_PLATFORM} mode=${MEZON_WASM_ENGINE_MODE} FAST_JIT=${WAMR_BUILD_FAST_JIT} FAST_INTERP=${WAMR_BUILD_FAST_INTERP}")

include("${WAMR_ROOT_DIR}/build-scripts/runtime_lib.cmake")

add_library(wamr_vmlib STATIC ${WAMR_RUNTIME_LIB_SOURCE})
target_include_directories(wamr_vmlib PUBLIC
    "${WAMR_ROOT_DIR}/core/iwasm/include"
)
if(CMAKE_C_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
    target_compile_options(wamr_vmlib PRIVATE -w)
endif()
if(NOT WIN32)
    target_link_libraries(wamr_vmlib PUBLIC m ${CMAKE_DL_LIBS} Threads::Threads)
else()
    target_link_libraries(wamr_vmlib PUBLIC Threads::Threads)
endif()

# Core C++17 runtime
add_library(mezon_capp_core STATIC
    src/json.cpp
    src/crypto.cpp
    src/wire.cpp
    src/bundle.cpp
    src/layout.cpp
    src/kv.cpp
    src/policy.cpp
    src/wamr_runtime.cpp
    src/wasm.cpp
    src/sandbox.cpp
    src/host.cpp
)
target_include_directories(mezon_capp_core PUBLIC
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
    "${CMAKE_CURRENT_SOURCE_DIR}/../include"
    "${WAMR_ROOT_DIR}/core/iwasm/include"
)
target_compile_definitions(mezon_capp_core PUBLIC
    MEZON_WASM_ENGINE_MODE="${MEZON_WASM_ENGINE_MODE}"
)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
    target_compile_options(mezon_capp_core PRIVATE -Wall -Wextra -Wno-unused-parameter)
endif()
target_link_libraries(mezon_capp_core PUBLIC
    wamr_vmlib
    OpenSSL::Crypto
    ${ZSTD_TARGET}
    Threads::Threads
)

# Shared C-FFI library: libmezon_capp_ffi.so / .dylib
add_library(mezon_capp_ffi SHARED src/ffi.cpp)
set_target_properties(mezon_capp_ffi PROPERTIES OUTPUT_NAME "mezon_capp_ffi")
target_link_libraries(mezon_capp_ffi PRIVATE mezon_capp_core)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
    target_compile_options(mezon_capp_ffi PRIVATE -Wall -Wextra -Wno-unused-parameter)
endif()

# Static C-FFI library: libmezon_capp_ffi_static.a (e.g. iOS XCFramework)
add_library(mezon_capp_ffi_static STATIC src/ffi.cpp)
set_target_properties(mezon_capp_ffi_static PROPERTIES OUTPUT_NAME "mezon_capp_ffi_static")
target_link_libraries(mezon_capp_ffi_static PUBLIC mezon_capp_core)

# Cross-platform conformance CLI runner
add_executable(conformance_runner bin/conformance_runner.cpp)
target_link_libraries(conformance_runner PRIVATE mezon_capp_core)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
    target_compile_options(conformance_runner PRIVATE -Wall -Wextra -Wno-unused-parameter)
endif()

# Native C++ & C-FFI unit test suite
add_executable(mezon_capp_native_tests tests/native_tests.cpp src/ffi.cpp)
target_link_libraries(mezon_capp_native_tests PRIVATE mezon_capp_core)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
    target_compile_options(mezon_capp_native_tests PRIVATE -Wall -Wextra -Wno-unused-parameter)
endif()
