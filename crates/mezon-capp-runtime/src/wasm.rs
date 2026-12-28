use std::cell::OnceCell;
use thiserror::Error;
use wasmi::{Config, Engine, Linker, Module, Store};

const WASM_MAGIC: [u8; 4] = *b"\0asm";
pub const DEFAULT_WASM_MAX_BYTES: usize = 4 * 1024 * 1024;
pub const DEFAULT_WASM_FUEL: u64 = 5_000_000;

#[derive(Debug, Error)]
pub enum WasmError {
    #[error("Invalid Core Wasm module: {0}")]
    InvalidModule(String),
    #[error("Core Wasm fuel budget exhausted")]
    FuelExhausted,
    #[error("Core Wasm execution error: {0}")]
    Runtime(String),
}

struct CompiledWasmState {
    engine: Engine,
    module: Module,
}

/// Lazy Core Wasm (MVP) interpreter runtime powered by `wasmi` with fuel metering and zero ambient imports.
pub struct WasmComputeEngine {
    raw_bytes: Vec<u8>,
    max_bytes: usize,
    fuel_limit: u64,
    compiled: OnceCell<CompiledWasmState>,
}

impl WasmComputeEngine {
    pub fn new_lazy(raw_bytes: Vec<u8>, max_bytes: usize, fuel_limit: u64) -> Self {
        Self {
            raw_bytes,
            max_bytes: if max_bytes == 0 {
                DEFAULT_WASM_MAX_BYTES
            } else {
                max_bytes
            },
            fuel_limit: if fuel_limit == 0 {
                DEFAULT_WASM_FUEL
            } else {
                fuel_limit
            },
            compiled: OnceCell::new(),
        }
    }

    pub fn is_loaded(&self) -> bool {
        self.compiled.get().is_some()
    }

    fn ensure_compiled(&self) -> Result<&CompiledWasmState, WasmError> {
        if let Some(state) = self.compiled.get() {
            return Ok(state);
        }
        if self.raw_bytes.len() < 8 || self.raw_bytes.len() > self.max_bytes {
            return Err(WasmError::InvalidModule(format!(
                "Invalid Wasm size {} bytes",
                self.raw_bytes.len()
            )));
        }
        if self.raw_bytes[..4] != WASM_MAGIC {
            return Err(WasmError::InvalidModule(
                "Missing Core Wasm \\0asm magic header".into(),
            ));
        }

        let mut config = Config::default();
        config.consume_fuel(true);
        let engine = Engine::new(&config);
        let module = Module::new(&engine, &self.raw_bytes)
            .map_err(|e| WasmError::InvalidModule(e.to_string()))?;

        let _ = self.compiled.set(CompiledWasmState { engine, module });
        self.compiled
            .get()
            .ok_or_else(|| WasmError::Runtime("Wasm cell initialization race".into()))
    }

    pub fn invoke(&self, fn_name: &str, input: &[u8]) -> Result<Vec<u8>, WasmError> {
        let state = self.ensure_compiled()?;
        let mut store = Store::new(&state.engine, ());
        store
            .set_fuel(self.fuel_limit)
            .map_err(|e| WasmError::Runtime(e.to_string()))?;

        let linker = Linker::<()>::new(&state.engine);
        let instance = linker
            .instantiate(&mut store, &state.module)
            .map_err(|e| Self::map_wasmi_err(e, "instantiate"))?
            .start(&mut store)
            .map_err(|e| Self::map_wasmi_err(e, "start"))?;

        let memory = instance
            .get_memory(&store, "memory")
            .ok_or_else(|| WasmError::InvalidModule("Wasm module missing 'memory' export".into()))?;
        let alloc = instance
            .get_typed_func::<i32, i32>(&store, "alloc")
            .map_err(|e| WasmError::InvalidModule(format!("Missing alloc(i32)->i32: {e}")))?;
        let func = instance
            .get_typed_func::<(i32, i32, i32, i32), i32>(&store, fn_name)
            .map_err(|e| WasmError::Runtime(format!("Missing compute fn '{fn_name}': {e}")))?;

        let in_len = input.len() as i32;
        let out_cap = ((input.len() * 2).max(4096)).min(1024 * 1024) as i32;

        let in_ptr = if in_len > 0 {
            alloc
                .call(&mut store, in_len)
                .map_err(|e| Self::map_wasmi_err(e, "alloc_in"))?
        } else {
            0
        };
        let out_ptr = alloc
            .call(&mut store, out_cap)
            .map_err(|e| Self::map_wasmi_err(e, "alloc_out"))?;

        if in_len > 0 {
            memory
                .write(&mut store, in_ptr as usize, input)
                .map_err(|e| WasmError::Runtime(e.to_string()))?;
        }

        let written = func
            .call(&mut store, (in_ptr, in_len, out_ptr, out_cap))
            .map_err(|e| Self::map_wasmi_err(e, fn_name))?;

        if written < 0 || written > out_cap {
            return Err(WasmError::Runtime(format!(
                "Compute function '{fn_name}' returned invalid length {written}"
            )));
        }

        let mut out_buf = vec![0u8; written as usize];
        memory
            .read(&store, out_ptr as usize, &mut out_buf)
            .map_err(|e| WasmError::Runtime(e.to_string()))?;

        if let Ok(dealloc) = instance.get_typed_func::<(i32, i32), ()>(&store, "dealloc") {
            if in_len > 0 {
                let _ = dealloc.call(&mut store, (in_ptr, in_len));
            }
            let _ = dealloc.call(&mut store, (out_ptr, out_cap));
        }

        Ok(out_buf)
    }

    fn map_wasmi_err(err: wasmi::Error, phase: &str) -> WasmError {
        if let Some(trap) = err.as_trap_code() {
            if matches!(trap, wasmi::core::TrapCode::OutOfFuel) {
                return WasmError::FuelExhausted;
            }
        }
        WasmError::Runtime(format!("{phase}: {err}"))
    }
}
