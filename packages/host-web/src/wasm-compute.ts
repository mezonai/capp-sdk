const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d]; // "\0asm"
const MAX_WASM_MEMORY_BYTES = 256 * 65_536; // 16 MiB cap parity with native runtime

export class WasmComputeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WasmComputeError";
  }
}

export interface CoreWasmComputeOptions {
  loadBytes: () => Uint8Array | Promise<Uint8Array>;
  maxWasmBytes?: number;
  maxInputBytes?: number;
  maxOutputBytes?: number;
}

interface CoreWasmExports {
  memory: WebAssembly.Memory;
  alloc?: (byteLength: number) => number;
  dealloc?: (ptr: number, byteLength: number) => void;
  [fnName: string]: unknown;
}

/**
 * Lazy Core Wasm (MVP) runner with zero ambient imports and narrow typed-array ABI:
 * `alloc(len) -> ptr`, `<fn>(inPtr, inLen, outPtr, outCap) -> writtenLen`, `dealloc(ptr, len)`.
 */
export class CoreWasmComputeRunner {
  private readonly maxWasmBytes: number;
  private readonly maxInputBytes: number;
  private readonly maxOutputBytes: number;
  private instancePromise: Promise<CoreWasmExports> | null = null;
  private loaded = false;

  constructor(private readonly opts: CoreWasmComputeOptions) {
    this.maxWasmBytes = opts.maxWasmBytes ?? 4 * 1024 * 1024;
    this.maxInputBytes = opts.maxInputBytes ?? 1024 * 1024;
    this.maxOutputBytes = opts.maxOutputBytes ?? 1024 * 1024;
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  async ensureLoaded(): Promise<CoreWasmExports> {
    if (!this.instancePromise) {
      this.instancePromise = (async () => {
        const raw = await this.opts.loadBytes();
        if (raw.byteLength < 8 || raw.byteLength > this.maxWasmBytes) {
          throw new WasmComputeError(`Wasm module size invalid (${raw.byteLength} bytes)`);
        }
        for (let i = 0; i < WASM_MAGIC.length; i++) {
          if (raw[i] !== WASM_MAGIC[i]) {
            throw new WasmComputeError("Invalid Core Wasm magic bytes (expected \\0asm)");
          }
        }
        const copy = new Uint8Array(raw.byteLength);
        copy.set(raw);
        const mod = await WebAssembly.compile(copy);
        // Zero ambient imports: compute module has no access to host network/DOM/storage.
        const instance = await WebAssembly.instantiate(mod, {});
        const exports = instance.exports as unknown as CoreWasmExports;
        if (!(exports.memory instanceof WebAssembly.Memory)) {
          throw new WasmComputeError("Core Wasm module must export WebAssembly.Memory 'memory'");
        }
        if (exports.memory.buffer.byteLength > MAX_WASM_MEMORY_BYTES) {
          throw new WasmComputeError("Core Wasm initial memory exceeds 16 MiB limit");
        }
        this.loaded = true;
        return exports;
      })().catch((err) => {
        this.instancePromise = null;
        this.loaded = false;
        throw err;
      });
    }
    return this.instancePromise;
  }

  async invoke(fnName: string, input: Uint8Array): Promise<Uint8Array> {
    const exports = await this.ensureLoaded();
    const fn = exports[fnName];
    if (typeof fn !== "function") {
      throw new WasmComputeError(`Exported Core Wasm function '${fnName}' not found`);
    }
    if (typeof exports.alloc !== "function") {
      throw new WasmComputeError("Core Wasm module must export alloc(byteLength) -> ptr");
    }

    const inLen = input.byteLength;
    if (inLen > this.maxInputBytes) {
      throw new WasmComputeError(`Core Wasm input size ${inLen} exceeds limit ${this.maxInputBytes}`);
    }
    const outCap = Math.min(this.maxOutputBytes, Math.max(64 * 1024, inLen * 2));
    let inPtr = 0;
    let inAllocated = false;
    let outPtr = 0;
    let outAllocated = false;

    try {
      if (inLen > 0) {
        inPtr = exports.alloc(inLen);
        inAllocated = true;
        if (!Number.isInteger(inPtr) || inPtr < 0 || inPtr + inLen > exports.memory.buffer.byteLength) {
          throw new WasmComputeError(`Core Wasm alloc returned out-of-bounds inPtr=${inPtr}`);
        }
      }
      outPtr = exports.alloc(outCap);
      outAllocated = true;
      const memLenBefore = exports.memory.buffer.byteLength;
      if (!Number.isInteger(outPtr) || outPtr < 0 || outPtr >= memLenBefore) {
        throw new WasmComputeError(`Core Wasm alloc returned out-of-bounds outPtr=${outPtr}`);
      }
      const boundedOutCap = Math.min(outCap, memLenBefore - outPtr);
      if (inLen > 0 && inPtr < outPtr + boundedOutCap && outPtr < inPtr + inLen) {
        throw new WasmComputeError("Core Wasm alloc returned overlapping input/output buffers");
      }

      if (inLen > 0) {
        new Uint8Array(exports.memory.buffer, inPtr, inLen).set(input);
      }
      const written = Number(
        (fn as (a: number, b: number, c: number, d: number) => number)(inPtr, inLen, outPtr, boundedOutCap)
      );
      if (exports.memory.buffer.byteLength > MAX_WASM_MEMORY_BYTES) {
        throw new WasmComputeError("Core Wasm memory growth exceeds 16 MiB limit");
      }
      if (!Number.isInteger(written) || written < 0 || written > boundedOutCap) {
        throw new WasmComputeError(`Core Wasm '${fnName}' returned invalid byte count ${written}`);
      }
      if (outPtr + written > exports.memory.buffer.byteLength) {
        throw new WasmComputeError("Core Wasm output range out of bounds after execution");
      }
      return new Uint8Array(new Uint8Array(exports.memory.buffer, outPtr, written));
    } finally {
      if (typeof exports.dealloc === "function") {
        if (inAllocated && inLen > 0) exports.dealloc(inPtr, inLen);
        if (outAllocated) exports.dealloc(outPtr, outCap);
      }
    }
  }
}
