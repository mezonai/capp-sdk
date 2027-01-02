import { validateAndClampWasmBinary } from "./wasm-sandbox.js";

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d]; // "\0asm"
const MAX_WASM_MEMORY_PAGES = 256;
const MAX_WASM_MEMORY_BYTES = MAX_WASM_MEMORY_PAGES * 65_536; // 16 MiB cap parity with native runtime
const DEFAULT_COMPUTE_TIMEOUT_MS = 250;

const COMPUTE_WORKER_SCRIPT = `
const MAX_WASM_MEM_BYTES = ${MAX_WASM_MEMORY_BYTES};
let exportsPromise = null;
self.onmessage = async (ev) => {
  const msg = ev.data;
  if (!msg) return;
  try {
    if (!exportsPromise) {
      if (!msg.wasmBytes) throw new Error("Missing Wasm module bytes");
      const bytes = new Uint8Array(msg.wasmBytes);
      exportsPromise = WebAssembly.compile(bytes)
        .then((mod) => {
          if (WebAssembly.Module.imports(mod).length > 0) {
            throw new Error("Ambient Wasm imports are forbidden in wasm_compute modules");
          }
          return WebAssembly.instantiate(mod, {});
        })
        .then((inst) => {
          const exp = inst.exports;
          if (!(exp.memory instanceof WebAssembly.Memory)) {
            throw new Error("Core Wasm module must export WebAssembly.Memory 'memory'");
          }
          if (exp.memory.buffer.byteLength > MAX_WASM_MEM_BYTES) {
            throw new Error("Core Wasm initial memory exceeds 16 MiB limit");
          }
          return exp;
        });
    }
    const exports = await exportsPromise;
    const fn = exports[msg.fnName];
    if (typeof fn !== "function") throw new Error("Exported Core Wasm function '" + msg.fnName + "' not found");
    if (typeof exports.alloc !== "function") throw new Error("Core Wasm module must export alloc(byteLength) -> ptr");
    const input = new Uint8Array(msg.input);
    const inLen = input.byteLength;
    const outCap = Math.min(msg.maxOutputBytes, Math.max(64 * 1024, inLen * 2));
    let inPtr = 0;
    let inAllocated = false;
    let outPtr = 0;
    let outAllocated = false;
    try {
      if (inLen > 0) {
        inPtr = exports.alloc(inLen);
        inAllocated = true;
        if (!Number.isInteger(inPtr) || inPtr < 0 || inPtr + inLen > exports.memory.buffer.byteLength) {
          throw new Error("Core Wasm alloc returned out-of-bounds inPtr=" + inPtr);
        }
      }
      outPtr = exports.alloc(outCap);
      outAllocated = true;
      const memLenBefore = exports.memory.buffer.byteLength;
      if (memLenBefore > MAX_WASM_MEM_BYTES) {
        throw new Error("Core Wasm memory growth exceeds 16 MiB limit");
      }
      if (!Number.isInteger(outPtr) || outPtr <= 0 || outPtr >= memLenBefore) {
        throw new Error("Core Wasm alloc returned out-of-bounds outPtr=" + outPtr);
      }
      const boundedOutCap = Math.min(outCap, memLenBefore - outPtr);
      if (inLen > 0 && inPtr < outPtr + boundedOutCap && outPtr < inPtr + inLen) {
        throw new Error("Core Wasm alloc returned overlapping input/output buffers");
      }
      if (inLen > 0) {
        new Uint8Array(exports.memory.buffer, inPtr, inLen).set(input);
      }
      const written = Number(fn(inPtr, inLen, outPtr, boundedOutCap));
      if (exports.memory.buffer.byteLength > MAX_WASM_MEM_BYTES) {
        throw new Error("Core Wasm memory growth exceeds 16 MiB limit");
      }
      if (!Number.isInteger(written) || written < 0 || written > boundedOutCap) {
        throw new Error("Core Wasm '" + msg.fnName + "' returned invalid byte count " + written);
      }
      if (outPtr + written > exports.memory.buffer.byteLength) {
        throw new Error("Core Wasm output range out of bounds after execution");
      }
      const out = new Uint8Array(new Uint8Array(exports.memory.buffer, outPtr, written));
      self.postMessage({ id: msg.id, ok: true, output: out.buffer }, [out.buffer]);
    } finally {
      if (typeof exports.dealloc === "function") {
        if (inAllocated && inLen > 0) exports.dealloc(inPtr, inLen);
        if (outAllocated) exports.dealloc(outPtr, outCap);
      }
    }
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
`;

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
  timeoutMs?: number;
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
 * Uses a killable Web Worker with watchdog timeout when `Worker` is available.
 */
export class CoreWasmComputeRunner {
  private readonly maxWasmBytes: number;
  private readonly maxInputBytes: number;
  private readonly maxOutputBytes: number;
  private readonly timeoutMs: number;
  private clampedBytesPromise: Promise<Uint8Array<ArrayBuffer>> | null = null;
  private instancePromise: Promise<CoreWasmExports> | null = null;
  private loaded = false;

  constructor(private readonly opts: CoreWasmComputeOptions) {
    this.maxWasmBytes = opts.maxWasmBytes ?? 4 * 1024 * 1024;
    this.maxInputBytes = opts.maxInputBytes ?? 1024 * 1024;
    this.maxOutputBytes = opts.maxOutputBytes ?? 1024 * 1024;
    this.timeoutMs = Math.max(10, opts.timeoutMs ?? DEFAULT_COMPUTE_TIMEOUT_MS);
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  private async getValidatedBytes(): Promise<Uint8Array<ArrayBuffer>> {
    if (!this.clampedBytesPromise) {
      this.clampedBytesPromise = (async () => {
        const raw = await this.opts.loadBytes();
        if (raw.byteLength < 8 || raw.byteLength > this.maxWasmBytes) {
          throw new WasmComputeError(`Wasm module size invalid (${raw.byteLength} bytes)`);
        }
        for (let i = 0; i < WASM_MAGIC.length; i++) {
          if (raw[i] !== WASM_MAGIC[i]) {
            throw new WasmComputeError("Invalid Core Wasm magic bytes (expected \\0asm)");
          }
        }
        const version = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(4, true);
        if (version !== 1) {
          throw new WasmComputeError(`Unsupported Core Wasm version: ${version}`);
        }
        const copy = new Uint8Array(raw.byteLength);
        copy.set(raw);
        try {
          return validateAndClampWasmBinary(copy, MAX_WASM_MEMORY_PAGES, {
            maxTables: 4,
            maxTableElements: 65_536,
            forbidAllImports: true,
          });
        } catch (err) {
          throw new WasmComputeError(err instanceof Error ? err.message : String(err));
        }
      })().catch((err) => {
        this.clampedBytesPromise = null;
        throw err;
      });
    }
    return this.clampedBytesPromise;
  }

  async ensureLoaded(): Promise<CoreWasmExports> {
    if (!this.instancePromise) {
      this.instancePromise = (async () => {
        const clamped = await this.getValidatedBytes();
        const mod = await WebAssembly.compile(clamped);
        if (WebAssembly.Module.imports(mod).length > 0) {
          throw new WasmComputeError("Ambient Wasm imports are forbidden in wasm_compute modules");
        }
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

  private async invokeInWorker(
    clampedBytes: Uint8Array<ArrayBuffer>,
    fnName: string,
    input: Uint8Array
  ): Promise<Uint8Array> {
    const blob = new Blob([COMPUTE_WORKER_SCRIPT], { type: "text/javascript" });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    return new Promise<Uint8Array>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        worker.onmessage = null;
        worker.onerror = null;
        try {
          worker.terminate();
        } catch {
          // ignore
        }
        URL.revokeObjectURL(url);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new WasmComputeError(`Core Wasm '${fnName}' timed out after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; output?: ArrayBuffer; error?: string }>) => {
        if (settled) return;
        settled = true;
        cleanup();
        const data = ev.data;
        if (!data || !data.ok || !data.output) {
          reject(new WasmComputeError(data?.error ?? "Core Wasm worker failed"));
          return;
        }
        this.loaded = true;
        resolve(new Uint8Array(data.output));
      };
      worker.onerror = (ev) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new WasmComputeError(ev.message || "Core Wasm worker error"));
      };
      const wasmCopy = clampedBytes.slice();
      const inputCopy = input.slice();
      worker.postMessage(
        {
          id: 1,
          wasmBytes: wasmCopy.buffer,
          fnName,
          input: inputCopy.buffer,
          maxOutputBytes: this.maxOutputBytes,
        },
        [wasmCopy.buffer, inputCopy.buffer]
      );
    });
  }

  async invoke(fnName: string, input: Uint8Array): Promise<Uint8Array> {
    const inLen = input.byteLength;
    if (inLen > this.maxInputBytes) {
      throw new WasmComputeError(`Core Wasm input size ${inLen} exceeds limit ${this.maxInputBytes}`);
    }
    if (typeof Worker === "function" && typeof Blob === "function" && typeof URL?.createObjectURL === "function") {
      const clamped = await this.getValidatedBytes();
      return this.invokeInWorker(clamped, fnName, input);
    }

    const exports = await this.ensureLoaded();
    const fn = exports[fnName];
    if (typeof fn !== "function") {
      throw new WasmComputeError(`Exported Core Wasm function '${fnName}' not found`);
    }
    if (typeof exports.alloc !== "function") {
      throw new WasmComputeError("Core Wasm module must export alloc(byteLength) -> ptr");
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
      if (memLenBefore > MAX_WASM_MEMORY_BYTES) {
        throw new WasmComputeError("Core Wasm memory growth exceeds 16 MiB limit");
      }
      if (!Number.isInteger(outPtr) || outPtr <= 0 || outPtr >= memLenBefore) {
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
