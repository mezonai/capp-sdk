# Contributing to Mezon Capp SDK

Thank you for helping improve `@mezon/capp-sdk` and its cross-platform runtimes!

## Development Setup

### Prerequisites
- **Node.js >= 20** and `npm`
- **CMake (>= 3.18)**, a **C11/C++17 compiler**, **OpenSSL (`libssl-dev`)**, and **Zstd (`libzstd-dev`)** to build [`native/`](native/) (`libmezon_capp_ffi`) and run cross-platform conformance tests

### Build & Test Everything
```bash
git clone https://github.com/mezonai/capp-sdk.git
cd capp-sdk
npm install
npm run build
npm test
```

Individual test suites:
- TypeScript packages & examples: `npm run test:ts`
- Native C/C++17 runtime & C-FFI suite: `npm run test:native`
- Cross-platform conformance (TS -> `.mza` -> Native C/C++ QuickJS-ng -> Web Shadow DOM): `npm run test:conformance`

## Pull Request Checklist
1. Preserve sandbox safety invariants: never introduce ambient browser globals (`window`, `document`, `fetch`, `localStorage`) inside SDK runtime modules.
2. Add or update unit tests covering any Wire v1 opcodes, bundle parsing, capability checks, or CLI changes.
3. Ensure `npm run build && npm test` passes locally with zero failures.
4. Update relevant docs under [`docs/`](docs/) when changing public APIs or manifest fields.

## License
Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in this repository shall be dual-licensed under **MIT OR Apache-2.0**, without additional terms or conditions.
