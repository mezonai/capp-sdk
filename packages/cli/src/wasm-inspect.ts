export interface WasmImportEntry {
  module: string;
  name: string;
  kind: number;
}

export interface WasmExportEntry {
  name: string;
  kind: number;
}

export interface WasmInspection {
  validMagic: boolean;
  version: number;
  imports: WasmImportEntry[];
  exports: WasmExportEntry[];
  initialMemoryPages: number;
  maxMemoryPages: number | null;
}

const utf8Dec = new TextDecoder("utf-8", { fatal: false });

function readUleb32(bytes: Uint8Array, end: number, state: { pos: number }): number {
  let res = 0;
  let shift = 0;
  while (true) {
    if (state.pos >= end) throw new Error("Unexpected EOF in Wasm LEB128");
    const b = bytes[state.pos++]!;
    if (shift >= 35) throw new Error("Wasm LEB128 overflow");
    res |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return res >>> 0;
    shift += 7;
  }
}

function readName(bytes: Uint8Array, end: number, state: { pos: number }): string {
  const n = readUleb32(bytes, end, state);
  if (n > end - state.pos) throw new Error("Unexpected EOF in Wasm name");
  const s = utf8Dec.decode(bytes.subarray(state.pos, state.pos + n));
  state.pos += n;
  return s;
}

export function inspectWasmBinary(bytes: Uint8Array): WasmInspection {
  if (
    bytes.byteLength < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d
  ) {
    return {
      validMagic: false,
      version: 0,
      imports: [],
      exports: [],
      initialMemoryPages: 0,
      maxMemoryPages: null,
    };
  }
  const version = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  if (version !== 1) {
    throw new Error(`Unsupported Core Wasm version: ${version}`);
  }

  const imports: WasmImportEntry[] = [];
  const exports: WasmExportEntry[] = [];
  let initialMemoryPages = 0;
  let maxMemoryPages: number | null = null;

  const state = { pos: 8 };
  while (state.pos < bytes.byteLength) {
    const secId = bytes[state.pos++]!;
    const secLen = readUleb32(bytes, bytes.byteLength, state);
    if (secLen > bytes.byteLength - state.pos) {
      throw new Error("Wasm section length exceeds binary size");
    }
    const secEnd = state.pos + secLen;
    const s = { pos: state.pos };

    if (secId === 2) {
      // Import section
      const count = readUleb32(bytes, secEnd, s);
      for (let i = 0; i < count; i++) {
        const mod = readName(bytes, secEnd, s);
        const name = readName(bytes, secEnd, s);
        if (s.pos >= secEnd) throw new Error("Truncated Wasm import descriptor");
        const kind = bytes[s.pos++]!;
        if (kind === 0) {
          // func typeidx
          readUleb32(bytes, secEnd, s);
        } else if (kind === 1) {
          // table: reftype + limits
          s.pos += 1;
          const flags = bytes[s.pos++]!;
          readUleb32(bytes, secEnd, s);
          if (flags & 1) readUleb32(bytes, secEnd, s);
        } else if (kind === 2) {
          // memory: limits
          const flags = bytes[s.pos++]!;
          initialMemoryPages = readUleb32(bytes, secEnd, s);
          if (flags & 1) maxMemoryPages = readUleb32(bytes, secEnd, s);
        } else if (kind === 3) {
          // global: valtype + mut
          s.pos += 2;
        } else {
          throw new Error(`Unknown Wasm import kind: ${kind}`);
        }
        imports.push({ module: mod, name, kind });
      }
    } else if (secId === 5) {
      // Memory section
      const count = readUleb32(bytes, secEnd, s);
      for (let i = 0; i < count; i++) {
        const flags = bytes[s.pos++]!;
        initialMemoryPages = readUleb32(bytes, secEnd, s);
        if (flags & 1) maxMemoryPages = readUleb32(bytes, secEnd, s);
      }
    } else if (secId === 7) {
      // Export section
      const count = readUleb32(bytes, secEnd, s);
      for (let i = 0; i < count; i++) {
        const name = readName(bytes, secEnd, s);
        if (s.pos >= secEnd) throw new Error("Truncated Wasm export descriptor");
        const kind = bytes[s.pos++]!;
        readUleb32(bytes, secEnd, s);
        exports.push({ name, kind });
      }
    }

    state.pos = secEnd;
  }

  return {
    validMagic: true,
    version,
    imports,
    exports,
    initialMemoryPages,
    maxMemoryPages,
  };
}
