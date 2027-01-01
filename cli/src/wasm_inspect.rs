use anyhow::{bail, Result};
use wasmparser::{ExternalKind, Parser, Payload, TypeRef};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WasmImportEntry {
    pub module: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WasmExportEntry {
    pub name: String,
    pub kind: ExternalKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WasmInspection {
    pub valid_magic: bool,
    pub version: u32,
    pub has_start_section: bool,
    pub imports: Vec<WasmImportEntry>,
    pub exports: Vec<WasmExportEntry>,
    pub initial_memory_pages: u64,
    pub max_memory_pages: Option<u64>,
}

pub fn has_wasm_magic(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && bytes[0..4] == [0x00, 0x61, 0x73, 0x6d]
}

pub fn inspect_wasm_binary(bytes: &[u8]) -> Result<WasmInspection> {
    if bytes.len() < 8 || !has_wasm_magic(bytes) {
        return Ok(WasmInspection {
            valid_magic: false,
            version: 0,
            has_start_section: false,
            imports: Vec::new(),
            exports: Vec::new(),
            initial_memory_pages: 0,
            max_memory_pages: None,
        });
    }

    let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    if version != 1 {
        bail!("Unsupported Core Wasm version: {version}");
    }

    let mut has_start_section = false;
    let mut imports = Vec::new();
    let mut exports = Vec::new();
    let mut initial_memory_pages = 0u64;
    let mut max_memory_pages = None;

    for payload in Parser::new(0).parse_all(bytes) {
        match payload? {
            Payload::Version { num, .. } => {
                if num != 1 {
                    bail!("Unsupported Core Wasm version: {num}");
                }
            }
            Payload::StartSection { .. } => {
                has_start_section = true;
            }
            Payload::ImportSection(reader) => {
                for imp in reader {
                    let imp = imp?;
                    if let TypeRef::Memory(mem) = imp.ty {
                        initial_memory_pages = mem.initial;
                        max_memory_pages = mem.maximum;
                    }
                    imports.push(WasmImportEntry {
                        module: imp.module.to_owned(),
                        name: imp.name.to_owned(),
                    });
                }
            }
            Payload::MemorySection(reader) => {
                for mem in reader {
                    let mem = mem?;
                    initial_memory_pages = mem.initial;
                    max_memory_pages = mem.maximum;
                }
            }
            Payload::ExportSection(reader) => {
                for exp in reader {
                    let exp = exp?;
                    exports.push(WasmExportEntry {
                        name: exp.name.to_owned(),
                        kind: exp.kind,
                    });
                }
            }
            _ => {}
        }
    }

    Ok(WasmInspection {
        valid_magic: true,
        version,
        has_start_section,
        imports,
        exports,
        initial_memory_pages,
        max_memory_pages,
    })
}
