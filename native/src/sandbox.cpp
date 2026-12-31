#include "sandbox.hpp"
#include "crypto.hpp"
#include "json.hpp"
#include "wire.hpp"

#include "quickjs.h"

#include <algorithm>
#include <cstring>

namespace mezon::capp {

struct TimerFireHook {
    JSContext* ctx = nullptr;
    JSValue fn = JS_UNDEFINED;

    TimerFireHook(JSContext* c, JSValue f) : ctx(c), fn(JS_DupValue(c, f)) {}
    ~TimerFireHook() {
        if (ctx && !JS_IsUndefined(fn)) {
            JS_FreeValue(ctx, fn);
        }
    }
    TimerFireHook(const TimerFireHook&) = delete;
    TimerFireHook& operator=(const TimerFireHook&) = delete;
};

namespace {

constexpr const char* kBootstrapShim = R"JS(
(function(g) {
  if (!g.TextEncoder) {
    g.TextEncoder = class TextEncoder {
      encode(str) { return g.__mezon_utf8_encode(String(str ?? "")); }
    };
  }
  if (!g.TextDecoder) {
    g.TextDecoder = class TextDecoder {
      decode(bytes) {
        if (!bytes) return "";
        const u8 = bytes instanceof Uint8Array
          ? bytes
          : new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength || bytes.length || 0);
        return g.__mezon_utf8_decode(u8);
      }
    };
  }
  if (!g.console) {
    g.console = {
      log: (...a) => g.__mezon_log("info", a.map(String).join(" ")),
      info: (...a) => g.__mezon_log("info", a.map(String).join(" ")),
      warn: (...a) => g.__mezon_log("warn", a.map(String).join(" ")),
      error: (...a) => g.__mezon_log("error", a.map(String).join(" ")),
      debug: (...a) => g.__mezon_log("debug", a.map(String).join(" ")),
    };
  }
  if (!g.queueMicrotask) {
    g.queueMicrotask = (fn) => Promise.resolve().then(fn);
  }
  const _sched = g.__mezon_schedule_timer;
  const _cancel = g.__mezon_cancel_timer;
  const _regFire = g.__mezon_register_timer_fire;
  delete g.__mezon_schedule_timer;
  delete g.__mezon_cancel_timer;
  delete g.__mezon_register_timer_fire;

  let nextTimerId = 1;
  let microBurstCount = 0;
  const activeMicroTimers = new Set();
  const scheduledTimers = new Map();
  const _runMicroTimer = (id, fn, args) => {
    if (!activeMicroTimers.delete(id)) return;
    try {
      fn(...args);
    } finally {
      if (activeMicroTimers.size === 0) {
        microBurstCount = 0;
      }
    }
  };
  if (!g.setTimeout) {
    g.setTimeout = (fn, delay = 0, ...args) => {
      if (typeof fn !== "function") throw new TypeError("Timer callback must be a function");
      const id = nextTimerId++;
      const ms = Number(delay) || 0;
      if (ms <= 0 && microBurstCount < 16 && activeMicroTimers.size < 64) {
        activeMicroTimers.add(id);
        microBurstCount++;
        Promise.resolve().then(() => _runMicroTimer(id, fn, args));
      } else {
        const clamped = Math.max(1, Math.min(3600000, Math.floor(ms)));
        if (_sched(id, clamped, false)) {
          scheduledTimers.set(id, { fn, args, repeat: false });
        }
      }
      return id;
    };
    g.clearTimeout = (id) => {
      activeMicroTimers.delete(id);
      if (activeMicroTimers.size === 0) microBurstCount = 0;
      if (scheduledTimers.delete(id)) {
        _cancel(id);
      }
    };
  }
  if (!g.setInterval) {
    g.setInterval = (fn, delay = 50, ...args) => {
      if (typeof fn !== "function") throw new TypeError("Timer callback must be a function");
      const id = nextTimerId++;
      const clamped = Math.max(50, Math.min(3600000, Math.floor(Number(delay) || 0)));
      if (_sched(id, clamped, true)) {
        scheduledTimers.set(id, { fn, args, repeat: true });
      }
      return id;
    };
    g.clearInterval = g.clearTimeout;
  }
  _regFire((id) => {
    microBurstCount = 0;
    const entry = scheduledTimers.get(id);
    if (!entry) return;
    if (!entry.repeat) scheduledTimers.delete(id);
    entry.fn(...entry.args);
  });
  if (!g.crypto) {
    g.crypto = {
      getRandomValues(arr) {
        if (!arr || typeof arr.byteLength !== "number") {
          throw new TypeError("Expected TypedArray");
        }
        if (arr.byteLength > 65536) {
          throw new RangeError("QuotaExceededError: getRandomValues byteLength exceeds 65536");
        }
        const bytes = g.__mezon_random_bytes(arr.byteLength);
        new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength).set(bytes);
        return arr;
      }
    };
  }
})(globalThis);
)JS";

QuickJsSandbox* get_sandbox(JSContext* ctx) {
    return static_cast<QuickJsSandbox*>(JS_GetRuntimeOpaque(JS_GetRuntime(ctx)));
}

std::string consume_exception_message(JSContext* ctx) {
    JSValue exc = JS_GetException(ctx);
    const char* msg = JS_ToCString(ctx, exc);
    std::string out = msg ? msg : "Unknown JS exception";
    if (msg) JS_FreeCString(ctx, msg);
    if (JS_IsObject(exc)) {
        JSValue stack = JS_GetPropertyStr(ctx, exc, "stack");
        if (!JS_IsUndefined(stack) && !JS_IsException(stack)) {
            const char* st = JS_ToCString(ctx, stack);
            if (st && *st) {
                out += "\n";
                out += st;
            }
            if (st) JS_FreeCString(ctx, st);
        }
        JS_FreeValue(ctx, stack);
    }
    JS_FreeValue(ctx, exc);
    return out;
}

bool read_uint8_array_arg(JSContext* ctx, JSValueConst val, std::vector<uint8_t>& out) {
    size_t len = 0;
    uint8_t* ptr = JS_GetUint8Array(ctx, &len, val);
    if (!ptr && JS_HasException(ctx)) {
        return false;
    }
    if (ptr && len > 0) {
        out.assign(ptr, ptr + len);
    } else {
        out.clear();
    }
    return true;
}

// Lossy UTF-8 replacement matching String::from_utf8_lossy
std::string utf8_lossy(const uint8_t* s, size_t n) {
    if (n == 0) return {};
    if (is_valid_utf8(s, n)) {
        return std::string(reinterpret_cast<const char*>(s), n);
    }
    std::string out;
    out.reserve(n);
    for (size_t i = 0; i < n;) {
        uint8_t b = s[i];
        if (b <= 0x7F) {
            out.push_back(static_cast<char>(b));
            ++i;
        } else if ((b & 0xE0) == 0xC0 && i + 1 < n && b >= 0xC2 && (s[i + 1] & 0xC0) == 0x80) {
            out.append(reinterpret_cast<const char*>(s + i), 2);
            i += 2;
        } else if ((b & 0xF0) == 0xE0 && i + 2 < n &&
                   (s[i + 1] & 0xC0) == 0x80 && (s[i + 2] & 0xC0) == 0x80 &&
                   !(b == 0xE0 && s[i + 1] < 0xA0) && !(b == 0xED && s[i + 1] >= 0xA0)) {
            out.append(reinterpret_cast<const char*>(s + i), 3);
            i += 3;
        } else if ((b & 0xF8) == 0xF0 && i + 3 < n &&
                   (s[i + 1] & 0xC0) == 0x80 && (s[i + 2] & 0xC0) == 0x80 && (s[i + 3] & 0xC0) == 0x80 &&
                   !(b == 0xF0 && s[i + 1] < 0x90) && !(b > 0xF4 || (b == 0xF4 && s[i + 1] > 0x8F))) {
            out.append(reinterpret_cast<const char*>(s + i), 4);
            i += 4;
        } else {
            out += "\xEF\xBF\xBD";
            ++i;
        }
    }
    return out;
}

int js_interrupt_cb(JSContext*, void* opaque) {
    auto* sb = static_cast<QuickJsSandbox*>(opaque);
    return (sb && sb->on_interrupt()) ? 1 : 0;
}

JSValue js_send_commit(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    std::vector<uint8_t> buf;
    if (!read_uint8_array_arg(ctx, argv[0], buf)) return JS_EXCEPTION;
    if (buf.size() > 1024 * 1024) {
        return JS_ThrowRangeError(ctx, "Commit payload exceeds 1 MiB limit");
    }
    if (auto* sb = get_sandbox(ctx)) sb->push_commit(std::move(buf));
    return JS_UNDEFINED;
}

JSValue js_send_cap_call(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    std::vector<uint8_t> buf;
    if (!read_uint8_array_arg(ctx, argv[0], buf)) return JS_EXCEPTION;
    if (buf.size() > 2 * 1024 * 1024) {
        return JS_ThrowRangeError(ctx, "CAP_CALL payload exceeds 2 MiB limit");
    }
    if (auto* sb = get_sandbox(ctx)) sb->push_cap_call(std::move(buf));
    return JS_UNDEFINED;
}

JSValue js_send_surface_frame(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    std::vector<uint8_t> buf;
    if (!read_uint8_array_arg(ctx, argv[0], buf)) return JS_EXCEPTION;
    if (buf.size() > MAX_SURFACE2D_BYTES) {
        return JS_ThrowRangeError(ctx, "Surface2D frame exceeds 256 KiB limit");
    }
    if (auto* sb = get_sandbox(ctx)) sb->push_surface_frame(std::move(buf));
    return JS_UNDEFINED;
}

JSValue js_log(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    std::string lvl = "info";
    std::string msg;
    if (argc >= 1) {
        const char* s = JS_ToCString(ctx, argv[0]);
        if (!s) return JS_EXCEPTION;
        lvl = s;
        JS_FreeCString(ctx, s);
    }
    if (argc >= 2) {
        const char* s = JS_ToCString(ctx, argv[1]);
        if (!s) return JS_EXCEPTION;
        msg = s;
        JS_FreeCString(ctx, s);
    }
    if (auto* sb = get_sandbox(ctx)) sb->push_log(std::move(lvl), std::move(msg));
    return JS_UNDEFINED;
}

JSValue js_utf8_encode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_NewUint8ArrayCopy(ctx, nullptr, 0);
    size_t slen = 0;
    const char* s = JS_ToCStringLen(ctx, &slen, argv[0]);
    if (!s) return JS_EXCEPTION;
    JSValue arr = JS_NewUint8ArrayCopy(ctx, reinterpret_cast<const uint8_t*>(s), slen);
    JS_FreeCString(ctx, s);
    return arr;
}

JSValue js_utf8_decode(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_NewStringLen(ctx, "", 0);
    std::vector<uint8_t> buf;
    if (!read_uint8_array_arg(ctx, argv[0], buf)) return JS_EXCEPTION;
    std::string decoded = utf8_lossy(buf.data(), buf.size());
    return JS_NewStringLen(ctx, decoded.data(), decoded.size());
}

JSValue js_random_bytes(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    int64_t req = 0;
    if (argc >= 1 && JS_ToInt64(ctx, &req, argv[0]) != 0) {
        return JS_EXCEPTION;
    }
    if (req < 0 || req > 65536) {
        return JS_ThrowRangeError(ctx, "getRandomValues byteLength must be 0..65536");
    }
    size_t n = static_cast<size_t>(req);
    std::vector<uint8_t> buf(n, 0);
    if (n > 0) random_bytes(buf.data(), n);
    return JS_NewUint8ArrayCopy(ctx, buf.data(), n);
}

JSValue js_schedule_timer(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 3) return JS_NewBool(ctx, 0);
    uint32_t id = 0;
    int64_t delay_ms = 0;
    if (JS_ToUint32(ctx, &id, argv[0]) != 0 || JS_ToInt64(ctx, &delay_ms, argv[1]) != 0) {
        return JS_EXCEPTION;
    }
    int rep = JS_ToBool(ctx, argv[2]);
    if (rep < 0) return JS_EXCEPTION;
    bool ok = false;
    if (auto* sb = get_sandbox(ctx)) {
        ok = sb->schedule_timer(id, delay_ms > 0 ? static_cast<uint64_t>(delay_ms) : 0ULL, rep != 0);
    }
    return JS_NewBool(ctx, ok ? 1 : 0);
}

JSValue js_cancel_timer(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    uint32_t id = 0;
    if (JS_ToUint32(ctx, &id, argv[0]) != 0) return JS_EXCEPTION;
    if (auto* sb = get_sandbox(ctx)) sb->cancel_timer(id);
    return JS_UNDEFINED;
}

JSValue js_register_timer_fire(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1 || !JS_IsFunction(ctx, argv[0])) {
        return JS_ThrowTypeError(ctx, "Expected fire callback function");
    }
    if (auto* sb = get_sandbox(ctx)) {
        sb->set_timer_hook(std::make_unique<TimerFireHook>(ctx, argv[0]));
    }
    return JS_UNDEFINED;
}

struct DeadlineGuard {
    QuickJsSandbox& sb;
    void (QuickJsSandbox::*arm)();
    void (QuickJsSandbox::*disarm)();
    DeadlineGuard(QuickJsSandbox& s, void (QuickJsSandbox::*a)(), void (QuickJsSandbox::*d)())
        : sb(s), arm(a), disarm(d) {
        (sb.*arm)();
    }
    ~DeadlineGuard() { (sb.*disarm)(); }
};

void bind_global_fn(JSContext* ctx, JSValue global, const char* name, JSCFunction* fn, int argc) {
    JSValue f = JS_NewCFunction(ctx, fn, name, argc);
    if (JS_IsException(f)) {
        throw SandboxError(SandboxError::Kind::Js, consume_exception_message(ctx));
    }
    if (JS_SetPropertyStr(ctx, global, name, f) < 0) {
        throw SandboxError(SandboxError::Kind::Js, consume_exception_message(ctx));
    }
}

}  // namespace

QuickJsSandbox::QuickJsSandbox(size_t max_heap_bytes, uint64_t tick_timeout_ms)
    : start_time_(std::chrono::steady_clock::now()),
      tick_timeout_ms_(tick_timeout_ms) {
    rt_ = JS_NewRuntime();
    if (!rt_) throw SandboxError(SandboxError::Kind::Js, "JS_NewRuntime failed");
    JS_SetMemoryLimit(rt_, max_heap_bytes);
    JS_SetRuntimeOpaque(rt_, this);
    JS_SetInterruptHandler(rt_, js_interrupt_cb, this);

    ctx_ = JS_NewContext(rt_);
    if (!ctx_) {
        JS_FreeRuntime(rt_);
        rt_ = nullptr;
        throw SandboxError(SandboxError::Kind::Js, "JS_NewContext failed");
    }

    try {
        JSValue g = JS_GetGlobalObject(ctx_);
        try {
            bind_global_fn(ctx_, g, "__mezon_send_commit", js_send_commit, 1);
            bind_global_fn(ctx_, g, "__mezon_send_cap_call", js_send_cap_call, 1);
            bind_global_fn(ctx_, g, "__mezon_send_surface_frame", js_send_surface_frame, 1);
            bind_global_fn(ctx_, g, "__mezon_log", js_log, 2);
            bind_global_fn(ctx_, g, "__mezon_utf8_encode", js_utf8_encode, 1);
            bind_global_fn(ctx_, g, "__mezon_utf8_decode", js_utf8_decode, 1);
            bind_global_fn(ctx_, g, "__mezon_random_bytes", js_random_bytes, 1);
            bind_global_fn(ctx_, g, "__mezon_schedule_timer", js_schedule_timer, 3);
            bind_global_fn(ctx_, g, "__mezon_cancel_timer", js_cancel_timer, 1);
            bind_global_fn(ctx_, g, "__mezon_register_timer_fire", js_register_timer_fire, 1);
        } catch (...) {
            JS_FreeValue(ctx_, g);
            throw;
        }
        JS_FreeValue(ctx_, g);

        eval_script(kBootstrapShim, "<bootstrap>");
    } catch (...) {
        timer_hook_.reset();
        JS_SetInterruptHandler(rt_, nullptr, nullptr);
        JS_FreeContext(ctx_);
        ctx_ = nullptr;
        JS_FreeRuntime(rt_);
        rt_ = nullptr;
        throw;
    }
}

QuickJsSandbox::~QuickJsSandbox() {
    timer_hook_.reset();
    if (rt_) JS_SetInterruptHandler(rt_, nullptr, nullptr);
    if (ctx_) JS_FreeContext(ctx_);
    if (rt_) JS_FreeRuntime(rt_);
}

bool QuickJsSandbox::on_interrupt() {
    uint64_t dl = deadline_ms_.load(std::memory_order_relaxed);
    if (dl == UINT64_MAX) return false;
    auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
                       std::chrono::steady_clock::now() - start_time_)
                       .count();
    if (static_cast<uint64_t>(elapsed) >= dl) {
        timed_out_.store(true, std::memory_order_relaxed);
        return true;
    }
    return false;
}

void QuickJsSandbox::arm_deadline() {
    timed_out_.store(false, std::memory_order_relaxed);
    auto now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                      std::chrono::steady_clock::now() - start_time_)
                      .count();
    deadline_ms_.store(static_cast<uint64_t>(now_ms) + tick_timeout_ms_, std::memory_order_relaxed);
}

void QuickJsSandbox::disarm_deadline() {
    deadline_ms_.store(UINT64_MAX, std::memory_order_relaxed);
}

void QuickJsSandbox::push_commit(std::vector<uint8_t> bytes) {
    static constexpr size_t kMaxQueued = 256;
    std::lock_guard<std::mutex> lock(mu_);
    if (commits_.size() >= kMaxQueued) return;
    commits_.push_back(std::move(bytes));
}

void QuickJsSandbox::push_cap_call(std::vector<uint8_t> bytes) {
    static constexpr size_t kMaxQueued = 256;
    std::lock_guard<std::mutex> lock(mu_);
    if (cap_calls_.size() >= kMaxQueued) return;
    cap_calls_.push_back(std::move(bytes));
}

void QuickJsSandbox::push_surface_frame(std::vector<uint8_t> bytes) {
    static constexpr size_t kMaxQueued = 64;
    std::lock_guard<std::mutex> lock(mu_);
    if (surface_frames_.size() >= kMaxQueued) return;
    surface_frames_.push_back(std::move(bytes));
}

void QuickJsSandbox::push_log(std::string level, std::string msg) {
    static constexpr size_t kMaxLogEntries = 256;
    static constexpr size_t kMaxLogMsgBytes = 4096;
    if (msg.size() > kMaxLogMsgBytes) msg.resize(kMaxLogMsgBytes);
    std::lock_guard<std::mutex> lock(mu_);
    if (logs_.size() >= kMaxLogEntries) {
        logs_.erase(logs_.begin());
    }
    logs_.emplace_back(std::move(level), std::move(msg));
}

void QuickJsSandbox::pump_jobs() {
    JSContext* job_ctx = nullptr;
    while (true) {
        int rc = JS_ExecutePendingJob(rt_, &job_ctx);
        if (rc == 0) break;
        if (rc < 0) {
            std::string err = job_ctx ? consume_exception_message(job_ctx) : "Pending job error";
            if (timed_out_.load(std::memory_order_relaxed)) {
                throw SandboxError(SandboxError::Kind::Timeout,
                                   "Execution timed out after " + std::to_string(tick_timeout_ms_) + " ms",
                                   tick_timeout_ms_);
            }
            throw SandboxError(SandboxError::Kind::Js, err);
        }
        if (timed_out_.load(std::memory_order_relaxed)) {
            throw SandboxError(SandboxError::Kind::Timeout,
                               "Execution timed out after " + std::to_string(tick_timeout_ms_) + " ms",
                               tick_timeout_ms_);
        }
    }
}

void QuickJsSandbox::eval_script(std::string_view code, const char* filename) {
    std::string nul_code(code);
    arm_deadline();
    JSValue val = JS_Eval(ctx_, nul_code.c_str(), nul_code.size(), filename, JS_EVAL_TYPE_GLOBAL);
    bool is_exc = JS_IsException(val);
    std::string exc_msg;
    if (is_exc) {
        exc_msg = consume_exception_message(ctx_);
    } else {
        JS_FreeValue(ctx_, val);
    }

    try {
        if (!is_exc) pump_jobs();
    } catch (...) {
        disarm_deadline();
        throw;
    }
    disarm_deadline();

    if (timed_out_.load(std::memory_order_relaxed)) {
        throw SandboxError(SandboxError::Kind::Timeout,
                           "Execution timed out after " + std::to_string(tick_timeout_ms_) + " ms",
                           tick_timeout_ms_);
    }
    if (is_exc) {
        throw SandboxError(SandboxError::Kind::Js, exc_msg);
    }
}

void QuickJsSandbox::mount_app(
    const std::string& instance_id,
    const std::string& user_id,
    const std::string& display_name,
    const std::string& channel_id) {
    mount_app_with_features(
        instance_id, user_id, display_name, channel_id,
        {"surface2d", "wasm_compute", "chat_card_post", "sfu_audio_meter", "sfu_remote_video", "payments"});
}

void QuickJsSandbox::mount_app_with_features(
    const std::string& instance_id,
    const std::string& user_id,
    const std::string& display_name,
    const std::string& channel_id,
    const std::vector<std::string>& supported_features,
    std::string_view platform_name) {
    JsonValue feat_arr = JsonValue::array();
    for (const auto& f : supported_features) feat_arr.push_back(JsonValue(f));

    std::string script;
    script.reserve(1024);
    script += "(function() {\n"
              "  const mountFn = globalThis.__MEZON_MOUNT__;\n"
              "  if (typeof mountFn !== \"function\") {\n"
              "    throw new Error(\"Bundle did not register globalThis.__MEZON_MOUNT__ via defineApp()\");\n"
              "  }\n"
              "  const _sendCommit = globalThis.__mezon_send_commit;\n"
              "  const _sendCapCall = globalThis.__mezon_send_cap_call;\n"
              "  const _sendSurface = globalThis.__mezon_send_surface_frame;\n"
              "  delete globalThis.__mezon_send_commit;\n"
              "  delete globalThis.__mezon_send_cap_call;\n"
              "  delete globalThis.__mezon_send_surface_frame;\n"
              "  const mounted = mountFn({\n"
              "    instanceId: ";
    script += JsonValue(instance_id).dump();
    script += ",\n    platform: ";
    script += JsonValue(std::string(platform_name)).dump();
    script += ",\n"
              "    hostVersion: \"2.4.0\",\n"
              "    supportedFeatures: ";
    script += feat_arr.dump();
    script += ",\n    user: { scopedId: ";
    script += JsonValue(user_id).dump();
    script += ", displayName: ";
    script += JsonValue(display_name).dump();
    script += " },\n    channel: { scopedId: ";
    script += JsonValue(channel_id).dump();
    script += ", type: \"channel\" },\n"
              "    bridge: {\n"
              "      sendCommit: (u8) => _sendCommit(u8),\n"
              "      sendCapCall: (u8) => _sendCapCall(u8),\n"
              "      sendSurfaceFrame: (u8) => _sendSurface(u8),\n"
              "    },\n"
              "  });\n"
              "  globalThis.__MEZON_MOUNTED_INSTANCE__ = mounted;\n"
              "  globalThis.__mezon_receive_host_msg = (u8) => {\n"
              "    mounted.runtime.receiveHostMessage(u8);\n"
              "  };\n"
              "  mounted.runtime.triggerMount();\n"
              "  mounted.runtime.flushNow();\n"
              "})();\n";

    eval_script(script, "<mount>");
}

void QuickJsSandbox::receive_host_message(const uint8_t* bytes, size_t len) {
    arm_deadline();
    JSValue g = JS_GetGlobalObject(ctx_);
    JSValue handler = JS_GetPropertyStr(ctx_, g, "__mezon_receive_host_msg");
    JS_FreeValue(ctx_, g);
    if (JS_IsException(handler)) {
        disarm_deadline();
        std::string err = consume_exception_message(ctx_);
        throw SandboxError(SandboxError::Kind::Js, err);
    }

    JSValue arr = JS_NewUint8ArrayCopy(ctx_, bytes, len);
    if (JS_IsException(arr)) {
        JS_FreeValue(ctx_, handler);
        disarm_deadline();
        std::string err = consume_exception_message(ctx_);
        throw SandboxError(SandboxError::Kind::Js, err);
    }

    JSValue argv[1] = {arr};
    JSValue ret = JS_Call(ctx_, handler, JS_UNDEFINED, 1, argv);
    JS_FreeValue(ctx_, arr);
    JS_FreeValue(ctx_, handler);

    bool is_exc = JS_IsException(ret);
    std::string exc_msg;
    if (is_exc) {
        exc_msg = consume_exception_message(ctx_);
    } else {
        JS_FreeValue(ctx_, ret);
    }

    try {
        if (!is_exc) pump_jobs();
    } catch (...) {
        disarm_deadline();
        throw;
    }
    disarm_deadline();

    if (timed_out_.load(std::memory_order_relaxed)) {
        throw SandboxError(SandboxError::Kind::Timeout,
                           "Execution timed out after " + std::to_string(tick_timeout_ms_) + " ms",
                           tick_timeout_ms_);
    }
    if (is_exc) {
        throw SandboxError(SandboxError::Kind::Js, exc_msg);
    }
}

std::vector<std::vector<uint8_t>> QuickJsSandbox::drain_commits() {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<std::vector<uint8_t>> out;
    out.swap(commits_);
    return out;
}

std::vector<std::vector<uint8_t>> QuickJsSandbox::drain_cap_calls() {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<std::vector<uint8_t>> out;
    out.swap(cap_calls_);
    return out;
}

std::vector<std::vector<uint8_t>> QuickJsSandbox::drain_surface_frames() {
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<std::vector<uint8_t>> out;
    out.swap(surface_frames_);
    return out;
}

std::vector<std::pair<std::string, std::string>> QuickJsSandbox::logs() const {
    std::lock_guard<std::mutex> lock(mu_);
    return logs_;
}

void QuickJsSandbox::set_timer_hook(std::unique_ptr<TimerFireHook> hook) {
    timer_hook_ = std::move(hook);
}

void QuickJsSandbox::sync_clock(uint64_t elapsed_ms) {
    std::lock_guard<std::mutex> lock(mu_);
    if (elapsed_ms > clock_ms_) clock_ms_ = elapsed_ms;
}

bool QuickJsSandbox::schedule_timer(uint32_t id, uint64_t delay_ms, bool repeat) {
    static constexpr size_t kMaxTimers = 64;
    static constexpr uint64_t kMaxDelayMs = 3'600'000ULL;
    uint64_t clamped = std::min(delay_ms, kMaxDelayMs);
    if (repeat) clamped = std::max<uint64_t>(clamped, 50ULL);
    std::lock_guard<std::mutex> lock(mu_);
    if (timers_.size() >= kMaxTimers && timers_.count(id) == 0) {
        return false;
    }
    uint64_t due = (clock_ms_ > UINT64_MAX - clamped) ? UINT64_MAX : (clock_ms_ + clamped);
    timers_[id] = ScheduledTimer{id, due, clamped, repeat};
    return true;
}

void QuickJsSandbox::cancel_timer(uint32_t id) {
    std::lock_guard<std::mutex> lock(mu_);
    timers_.erase(id);
}

int64_t QuickJsSandbox::next_timer_delay_ms() const {
    std::lock_guard<std::mutex> lock(mu_);
    if (timers_.empty()) return -1;
    uint64_t min_due = UINT64_MAX;
    for (const auto& kv : timers_) {
        if (kv.second.due_ms < min_due) min_due = kv.second.due_ms;
    }
    if (min_due <= clock_ms_) return 0;
    uint64_t delta = min_due - clock_ms_;
    return static_cast<int64_t>(std::min<uint64_t>(delta, static_cast<uint64_t>(INT64_MAX)));
}

int32_t QuickJsSandbox::tick_timers(uint64_t elapsed_ms) {
    static constexpr int32_t kMaxFiresPerTick = 64;
    std::vector<uint32_t> due_ids;
    {
        std::lock_guard<std::mutex> lock(mu_);
        if (elapsed_ms > clock_ms_) clock_ms_ = elapsed_ms;
        std::vector<std::pair<uint64_t, uint32_t>> due;
        for (const auto& kv : timers_) {
            if (kv.second.due_ms <= clock_ms_) {
                due.emplace_back(kv.second.due_ms, kv.first);
            }
        }
        std::sort(due.begin(), due.end());
        for (const auto& item : due) {
            if (static_cast<int32_t>(due_ids.size()) >= kMaxFiresPerTick) break;
            uint32_t id = item.second;
            auto it = timers_.find(id);
            if (it == timers_.end()) continue;
            due_ids.push_back(id);
            if (it->second.repeat) {
                uint64_t iv = std::max<uint64_t>(it->second.interval_ms, 50ULL);
                it->second.due_ms = (clock_ms_ > UINT64_MAX - iv) ? UINT64_MAX : (clock_ms_ + iv);
            } else {
                timers_.erase(it);
            }
        }
    }

    last_tick_had_exception_ = false;
    if (due_ids.empty() || !timer_hook_ || JS_IsUndefined(timer_hook_->fn)) return 0;

    arm_deadline();
    int32_t fired = 0;
    try {
        for (uint32_t id : due_ids) {
            JSValue arg = JS_NewUint32(ctx_, id);
            JSValue argv[1] = {arg};
            JSValue ret = JS_Call(ctx_, timer_hook_->fn, JS_UNDEFINED, 1, argv);
            JS_FreeValue(ctx_, arg);

            bool is_exc = JS_IsException(ret);
            std::string exc_msg;
            if (is_exc) {
                exc_msg = consume_exception_message(ctx_);
            } else {
                JS_FreeValue(ctx_, ret);
            }

            if (timed_out_.load(std::memory_order_relaxed)) {
                throw SandboxError(SandboxError::Kind::Timeout,
                                   "Execution timed out after " + std::to_string(tick_timeout_ms_) + " ms",
                                   tick_timeout_ms_);
            }
            if (is_exc) {
                last_tick_had_exception_ = true;
                push_log("error", exc_msg);
                continue;
            }

            try {
                pump_jobs();
            } catch (const SandboxError& e) {
                if (e.kind == SandboxError::Kind::Timeout || timed_out_.load(std::memory_order_relaxed)) {
                    throw;
                }
                last_tick_had_exception_ = true;
                push_log("error", e.what());
            }
            if (timed_out_.load(std::memory_order_relaxed)) {
                throw SandboxError(SandboxError::Kind::Timeout,
                                   "Execution timed out after " + std::to_string(tick_timeout_ms_) + " ms",
                                   tick_timeout_ms_);
            }
            ++fired;
        }
    } catch (...) {
        disarm_deadline();
        throw;
    }
    disarm_deadline();
    return fired;
}

}  // namespace mezon::capp
