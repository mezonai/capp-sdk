#include "sandbox.hpp"
#include "crypto.hpp"
#include "json.hpp"
#include "wire.hpp"

#include "quickjs.h"

#include <algorithm>
#include <cstring>

namespace mezon::capp {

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
  let nextTimerId = 1;
  const activeTimers = new Set();
  if (!g.setTimeout) {
    g.setTimeout = (fn) => {
      const id = nextTimerId++;
      activeTimers.add(id);
      Promise.resolve().then(() => {
        if (activeTimers.delete(id)) fn();
      });
      return id;
    };
    g.clearTimeout = (id) => { activeTimers.delete(id); };
  }
  if (!g.crypto) {
    g.crypto = {
      getRandomValues(arr) {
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
    if (auto* sb = get_sandbox(ctx)) sb->push_commit(std::move(buf));
    return JS_UNDEFINED;
}

JSValue js_send_cap_call(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    std::vector<uint8_t> buf;
    if (!read_uint8_array_arg(ctx, argv[0], buf)) return JS_EXCEPTION;
    if (auto* sb = get_sandbox(ctx)) sb->push_cap_call(std::move(buf));
    return JS_UNDEFINED;
}

JSValue js_send_surface_frame(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    if (argc < 1) return JS_UNDEFINED;
    std::vector<uint8_t> buf;
    if (!read_uint8_array_arg(ctx, argv[0], buf)) return JS_EXCEPTION;
    if (auto* sb = get_sandbox(ctx)) sb->push_surface_frame(std::move(buf));
    return JS_UNDEFINED;
}

JSValue js_log(JSContext* ctx, JSValueConst, int argc, JSValueConst* argv) {
    std::string lvl = "info";
    std::string msg;
    if (argc >= 1) {
        if (const char* s = JS_ToCString(ctx, argv[0])) {
            lvl = s;
            JS_FreeCString(ctx, s);
        }
    }
    if (argc >= 2) {
        if (const char* s = JS_ToCString(ctx, argv[1])) {
            msg = s;
            JS_FreeCString(ctx, s);
        }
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
    size_t n = (req <= 0) ? 0 : std::min<size_t>(static_cast<size_t>(req), 4096);
    std::vector<uint8_t> buf(n, 0);
    if (n > 0) random_bytes(buf.data(), n);
    return JS_NewUint8ArrayCopy(ctx, buf.data(), n);
}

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
        } catch (...) {
            JS_FreeValue(ctx_, g);
            throw;
        }
        JS_FreeValue(ctx_, g);

        eval_script(kBootstrapShim, "<bootstrap>");
    } catch (...) {
        JS_SetInterruptHandler(rt_, nullptr, nullptr);
        JS_FreeContext(ctx_);
        ctx_ = nullptr;
        JS_FreeRuntime(rt_);
        rt_ = nullptr;
        throw;
    }
}

QuickJsSandbox::~QuickJsSandbox() {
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
    std::lock_guard<std::mutex> lock(mu_);
    commits_.push_back(std::move(bytes));
}

void QuickJsSandbox::push_cap_call(std::vector<uint8_t> bytes) {
    std::lock_guard<std::mutex> lock(mu_);
    cap_calls_.push_back(std::move(bytes));
}

void QuickJsSandbox::push_surface_frame(std::vector<uint8_t> bytes) {
    std::lock_guard<std::mutex> lock(mu_);
    surface_frames_.push_back(std::move(bytes));
}

void QuickJsSandbox::push_log(std::string level, std::string msg) {
    std::lock_guard<std::mutex> lock(mu_);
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
    arm_deadline();
    JSValue val = JS_Eval(ctx_, code.data(), code.size(), filename, JS_EVAL_TYPE_GLOBAL);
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
        {"surface2d", "wasm_compute", "sfu_audio_meter", "sfu_remote_video", "payments"});
}

void QuickJsSandbox::mount_app_with_features(
    const std::string& instance_id,
    const std::string& user_id,
    const std::string& display_name,
    const std::string& channel_id,
    const std::vector<std::string>& supported_features) {
    JsonValue feat_arr = JsonValue::array();
    for (const auto& f : supported_features) feat_arr.push_back(JsonValue(f));

    std::string script;
    script.reserve(1024);
    script += "(function() {\n"
              "  const mountFn = globalThis.__MEZON_MOUNT__;\n"
              "  if (typeof mountFn !== \"function\") {\n"
              "    throw new Error(\"Bundle did not register globalThis.__MEZON_MOUNT__ via defineApp()\");\n"
              "  }\n"
              "  const mounted = mountFn({\n"
              "    instanceId: ";
    script += JsonValue(instance_id).dump();
    script += ",\n    platform: \"desktop\",\n"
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
              "      sendCommit: (u8) => globalThis.__mezon_send_commit(u8),\n"
              "      sendCapCall: (u8) => globalThis.__mezon_send_cap_call(u8),\n"
              "      sendSurfaceFrame: (u8) => globalThis.__mezon_send_surface_frame(u8),\n"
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

}  // namespace mezon::capp
