const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d]; // "\0asm"
const WASM_PAGE_BYTES = 65_536;
const DEFAULT_MAX_WASM_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_HEAP_BYTES = 32 * 1024 * 1024;
const MAX_COMMIT_BYTES = 1024 * 1024;
const MAX_CAP_CALL_BYTES = 2 * 1024 * 1024;
const MAX_SURFACE2D_BYTES = 256 * 1024;
const MAX_LOG_BYTES = 4096;
const MAX_RANDOM_BYTES = 65_536;
const MAX_TIMERS = 64;
const MAX_DELAY_MS = 3_600_000;
const MIN_INTERVAL_MS = 50;

export class WasmSandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WasmSandboxError";
  }
}

export interface WasmSandboxLogEntry {
  level: "debug" | "info" | "warn" | "error";
  message: string;
}

export interface WasmMountConfig {
  instanceId: string;
  platform: "web" | "desktop" | "android" | "ios";
  hostVersion: string;
  supportedFeatures: string[];
  user: { scopedId: string; displayName: string };
  channel: { scopedId: string; type: string };
}

export interface WasmCappSandboxOptions {
  maxWasmBytes?: number;
  maxHeapBytes?: number;
  onCommit?: (packet: Uint8Array) => void;
  onCapCall?: (packet: Uint8Array) => void;
  onSurfaceFrame?: (packet: Uint8Array) => void;
  onLog?: (entry: WasmSandboxLogEntry) => void;
  /** Enable automatic host setTimeout/setInterval forwarding for browser runtimes. */
  autoTimers?: boolean;
}

interface WasmCappExports {
  memory: WebAssembly.Memory;
  capp_alloc: (len: number) => number;
  capp_dealloc?: (ptr: number, len: number) => void;
  capp_mount: (cfgPtr: number, cfgLen: number) => void;
  capp_on_host_message: (msgPtr: number, msgLen: number) => void;
  capp_on_timer?: (timerId: number) => void;
  capp_unmount?: () => void;
}

interface ScheduledTimer {
  id: number;
  dueMs: number;
  intervalMs: number;
  repeat: boolean;
  nativeHandle?: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

function logLevelName(level: number): WasmSandboxLogEntry["level"] {
  if (level === 0) return "debug";
  if (level === 2) return "warn";
  if (level === 3) return "error";
  return "info";
}

function readUleb32(bytes: Uint8Array, end: number, state: { pos: number }): number {
  let res = 0;
  let shift = 0;
  while (true) {
    if (state.pos >= end) {
      throw new WasmSandboxError("Unexpected EOF while parsing Wasm LEB128");
    }
    const b = bytes[state.pos++]!;
    if (shift >= 35) {
      throw new WasmSandboxError("Wasm LEB128 overflow");
    }
    res |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return res >>> 0;
    shift += 7;
  }
}

function validateInitialMemoryPages(bytes: Uint8Array, maxPages: number): void {
  const state = { pos: 8 };
  while (state.pos < bytes.byteLength) {
    const secId = bytes[state.pos++]!;
    const secLen = readUleb32(bytes, bytes.byteLength, state);
    if (secLen > bytes.byteLength - state.pos) {
      throw new WasmSandboxError("Wasm section length exceeds binary size");
    }
    const secEnd = state.pos + secLen;
    if (secId === 5) {
      const memState = { pos: state.pos };
      const count = readUleb32(bytes, secEnd, memState);
      if (count > 1) {
        throw new WasmSandboxError("Multiple Wasm memories are not supported");
      }
      for (let i = 0; i < count; i++) {
        if (memState.pos >= secEnd) {
          throw new WasmSandboxError("Truncated Wasm memory limits");
        }
        const flags = bytes[memState.pos++]!;
        const initPages = readUleb32(bytes, secEnd, memState);
        if ((flags & 0x01) !== 0) {
          const maxDecl = readUleb32(bytes, secEnd, memState);
          if (maxDecl < initPages) {
            throw new WasmSandboxError("Wasm memory max pages < initial pages");
          }
        }
        if (initPages > maxPages) {
          throw new WasmSandboxError(
            `Wasm initial memory (${initPages} pages) exceeds ceiling (${maxPages} pages)`
          );
        }
      }
    }
    state.pos = secEnd;
  }
}

/**
 * Pure WebAssembly guest sandbox implementing the `mezon_capp_v1` ("mezon") import ABI.
 * Works identically in browsers (Web `<iframe>` with `'wasm-unsafe-eval'`) and Node.js tests.
 */
export class WasmCappSandbox {
  private readonly maxHeapBytes: number;
  private readonly maxPages: number;
  private readonly logsList: WasmSandboxLogEntry[] = [];
  private readonly timers = new Map<number, ScheduledTimer>();
  private clockMs = 0;
  private exports!: WasmCappExports;
  private disposed = false;

  private constructor(
    private readonly opts: WasmCappSandboxOptions,
    maxHeapBytes: number
  ) {
    this.maxHeapBytes = maxHeapBytes;
    this.maxPages = Math.max(1, Math.floor(maxHeapBytes / WASM_PAGE_BYTES));
  }

  static async create(
    wasmBytes: Uint8Array,
    opts: WasmCappSandboxOptions = {}
  ): Promise<WasmCappSandbox> {
    const maxWasmBytes = opts.maxWasmBytes ?? DEFAULT_MAX_WASM_BYTES;
    const maxHeapBytes = opts.maxHeapBytes ?? DEFAULT_MAX_HEAP_BYTES;

    if (wasmBytes.byteLength < 8 || wasmBytes.byteLength > maxWasmBytes) {
      throw new WasmSandboxError(`Invalid Wasm module size (${wasmBytes.byteLength} bytes)`);
    }
    for (let i = 0; i < WASM_MAGIC.length; i++) {
      if (wasmBytes[i] !== WASM_MAGIC[i]) {
        throw new WasmSandboxError("Missing Core Wasm \\0asm magic header");
      }
    }
    const version = new DataView(wasmBytes.buffer, wasmBytes.byteOffset, wasmBytes.byteLength).getUint32(4, true);
    if (version !== 1) {
      throw new WasmSandboxError(`Unsupported Core Wasm version: ${version}`);
    }

    const sandbox = new WasmCappSandbox(opts, maxHeapBytes);
    validateInitialMemoryPages(wasmBytes, sandbox.maxPages);

    const copy = new Uint8Array(wasmBytes.byteLength);
    copy.set(wasmBytes);
    const mod = await WebAssembly.compile(copy);

    for (const imp of WebAssembly.Module.imports(mod)) {
      if (imp.module !== "mezon") {
        throw new WasmSandboxError(`Forbidden Wasm import module '${imp.module}' (only 'mezon' is allowed)`);
      }
    }

    const imports: WebAssembly.Imports = {
      mezon: {
        send_commit: (ptr: number, len: number): number => {
          const bytes = sandbox.readGuestBytes(ptr, len, MAX_COMMIT_BYTES);
          if (!bytes) return -1;
          opts.onCommit?.(bytes);
          return 0;
        },
        send_cap_call: (ptr: number, len: number): number => {
          const bytes = sandbox.readGuestBytes(ptr, len, MAX_CAP_CALL_BYTES);
          if (!bytes) return -1;
          opts.onCapCall?.(bytes);
          return 0;
        },
        send_surface_frame: (ptr: number, len: number): number => {
          const bytes = sandbox.readGuestBytes(ptr, len, MAX_SURFACE2D_BYTES);
          if (!bytes) return -1;
          opts.onSurfaceFrame?.(bytes);
          return 0;
        },
        log: (level: number, ptr: number, len: number): void => {
          const bytes = sandbox.readGuestBytes(ptr, len, MAX_LOG_BYTES);
          if (!bytes) return;
          const entry: WasmSandboxLogEntry = {
            level: logLevelName(level),
            message: utf8Decoder.decode(bytes),
          };
          if (sandbox.logsList.length >= 256) sandbox.logsList.shift();
          sandbox.logsList.push(entry);
          opts.onLog?.(entry);
        },
        schedule_timer: (timerId: number, delayMs: number, repeat: number): number => {
          return sandbox.scheduleTimer(timerId >>> 0, Math.max(0, delayMs | 0), repeat !== 0) ? 1 : 0;
        },
        cancel_timer: (timerId: number): void => {
          sandbox.cancelTimer(timerId >>> 0);
        },
        random_bytes: (ptr: number, len: number): number => {
          if (ptr < 0 || len < 0 || len > MAX_RANDOM_BYTES) return -1;
          if (len === 0) return 0;
          const buf = sandbox.exports.memory.buffer;
          if (ptr + len > buf.byteLength) return -1;
          const view = new Uint8Array(buf, ptr, len);
          if (globalThis.crypto?.getRandomValues) {
            globalThis.crypto.getRandomValues(view);
          } else {
            throw new WasmSandboxError("CSPRNG unavailable");
          }
          return len;
        },
        now_ms: (): bigint => BigInt(Math.floor(sandbox.clockMs)),
      },
    };

    const instance = await WebAssembly.instantiate(mod, imports);
    const exports = instance.exports as unknown as WasmCappExports;
    if (!(exports.memory instanceof WebAssembly.Memory)) {
      throw new WasmSandboxError("Wasm module missing exported 'memory'");
    }
    if (exports.memory.buffer.byteLength > sandbox.maxHeapBytes) {
      throw new WasmSandboxError("Wasm initial memory exceeds maxHeapBytes ceiling");
    }
    if (typeof exports.capp_alloc !== "function") {
      throw new WasmSandboxError("Wasm module missing required export 'capp_alloc'");
    }
    if (typeof exports.capp_mount !== "function") {
      throw new WasmSandboxError("Wasm module missing required export 'capp_mount'");
    }
    if (typeof exports.capp_on_host_message !== "function") {
      throw new WasmSandboxError("Wasm module missing required export 'capp_on_host_message'");
    }

    sandbox.exports = exports;
    return sandbox;
  }

  get logs(): readonly WasmSandboxLogEntry[] {
    return this.logsList;
  }

  private readGuestBytes(ptr: number, len: number, maxLen: number): Uint8Array | null {
    if (ptr < 0 || len < 0 || len > maxLen) return null;
    if (len === 0) return new Uint8Array(0);
    const buf = this.exports.memory.buffer;
    if (ptr + len > buf.byteLength) return null;
    return new Uint8Array(buf.slice(ptr, ptr + len));
  }

  private checkMemoryCeiling(): void {
    if (this.exports.memory.buffer.byteLength > this.maxHeapBytes) {
      throw new WasmSandboxError(
        `Wasm linear memory (${this.exports.memory.buffer.byteLength} bytes) exceeded cap (${this.maxHeapBytes} bytes)`
      );
    }
  }

  private allocAndCopy(bytes: Uint8Array): number {
    if (bytes.byteLength === 0) return 0;
    const ptr = this.exports.capp_alloc(bytes.byteLength);
    this.checkMemoryCeiling();
    const buf = this.exports.memory.buffer;
    if (!Number.isInteger(ptr) || ptr < 0 || ptr + bytes.byteLength > buf.byteLength) {
      throw new WasmSandboxError(`capp_alloc returned out-of-bounds pointer ${ptr}`);
    }
    new Uint8Array(buf, ptr, bytes.byteLength).set(bytes);
    return ptr;
  }

  private dealloc(ptr: number, len: number): void {
    if (typeof this.exports.capp_dealloc === "function" && len > 0) {
      this.exports.capp_dealloc(ptr, len);
    }
  }

  mount(config: WasmMountConfig): void {
    if (this.disposed) return;
    const bytes = utf8Encoder.encode(JSON.stringify(config));
    const ptr = this.allocAndCopy(bytes);
    try {
      this.exports.capp_mount(ptr, bytes.byteLength);
      this.checkMemoryCeiling();
    } finally {
      this.dealloc(ptr, bytes.byteLength);
    }
  }

  receiveHostMessage(bytes: Uint8Array): void {
    if (this.disposed) return;
    const ptr = this.allocAndCopy(bytes);
    try {
      this.exports.capp_on_host_message(ptr, bytes.byteLength);
      this.checkMemoryCeiling();
    } finally {
      this.dealloc(ptr, bytes.byteLength);
    }
  }

  syncClock(elapsedMs: number): void {
    if (elapsedMs > this.clockMs) this.clockMs = elapsedMs;
  }

  private scheduleTimer(id: number, delayMs: number, repeat: boolean): boolean {
    if (this.disposed) return false;
    const existing = this.timers.get(id);
    if (existing?.nativeHandle !== undefined) {
      if (existing.repeat) clearInterval(existing.nativeHandle);
      else clearTimeout(existing.nativeHandle);
    }
    if (!existing && this.timers.size >= MAX_TIMERS) {
      return false;
    }
    let clamped = Math.min(delayMs, MAX_DELAY_MS);
    if (repeat) clamped = Math.max(clamped, MIN_INTERVAL_MS);
    const entry: ScheduledTimer = {
      id,
      dueMs: this.clockMs + clamped,
      intervalMs: clamped,
      repeat,
    };
    if (this.opts.autoTimers) {
      const fire = () => {
        if (this.disposed) return;
        if (!repeat) this.timers.delete(id);
        this.exports.capp_on_timer?.(id);
        this.checkMemoryCeiling();
      };
      entry.nativeHandle = repeat ? setInterval(fire, clamped) : setTimeout(fire, clamped);
    }
    this.timers.set(id, entry);
    return true;
  }

  private cancelTimer(id: number): void {
    const entry = this.timers.get(id);
    if (!entry) return;
    if (entry.nativeHandle !== undefined) {
      if (entry.repeat) clearInterval(entry.nativeHandle);
      else clearTimeout(entry.nativeHandle);
    }
    this.timers.delete(id);
  }

  nextTimerDelayMs(): number {
    if (this.timers.size === 0) return -1;
    let minDue = Infinity;
    for (const t of this.timers.values()) {
      if (t.dueMs < minDue) minDue = t.dueMs;
    }
    if (minDue <= this.clockMs) return 0;
    return Math.floor(minDue - this.clockMs);
  }

  tickTimers(elapsedMs: number): number {
    if (this.disposed) return 0;
    if (elapsedMs > this.clockMs) this.clockMs = elapsedMs;
    const due: ScheduledTimer[] = [];
    for (const t of this.timers.values()) {
      if (t.dueMs <= this.clockMs) due.push(t);
    }
    due.sort((a, b) => a.dueMs - b.dueMs || a.id - b.id);
    let fired = 0;
    for (const t of due.slice(0, MAX_TIMERS)) {
      const cur = this.timers.get(t.id);
      if (!cur) continue;
      if (cur.repeat) {
        cur.dueMs = this.clockMs + Math.max(cur.intervalMs, MIN_INTERVAL_MS);
      } else {
        this.timers.delete(t.id);
      }
      if (typeof this.exports.capp_on_timer === "function") {
        this.exports.capp_on_timer(t.id);
        this.checkMemoryCeiling();
        fired += 1;
      }
    }
    return fired;
  }

  unmount(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of this.timers.values()) {
      if (t.nativeHandle !== undefined) {
        if (t.repeat) clearInterval(t.nativeHandle);
        else clearTimeout(t.nativeHandle);
      }
    }
    this.timers.clear();
    this.exports.capp_unmount?.();
  }
}
