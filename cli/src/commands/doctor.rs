use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::manifest::{clamp_host_budgets, validate_manifest, UiMode};
use crate::mza::{open_mza, OpenMzaOptions};
use crate::wasm_inspect::inspect_wasm_binary;

const REQUIRED_WASM_EXPORTS: [&str; 4] = [
    "memory",
    "capp_alloc",
    "capp_mount",
    "capp_on_host_message",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Error,
    Warn,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DoctorFinding {
    pub severity: Severity,
    pub code: String,
    pub message: String,
    pub file: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DoctorReport {
    pub ok: bool,
    pub findings: Vec<DoctorFinding>,
}

fn scan_source_files(dir: &Path, exts: &[&str], out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let full = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            scan_source_files(&full, exts, out);
        } else if ft.is_file() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if exts.iter().any(|e| name.ends_with(e)) {
                out.push(full);
            }
        }
    }
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn contains_token_word(haystack: &str, needle: &str, require_end_boundary: bool) -> bool {
    let h = haystack.as_bytes();
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let end = abs + needle.len();
        let left_ok = if needle.starts_with('<') {
            true
        } else {
            abs == 0 || !is_ident_char(h[abs - 1])
        };
        let right_ok = if require_end_boundary {
            end == h.len() || !is_ident_char(h[end])
        } else {
            true
        };
        if left_ok && right_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

fn uses_video_tile(code: &str) -> bool {
    contains_token_word(code, "NodeKind::VideoTile", true)
        || contains_token_word(code, "MZA_NODE_VIDEO_TILE", true)
        || contains_token_word(code, "<videoTile", true)
}

fn inspect_entry_wasm(
    bytes: &[u8],
    rel_file: &str,
    max_heap_mb: usize,
    max_asset_bytes: usize,
    findings: &mut Vec<DoctorFinding>,
) {
    if bytes.len() > max_asset_bytes {
        findings.push(DoctorFinding {
            severity: Severity::Error,
            code: "OVERSIZED_BUNDLE".to_owned(),
            message: format!(
                "Bundle entry exceeds {max_asset_bytes} bytes ({} bytes)",
                bytes.len()
            ),
            file: Some(rel_file.to_owned()),
        });
    }

    let info = match inspect_wasm_binary(bytes) {
        Ok(i) => i,
        Err(err) => {
            findings.push(DoctorFinding {
                severity: Severity::Error,
                code: "INVALID_WASM_BINARY".to_owned(),
                message: err.to_string(),
                file: Some(rel_file.to_owned()),
            });
            return;
        }
    };

    if !info.valid_magic {
        findings.push(DoctorFinding {
            severity: Severity::Error,
            code: "INVALID_WASM_MAGIC".to_owned(),
            message: format!("Invalid Core Wasm magic bytes in {rel_file}"),
            file: Some(rel_file.to_owned()),
        });
        return;
    }

    if info.has_start_section {
        findings.push(DoctorFinding {
            severity: Severity::Error,
            code: "BANNED_WASM_START_SECTION".to_owned(),
            message: "Wasm start section (section 8) is forbidden; use capp_mount".to_owned(),
            file: Some(rel_file.to_owned()),
        });
    }

    for imp in &info.imports {
        if imp.module != "mezon" {
            findings.push(DoctorFinding {
                severity: Severity::Error,
                code: "BANNED_WASM_IMPORT".to_owned(),
                message: format!(
                    "Forbidden Wasm import '{}.{}' (only module 'mezon' is allowed)",
                    imp.module, imp.name
                ),
                file: Some(rel_file.to_owned()),
            });
        }
    }

    let export_names: HashSet<&str> = info.exports.iter().map(|e| e.name.as_str()).collect();
    for req in REQUIRED_WASM_EXPORTS {
        if !export_names.contains(req) {
            findings.push(DoctorFinding {
                severity: Severity::Error,
                code: "MISSING_WASM_EXPORT".to_owned(),
                message: format!("Missing required mezon_capp_v1 export '{req}'"),
                file: Some(rel_file.to_owned()),
            });
        }
    }

    let max_pages = (max_heap_mb * 16) as u64; // 1 page = 64 KiB
    if info.initial_memory_pages > max_pages {
        findings.push(DoctorFinding {
            severity: Severity::Error,
            code: "OVERSIZED_WASM_MEMORY".to_owned(),
            message: format!(
                "Initial Wasm memory ({} pages) exceeds tier ceiling ({max_pages} pages)",
                info.initial_memory_pages
            ),
            file: Some(rel_file.to_owned()),
        });
    }
}

pub fn run_doctor(project_dir: &Path) -> DoctorReport {
    let mut findings = Vec::new();
    let manifest_path = project_dir.join("mezon.app.json");

    let manifest = if !manifest_path.is_file() {
        findings.push(DoctorFinding {
            severity: Severity::Error,
            code: "MISSING_MANIFEST".to_owned(),
            message: "mezon.app.json not found".to_owned(),
            file: Some("mezon.app.json".to_owned()),
        });
        None
    } else {
        match fs::read_to_string(&manifest_path)
            .map_err(anyhow::Error::from)
            .and_then(|s| serde_json::from_str::<Value>(&s).map_err(anyhow::Error::from))
        {
            Ok(raw) => {
                let has_min_host = raw
                    .get("min_host_version")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty());
                if !has_min_host {
                    findings.push(DoctorFinding {
                        severity: Severity::Error,
                        code: "MISSING_MIN_HOST_VERSION".to_owned(),
                        message: "mezon.app.json is missing min_host_version".to_owned(),
                        file: Some("mezon.app.json".to_owned()),
                    });
                }
                match validate_manifest(&raw) {
                    Ok(m) => Some(m),
                    Err(err) => {
                        findings.push(DoctorFinding {
                            severity: Severity::Error,
                            code: "INVALID_MANIFEST".to_owned(),
                            message: err.to_string(),
                            file: Some("mezon.app.json".to_owned()),
                        });
                        None
                    }
                }
            }
            Err(err) => {
                findings.push(DoctorFinding {
                    severity: Severity::Error,
                    code: "INVALID_MANIFEST".to_owned(),
                    message: err.to_string(),
                    file: Some("mezon.app.json".to_owned()),
                });
                None
            }
        }
    };

    let mut src_files = Vec::new();
    scan_source_files(
        &project_dir.join("src"),
        &[".rs", ".c", ".cpp", ".cc", ".h", ".hpp", ".ts", ".tsx"],
        &mut src_files,
    );
    let mut found_video_tile = false;
    for file in src_files {
        if let Ok(code) = fs::read_to_string(&file) {
            if uses_video_tile(&code) {
                found_video_tile = true;
                break;
            }
        }
    }

    if let Some(manifest) = manifest {
        let budgets = clamp_host_budgets(&manifest);

        if found_video_tile
            && !manifest.capabilities.sfu_remote_video
            && !manifest.capabilities.sfu_voice_room
        {
            findings.push(DoctorFinding {
                severity: Severity::Error,
                code: "MISSING_SFU_REMOTE_VIDEO_CAP".to_owned(),
                message: "VIDEO_TILE requires capabilities.sfu_remote_video or capabilities.sfu_voice_room: true in mezon.app.json".to_owned(),
                file: Some("mezon.app.json".to_owned()),
            });
        }

        if manifest.ui_mode == UiMode::Retained {
            let entry_path = project_dir.join(&manifest.entry);
            if entry_path.is_file() {
                match fs::read(&entry_path) {
                    Ok(bytes) => inspect_entry_wasm(
                        &bytes,
                        &manifest.entry,
                        budgets.ceilings.max_heap_mb,
                        budgets.ceilings.max_asset_bytes,
                        &mut findings,
                    ),
                    Err(err) => findings.push(DoctorFinding {
                        severity: Severity::Error,
                        code: "INVALID_WASM_BINARY".to_owned(),
                        message: err.to_string(),
                        file: Some(manifest.entry.clone()),
                    }),
                }
            }
        }

        if let Some(wasm_compute_rel) = manifest
            .integrity
            .as_ref()
            .and_then(|i| i.wasm_compute.as_deref())
        {
            let wasm_path = project_dir.join(wasm_compute_rel);
            if !wasm_path.is_file() {
                findings.push(DoctorFinding {
                    severity: Severity::Error,
                    code: "MISSING_WASM_COMPUTE".to_owned(),
                    message: format!("Declared wasm_compute file not found: {wasm_compute_rel}"),
                    file: Some(wasm_compute_rel.to_owned()),
                });
            } else {
                match fs::read(&wasm_path)
                    .map_err(anyhow::Error::from)
                    .and_then(|b| inspect_wasm_binary(&b))
                {
                    Ok(info) if !info.valid_magic => findings.push(DoctorFinding {
                        severity: Severity::Error,
                        code: "INVALID_WASM_MAGIC".to_owned(),
                        message: format!("Invalid Core Wasm magic bytes in {wasm_compute_rel}"),
                        file: Some(wasm_compute_rel.to_owned()),
                    }),
                    Ok(info) if !info.imports.is_empty() => {
                        let list = info
                            .imports
                            .iter()
                            .map(|i| format!("{}.{}", i.module, i.name))
                            .collect::<Vec<_>>()
                            .join(", ");
                        findings.push(DoctorFinding {
                            severity: Severity::Error,
                            code: "BANNED_COMPUTE_WASM_IMPORT".to_owned(),
                            message: format!(
                                "wasm_compute module must have zero imports (found {list})"
                            ),
                            file: Some(wasm_compute_rel.to_owned()),
                        });
                    }
                    Ok(_) => {}
                    Err(err) => findings.push(DoctorFinding {
                        severity: Severity::Error,
                        code: "INVALID_WASM_COMPUTE".to_owned(),
                        message: err.to_string(),
                        file: Some(wasm_compute_rel.to_owned()),
                    }),
                }
            }
        }

        let mza_rel = format!("dist/{}.mza", manifest.id);
        let mza_path = project_dir.join(&mza_rel);
        if mza_path.is_file() {
            let res = fs::read(&mza_path)
                .map_err(anyhow::Error::from)
                .and_then(|bytes| {
                    let reader = open_mza(
                        &bytes,
                        &OpenMzaOptions {
                            require_developer_sig: false,
                            require_registry_sig: false,
                            ..Default::default()
                        },
                    )?;
                    let mza_budgets = clamp_host_budgets(&reader.manifest);
                    let entry_bytes = reader.read_file(&reader.manifest.entry)?;
                    Ok((reader.manifest, mza_budgets, entry_bytes))
                });
            match res {
                Ok((m, mza_budgets, entry_bytes)) => {
                    if m.ui_mode == UiMode::Retained {
                        inspect_entry_wasm(
                            &entry_bytes,
                            &m.entry,
                            mza_budgets.ceilings.max_heap_mb,
                            mza_budgets.ceilings.max_asset_bytes,
                            &mut findings,
                        );
                    } else if entry_bytes.len() > mza_budgets.ceilings.max_asset_bytes {
                        findings.push(DoctorFinding {
                            severity: Severity::Error,
                            code: "OVERSIZED_BUNDLE".to_owned(),
                            message: format!(
                                "Bundle entry exceeds {} bytes",
                                mza_budgets.ceilings.max_asset_bytes
                            ),
                            file: Some(m.entry),
                        });
                    }
                }
                Err(err) => findings.push(DoctorFinding {
                    severity: Severity::Error,
                    code: "INVALID_MZA_BUNDLE".to_owned(),
                    message: err.to_string(),
                    file: Some(mza_rel),
                }),
            }
        }
    }

    let ok = !findings.iter().any(|f| f.severity == Severity::Error);
    DoctorReport { ok, findings }
}
