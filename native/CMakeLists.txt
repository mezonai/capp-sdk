cmake_minimum_required(VERSION 3.18)
project(mezon_capp_ffi LANGUAGES C CXX)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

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

# Vendored QuickJS-NG core (MIT)
add_library(qjs STATIC
    third_party/quickjs/quickjs.c
    third_party/quickjs/dtoa.c
    third_party/quickjs/libregexp.c
    third_party/quickjs/libunicode.c
)
target_include_directories(qjs PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/third_party/quickjs")
if(WIN32)
    target_compile_definitions(qjs PRIVATE WIN32_LEAN_AND_MEAN _WIN32_WINNT=0x0601)
else()
    target_compile_definitions(qjs PRIVATE _GNU_SOURCE)
    target_link_libraries(qjs PUBLIC m ${CMAKE_DL_LIBS})
endif()
if(CMAKE_C_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
    target_compile_options(qjs PRIVATE -w)
endif()
target_link_libraries(qjs PUBLIC Threads::Threads)

# Core C++17 runtime
add_library(mezon_capp_core STATIC
    src/json.cpp
    src/crypto.cpp
    src/wire.cpp
    src/bundle.cpp
    src/layout.cpp
    src/kv.cpp
    src/policy.cpp
    src/wasm.cpp
    src/sandbox.cpp
    src/host.cpp
)
target_include_directories(mezon_capp_core PUBLIC
    "${CMAKE_CURRENT_SOURCE_DIR}/src"
    "${CMAKE_CURRENT_SOURCE_DIR}/../include"
    "${CMAKE_CURRENT_SOURCE_DIR}/third_party/quickjs"
)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
    target_compile_options(mezon_capp_core PRIVATE -Wall -Wextra -Wno-unused-parameter)
endif()
target_link_libraries(mezon_capp_core PUBLIC
    qjs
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
