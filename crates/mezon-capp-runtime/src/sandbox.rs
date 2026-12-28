use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use rand::rngs::OsRng;
use rand::RngCore;
use rquickjs::{Context, Function, Runtime, TypedArray};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum SandboxError {
    #[error("QuickJS-ng error: {0}")]
    Js(String),
    #[error("Execution timed out after {0} ms")]
    Timeout(u64),
}

fn js_utf8_encode<'js>(
    ctx: rquickjs::Ctx<'js>,
    s: String,
) -> rquickjs::Result<TypedArray<'js, u8>> {
    TypedArray::new(ctx, s.into_bytes())
}

fn js_random_bytes<'js>(
    ctx: rquickjs::Ctx<'js>,
    len: usize,
) -> rquickjs::Result<TypedArray<'js, u8>> {
    let mut buf = vec![0u8; len.min(4096)];
    OsRng.fill_bytes(&mut buf);
    TypedArray::new(ctx, buf)
}

const BOOTSTRAP_SHIM: &str = r#"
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
        const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength || bytes.length || 0);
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
"#;

pub struct QuickJsSandbox {
    rt: Runtime,
    ctx: Context,
    start_instant: Instant,
    deadline_ms: Arc<AtomicU64>,
    timed_out: Arc<AtomicBool>,
    tick_timeout_ms: u64,
    commits: Arc<Mutex<Vec<Vec<u8>>>>,
    cap_calls: Arc<Mutex<Vec<Vec<u8>>>>,
    surface_frames: Arc<Mutex<Vec<Vec<u8>>>>,
    logs: Arc<Mutex<Vec<(String, String)>>>,
}

impl QuickJsSandbox {
    pub fn new(max_heap_bytes: usize, tick_timeout_ms: u64) -> Result<Self, SandboxError> {
        let rt = Runtime::new().map_err(|e| SandboxError::Js(e.to_string()))?;
        rt.set_memory_limit(max_heap_bytes);

        let start_instant = Instant::now();
        let deadline_ms = Arc::new(AtomicU64::new(u64::MAX));
        let timed_out = Arc::new(AtomicBool::new(false));

        let dl_clone = deadline_ms.clone();
        let to_clone = timed_out.clone();
        let start_clone = start_instant;
        rt.set_interrupt_handler(Some(Box::new(move || {
            let dl = dl_clone.load(Ordering::Relaxed);
            if dl != u64::MAX && start_clone.elapsed().as_millis() as u64 >= dl {
                to_clone.store(true, Ordering::Relaxed);
                true
            } else {
                false
            }
        })));

        let ctx = Context::full(&rt).map_err(|e| SandboxError::Js(e.to_string()))?;
        let commits = Arc::new(Mutex::new(Vec::new()));
        let cap_calls = Arc::new(Mutex::new(Vec::new()));
        let surface_frames = Arc::new(Mutex::new(Vec::new()));
        let logs = Arc::new(Mutex::new(Vec::new()));

        ctx.with(|c| -> Result<(), SandboxError> {
            let g = c.globals();

            let commits_c = commits.clone();
            g.set(
                "__mezon_send_commit",
                Function::new(c.clone(), move |arr: TypedArray<'_, u8>| {
                    if let Some(bytes) = arr.as_bytes() {
                        commits_c.lock().unwrap().push(bytes.to_vec());
                    }
                })
                .map_err(|e| SandboxError::Js(e.to_string()))?,
            )
            .map_err(|e| SandboxError::Js(e.to_string()))?;

            let cap_c = cap_calls.clone();
            g.set(
                "__mezon_send_cap_call",
                Function::new(c.clone(), move |arr: TypedArray<'_, u8>| {
                    if let Some(bytes) = arr.as_bytes() {
                        cap_c.lock().unwrap().push(bytes.to_vec());
                    }
                })
                .map_err(|e| SandboxError::Js(e.to_string()))?,
            )
            .map_err(|e| SandboxError::Js(e.to_string()))?;

            let surf_c = surface_frames.clone();
            g.set(
                "__mezon_send_surface_frame",
                Function::new(c.clone(), move |arr: TypedArray<'_, u8>| {
                    if let Some(bytes) = arr.as_bytes() {
                        surf_c.lock().unwrap().push(bytes.to_vec());
                    }
                })
                .map_err(|e| SandboxError::Js(e.to_string()))?,
            )
            .map_err(|e| SandboxError::Js(e.to_string()))?;

            let logs_c = logs.clone();
            g.set(
                "__mezon_log",
                Function::new(c.clone(), move |lvl: String, msg: String| {
                    logs_c.lock().unwrap().push((lvl, msg));
                })
                .map_err(|e| SandboxError::Js(e.to_string()))?,
            )
            .map_err(|e| SandboxError::Js(e.to_string()))?;

            g.set(
                "__mezon_utf8_encode",
                Function::new(c.clone(), js_utf8_encode)
                    .map_err(|e| SandboxError::Js(e.to_string()))?,
            )
            .map_err(|e| SandboxError::Js(e.to_string()))?;

            g.set(
                "__mezon_utf8_decode",
                Function::new(c.clone(), |arr: TypedArray<'_, u8>| -> String {
                    let bytes = arr.as_bytes().unwrap_or(&[]);
                    String::from_utf8_lossy(bytes).into_owned()
                })
                .map_err(|e| SandboxError::Js(e.to_string()))?,
            )
            .map_err(|e| SandboxError::Js(e.to_string()))?;

            g.set(
                "__mezon_random_bytes",
                Function::new(c.clone(), js_random_bytes)
                    .map_err(|e| SandboxError::Js(e.to_string()))?,
            )
            .map_err(|e| SandboxError::Js(e.to_string()))?;

            c.eval::<(), _>(BOOTSTRAP_SHIM)
                .map_err(|e| SandboxError::Js(e.to_string()))?;
            Ok(())
        })?;

        Ok(Self {
            rt,
            ctx,
            start_instant,
            deadline_ms,
            timed_out,
            tick_timeout_ms,
            commits,
            cap_calls,
            surface_frames,
            logs,
        })
    }

    fn arm_deadline(&self) {
        self.timed_out.store(false, Ordering::Relaxed);
        let now_ms = self.start_instant.elapsed().as_millis() as u64;
        self.deadline_ms
            .store(now_ms.saturating_add(self.tick_timeout_ms), Ordering::Relaxed);
    }

    fn disarm_deadline(&self) {
        self.deadline_ms.store(u64::MAX, Ordering::Relaxed);
    }

    fn pump_jobs(&self) -> Result<(), SandboxError> {
        loop {
            match self.rt.execute_pending_job() {
                Ok(true) => {
                    if self.timed_out.load(Ordering::Relaxed) {
                        return Err(SandboxError::Timeout(self.tick_timeout_ms));
                    }
                }
                Ok(false) => break,
                Err(e) => {
                    if self.timed_out.load(Ordering::Relaxed) {
                        return Err(SandboxError::Timeout(self.tick_timeout_ms));
                    }
                    return Err(SandboxError::Js(format!("Pending job error: {e:?}")));
                }
            }
        }
        Ok(())
    }

    pub fn eval_script(&self, code: &str) -> Result<(), SandboxError> {
        self.arm_deadline();
        let res = self.ctx.with(|c| c.eval::<(), _>(code));
        let pump_res = if res.is_ok() { self.pump_jobs() } else { Ok(()) };
        self.disarm_deadline();

        if self.timed_out.load(Ordering::Relaxed) {
            return Err(SandboxError::Timeout(self.tick_timeout_ms));
        }
        res.map_err(|e| SandboxError::Js(format!("{e:?}")))?;
        pump_res
    }

    pub fn mount_app(
        &self,
        instance_id: &str,
        user_id: &str,
        display_name: &str,
        channel_id: &str,
    ) -> Result<(), SandboxError> {
        self.mount_app_with_features(
            instance_id,
            user_id,
            display_name,
            channel_id,
            &[
                "surface2d",
                "wasm_compute",
                "sfu_audio_meter",
                "sfu_remote_video",
                "payments",
            ],
        )
    }

    pub fn mount_app_with_features(
        &self,
        instance_id: &str,
        user_id: &str,
        display_name: &str,
        channel_id: &str,
        supported_features: &[&str],
    ) -> Result<(), SandboxError> {
        let features_json = serde_json::to_string(supported_features).unwrap_or_else(|_| "[]".into());
        let mount_script = format!(
            r#"
(function() {{
  const mountFn = globalThis.__MEZON_MOUNT__;
  if (typeof mountFn !== "function") {{
    throw new Error("Bundle did not register globalThis.__MEZON_MOUNT__ via defineApp()");
  }}
  const mounted = mountFn({{
    instanceId: {inst},
    platform: "desktop",
    hostVersion: "2.4.0",
    supportedFeatures: {features},
    user: {{ scopedId: {uid}, displayName: {uname} }},
    channel: {{ scopedId: {cid}, type: "channel" }},
    bridge: {{
      sendCommit: (u8) => globalThis.__mezon_send_commit(u8),
      sendCapCall: (u8) => globalThis.__mezon_send_cap_call(u8),
      sendSurfaceFrame: (u8) => globalThis.__mezon_send_surface_frame(u8),
    }},
  }});
  globalThis.__MEZON_MOUNTED_INSTANCE__ = mounted;
  globalThis.__mezon_receive_host_msg = (u8) => {{
    mounted.runtime.receiveHostMessage(u8);
  }};
  mounted.runtime.triggerMount();
  mounted.runtime.flushNow();
}})();
"#,
            inst = serde_json::to_string(instance_id).unwrap(),
            features = features_json,
            uid = serde_json::to_string(user_id).unwrap(),
            uname = serde_json::to_string(display_name).unwrap(),
            cid = serde_json::to_string(channel_id).unwrap(),
        );
        self.eval_script(&mount_script)
    }

    pub fn receive_host_message(&self, bytes: &[u8]) -> Result<(), SandboxError> {
        self.arm_deadline();
        let res = self.ctx.with(|c| -> Result<(), SandboxError> {
            let g = c.globals();
            let handler: Function = g
                .get("__mezon_receive_host_msg")
                .map_err(|e| SandboxError::Js(e.to_string()))?;
            let arr = TypedArray::new(c.clone(), bytes.to_vec())
                .map_err(|e| SandboxError::Js(e.to_string()))?;
            handler
                .call::<_, ()>((arr,))
                .map_err(|e| SandboxError::Js(e.to_string()))?;
            Ok(())
        });
        let pump_res = if res.is_ok() { self.pump_jobs() } else { Ok(()) };
        self.disarm_deadline();
        if self.timed_out.load(Ordering::Relaxed) {
            return Err(SandboxError::Timeout(self.tick_timeout_ms));
        }
        res?;
        pump_res
    }

    pub fn drain_commits(&self) -> Vec<Vec<u8>> {
        let mut guard = self.commits.lock().unwrap();
        std::mem::take(&mut *guard)
    }

    pub fn drain_cap_calls(&self) -> Vec<Vec<u8>> {
        let mut guard = self.cap_calls.lock().unwrap();
        std::mem::take(&mut *guard)
    }

    pub fn drain_surface_frames(&self) -> Vec<Vec<u8>> {
        let mut guard = self.surface_frames.lock().unwrap();
        std::mem::take(&mut *guard)
    }

    pub fn logs(&self) -> Vec<(String, String)> {
        self.logs.lock().unwrap().clone()
    }
}
