# Contributing to Mezon Capp SDK

Thank you for helping improve the Mezon Capp SDK, guest Wasm SDKs, and cross-platform runtimes!

## Development Setup

### Prerequisites
- **Node.js >= 20** and `npm`
- **CMake (>= 3.18)**, a **C11/C++17 compiler**, **OpenSSL (`libssl-dev`)**, and **Zstd (`libzstd-dev`)** to build [`native/`](native/) (`WAMR-2.4.6` + `libmezon_capp_ffi`) and run cross-platform conformance tests
- **Rust** (`wasm32-unknown-unknown` target) to build Rust guest Capps (`examples/standup-bot`, `examples/team-poll`, `examples/chess-match`)
- **Clang** and **LLD** (`wasm-ld`, or `rust-lld` from the Rust toolchain) to build freestanding C/C++ guest Capps (`examples/counter-c`)

### Build & Test Everything
```bash
git clone https://github.com/mezonai/capp-sdk.git
cd capp-sdk
npm install
npm run build
npm test
```

Individual test suites:
- TypeScript packages & example tests: `npm run test:ts`
- Native C/C++17 WAMR runtime & C-FFI suite: `npm run test:native`
- Native Rust `capp` CLI suite: `npm run test:cli`
- Cross-platform conformance (Rust/C -> `.wasm` -> `.mza` -> Native WAMR -> Web Shadow DOM + `WasmCappSandbox`): `npm run test:conformance`

Verify the iOS-parity zero-JIT Fast-Interpreter build:
```bash
cmake -S native -B /tmp/mezon-capp-interp-build -DCMAKE_BUILD_TYPE=Release \
  -DMEZON_WASM_FORCE_INTERP=ON -DMEZON_WAMR_ROOT="$(pwd)/native/build/_deps/wamr-src" \
  && cmake --build /tmp/mezon-capp-interp-build --parallel \
  && /tmp/mezon-capp-interp-build/mezon_capp_native_tests
nm /tmp/mezon-capp-interp-build/libmezon_capp_ffi_static.a | grep -i "fast_jit" || true
rm -rf /tmp/mezon-capp-interp-build
```

## Pull Request Checklist
1. Preserve sandbox safety invariants: retained `.wasm` entries may import only `"mezon"`; `integrity.wasm_compute` modules must have zero imports; never compile Fast-JIT into iOS / `MEZON_WASM_FORCE_INTERP=ON` builds.
2. Add or update unit tests covering any Wire v1 opcodes, `mezon_capp_v1` ABI changes, bundle parsing, capability checks, or CLI changes.
3. Ensure `npm run build && npm test` passes locally with zero failures.
4. Update relevant docs under [`docs/`](docs/) when changing public APIs, Wasm ABI contracts, or manifest fields.

## License
Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in this repository shall be dual-licensed under **MIT OR Apache-2.0**, without additional terms or conditions.
