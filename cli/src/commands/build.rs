use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{bail, Context, Result};
use serde_json::Value;

use crate::commands::init::{find_monorepo_root, strip_windows_verbatim_prefix};
use crate::manifest::{validate_manifest, CappManifest, UiMode};
use crate::mza::{pack_mza, BundleInputFile};
use crate::wasm_inspect::has_wasm_magic;

const EMBEDDED_MEZON_CAPP_H: &str = include_str!("../../../sdks/c/mezon_capp.h");
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone)]
pub struct BuildResult {
    pub manifest: CappManifest,
    pub entry_path: PathBuf,
    pub mza_path: PathBuf,
    pub mza_bytes: Vec<u8>,
}

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Result<Self> {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "{prefix}-{}-{nanos}-{seq}",
            std::process::id()
        ));
        fs::create_dir_all(&path)
            .with_context(|| format!("Failed to create temp dir {}", path.display()))?;
        Ok(Self(path))
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn find_command(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let exe = dir.join(format!("{name}.exe"));
            if exe.is_file() {
                return Some(exe);
            }
        }
    }
    None
}

fn find_wasm_linker() -> Result<(PathBuf, Vec<String>)> {
    if let Some(wasm_ld) = find_command("wasm-ld") {
        return Ok((wasm_ld, Vec::new()));
    }
    if let Ok(output) = Command::new("rustc").args(["--print", "sysroot"]).output() {
        if output.status.success() {
            let sysroot = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if !sysroot.is_empty() {
                let mut stack = vec![PathBuf::from(sysroot)];
                while let Some(cur) = stack.pop() {
                    let Ok(entries) = fs::read_dir(&cur) else {
                        continue;
                    };
                    for ent in entries.flatten() {
                        let full = ent.path();
                        let Ok(ft) = ent.file_type() else {
                            continue;
                        };
                        if ft.is_dir() {
                            stack.push(full);
                        } else if ft.is_file()
                            && matches!(
                                full.file_name().and_then(|s| s.to_str()),
                                Some("rust-lld") | Some("rust-lld.exe")
                            )
                        {
                            return Ok((full, vec!["-flavor".to_owned(), "wasm".to_owned()]));
                        }
                    }
                }
            }
        }
    }
    bail!("No Wasm linker found: install lld (wasm-ld) or Rust toolchain (rust-lld)");
}

fn parse_cargo_crate_name(cargo_toml_path: &Path) -> Result<String> {
    let text = fs::read_to_string(cargo_toml_path)
        .with_context(|| format!("Failed to read {}", cargo_toml_path.display()))?;
    let mut in_package = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            in_package = trimmed == "[package]";
            continue;
        }
        if in_package {
            if let Some(rest) = trimmed.strip_prefix("name") {
                let rest = rest.trim_start();
                if let Some(val) = rest.strip_prefix('=') {
                    let val = val.trim();
                    if let Some(inner) = val.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
                        return Ok(inner.replace('-', "_"));
                    }
                }
            }
        }
    }
    bail!(
        "Could not determine [package] name in {}",
        cargo_toml_path.display()
    );
}

fn atomic_copy_file(src: &Path, dst: &Path) -> Result<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(
        "{}.{}.{seq}.tmp",
        dst.file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("artifact"),
        std::process::id()
    );
    let tmp_out = dst.with_file_name(tmp_name);
    if let Err(err) = fs::copy(src, &tmp_out).and_then(|_| match fs::rename(&tmp_out, dst) {
        Ok(()) => Ok(()),
        Err(rename_err) => {
            #[cfg(windows)]
            {
                if dst.exists() {
                    let _ = fs::remove_file(dst);
                    return fs::rename(&tmp_out, dst);
                }
            }
            Err(rename_err)
        }
    }) {
        let _ = fs::remove_file(&tmp_out);
        return Err(err.into());
    }
    Ok(())
}

fn collect_files_recursive(
    root_dir: &Path,
    dir_path: &Path,
    out: &mut Vec<BundleInputFile>,
) -> Result<()> {
    if !dir_path.is_dir() {
        return Ok(());
    }
    for entry in fs::read_dir(dir_path)? {
        let entry = entry?;
        let full = entry.path();
        let ft = entry.file_type()?;
        if ft.is_dir() {
            collect_files_recursive(root_dir, &full, out)?;
        } else if ft.is_file() {
            let rel = full
                .strip_prefix(root_dir)
                .with_context(|| format!("Failed to relativize {}", full.display()))?;
            let rel_str = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/");
            out.push(BundleInputFile {
                path: rel_str,
                data: fs::read(&full)?,
                compress: None,
            });
        }
    }
    Ok(())
}

fn build_rust_wasm(
    project_dir: &Path,
    out_entry_path: &Path,
    repo_root: Option<&Path>,
) -> Result<()> {
    let abs_project = strip_windows_verbatim_prefix(
        fs::canonicalize(project_dir)
            .with_context(|| format!("Failed to canonicalize {}", project_dir.display()))?,
    );
    let cargo_toml_path = abs_project.join("Cargo.toml");
    let crate_name = parse_cargo_crate_name(&cargo_toml_path)?;

    let target_dir = if let Some(env_target) = std::env::var_os("CARGO_TARGET_DIR") {
        let p = PathBuf::from(env_target);
        if p.is_absolute() {
            p
        } else {
            abs_project.join(p)
        }
    } else if let Some(root) = repo_root {
        let abs_root = fs::canonicalize(root)
            .map(strip_windows_verbatim_prefix)
            .unwrap_or_else(|_| root.to_path_buf());
        if abs_project.starts_with(&abs_root) {
            abs_root.join("target")
        } else {
            abs_project.join("target")
        }
    } else {
        abs_project.join("target")
    };

    let output = Command::new("cargo")
        .args([
            "build",
            "--target",
            "wasm32-unknown-unknown",
            "--release",
            "--manifest-path",
        ])
        .arg(&cargo_toml_path)
        .current_dir(&abs_project)
        .env("CARGO_TARGET_DIR", &target_dir)
        .output()
        .context("Failed to execute cargo")?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        bail!("cargo build failed:\n{stderr}");
    }

    let built_wasm = target_dir
        .join("wasm32-unknown-unknown")
        .join("release")
        .join(format!("{crate_name}.wasm"));
    if !built_wasm.is_file() {
        bail!(
            "Expected Rust Wasm output not found: {}",
            built_wasm.display()
        );
    }
    atomic_copy_file(&built_wasm, out_entry_path)
}

fn build_c_wasm(
    project_dir: &Path,
    src_path: &Path,
    out_entry_path: &Path,
    repo_root: Option<&Path>,
) -> Result<()> {
    let ext = src_path.extension().and_then(|s| s.to_str()).unwrap_or("");
    let is_cpp = matches!(ext, "cpp" | "cc" | "cxx");
    let compiler_name = if is_cpp { "clang++" } else { "clang" };
    let compiler = find_command(compiler_name).with_context(|| {
        format!(
            "Missing {compiler_name} compiler required to build {}",
            src_path.display()
        )
    })?;
    let (linker_bin, linker_extra) = find_wasm_linker()?;
    let tmp = TempDirGuard::new("mezon-c-wasm")?;

    let mut include_dirs = Vec::new();
    let mut found_sdk_header = false;
    if let Some(root) = repo_root {
        let sdk_c = root.join("sdks/c");
        if sdk_c.join("mezon_capp.h").is_file() {
            include_dirs.push(sdk_c);
            found_sdk_header = true;
        }
    }
    let local_include = project_dir.join("include");
    if local_include.is_dir() {
        if local_include.join("mezon_capp.h").is_file() {
            found_sdk_header = true;
        }
        include_dirs.push(local_include);
    }
    if let Some(env_inc) = std::env::var_os("MEZON_CAPP_INCLUDE_DIR") {
        let p = PathBuf::from(env_inc);
        if p.join("mezon_capp.h").is_file() {
            found_sdk_header = true;
        }
        include_dirs.push(p);
    }
    if !found_sdk_header {
        let inc_dir = tmp.path().join("include");
        fs::create_dir_all(&inc_dir)?;
        fs::write(inc_dir.join("mezon_capp.h"), EMBEDDED_MEZON_CAPP_H)?;
        include_dirs.push(inc_dir);
    }

    let obj_path = tmp.path().join("app.o");
    let mut cc = Command::new(&compiler);
    cc.args(["--target=wasm32", "-nostdlib", "-O2", "-mbulk-memory"]);
    if is_cpp {
        cc.args(["-std=c++17", "-fno-exceptions", "-fno-rtti"]);
    } else {
        cc.arg("-std=c11");
    }
    for dir in &include_dirs {
        cc.arg("-I").arg(dir);
    }
    cc.arg("-c").arg(src_path).arg("-o").arg(&obj_path);

    let cc_out = cc
        .current_dir(project_dir)
        .output()
        .with_context(|| format!("Failed to execute {compiler_name}"))?;
    if !cc_out.status.success() {
        let stderr = String::from_utf8_lossy(&cc_out.stderr);
        bail!("{compiler_name} compilation failed:\n{stderr}");
    }

    let tmp_wasm = tmp.path().join("app.wasm");
    let mut ld = Command::new(&linker_bin);
    for arg in &linker_extra {
        ld.arg(arg);
    }
    ld.args([
        "--no-entry",
        "--export-dynamic",
        "--export-memory",
        "--strip-debug",
        "-z",
        "stack-size=262144",
    ])
    .arg(&obj_path)
    .arg("-o")
    .arg(&tmp_wasm);

    let ld_out = ld
        .current_dir(project_dir)
        .output()
        .with_context(|| format!("Failed to execute linker {}", linker_bin.display()))?;
    if !ld_out.status.success() {
        let stderr = String::from_utf8_lossy(&ld_out.stderr);
        bail!("Wasm linking failed:\n{stderr}");
    }

    atomic_copy_file(&tmp_wasm, out_entry_path)
}

fn assert_wasm_magic(bytes: &[u8], label: &str) -> Result<()> {
    if !has_wasm_magic(bytes) {
        bail!("Invalid Core Wasm magic bytes in {label}");
    }
    Ok(())
}

pub fn build_project(project_dir: &Path, out_file: Option<&Path>) -> Result<BuildResult> {
    let abs_project_dir = strip_windows_verbatim_prefix(
        fs::canonicalize(project_dir)
            .with_context(|| format!("Missing project directory: {}", project_dir.display()))?,
    );
    let manifest_path = abs_project_dir.join("mezon.app.json");
    if !manifest_path.is_file() {
        bail!("Missing mezon.app.json in {}", abs_project_dir.display());
    }
    let manifest_raw: Value = serde_json::from_str(&fs::read_to_string(&manifest_path)?)
        .with_context(|| format!("Invalid JSON in {}", manifest_path.display()))?;
    let manifest = validate_manifest(&manifest_raw)?;
    let repo_root = find_monorepo_root(Some(&abs_project_dir));

    let out_entry_path = abs_project_dir.join(&manifest.entry);
    if let Some(parent) = out_entry_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let is_html_webview = manifest.ui_mode == UiMode::Webview && manifest.entry.ends_with(".html");
    let mut files = Vec::new();

    if is_html_webview {
        if !out_entry_path.is_file() {
            bail!("Missing webview entry HTML file: {}", manifest.entry);
        }
        files.push(BundleInputFile {
            path: manifest.entry.clone(),
            data: fs::read(&out_entry_path)?,
            compress: Some(true),
        });
    } else {
        let cargo_toml_path = abs_project_dir.join("Cargo.toml");
        let c_candidates = [
            abs_project_dir.join("src/app.c"),
            abs_project_dir.join("src/app.cpp"),
            abs_project_dir.join("src/app.cc"),
        ];
        let c_src = c_candidates.iter().find(|p| p.is_file());

        if cargo_toml_path.is_file() {
            build_rust_wasm(&abs_project_dir, &out_entry_path, repo_root.as_deref())?;
        } else if let Some(src_path) = c_src {
            build_c_wasm(
                &abs_project_dir,
                src_path,
                &out_entry_path,
                repo_root.as_deref(),
            )?;
        } else if !out_entry_path.is_file() {
            bail!(
                "No Cargo.toml, src/app.{{c,cpp}}, or prebuilt {} found in {}",
                manifest.entry,
                abs_project_dir.display()
            );
        }

        let wasm_bytes = fs::read(&out_entry_path)?;
        assert_wasm_magic(&wasm_bytes, &manifest.entry)?;
        files.push(BundleInputFile {
            path: manifest.entry.clone(),
            data: wasm_bytes,
            compress: Some(true),
        });
    }

    if let Some(wasm_compute_rel) = manifest
        .integrity
        .as_ref()
        .and_then(|i| i.wasm_compute.as_deref())
    {
        let wasm_path = abs_project_dir.join(wasm_compute_rel);
        if !wasm_path.is_file() {
            bail!("Missing declared wasm_compute module: {wasm_compute_rel}");
        }
        let wasm_bytes = fs::read(&wasm_path)?;
        assert_wasm_magic(&wasm_bytes, wasm_compute_rel)?;
        files.push(BundleInputFile {
            path: wasm_compute_rel.to_owned(),
            data: wasm_bytes,
            compress: Some(true),
        });
    }

    let mut asset_files = Vec::new();
    collect_files_recursive(&abs_project_dir, &abs_project_dir.join("assets"), &mut asset_files)?;
    asset_files.sort_by(|a, b| a.path.cmp(&b.path));
    files.extend(asset_files);

    let mza_bytes = pack_mza(&manifest, &files, None)?;
    let mza_path = match out_file {
        Some(p) if p.is_absolute() => p.to_path_buf(),
        Some(p) => abs_project_dir.join(p),
        None => abs_project_dir
            .join("dist")
            .join(format!("{}.mza", manifest.id)),
    };
    if let Some(parent) = mza_path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&mza_path, &mza_bytes)?;

    Ok(BuildResult {
        manifest,
        entry_path: out_entry_path,
        mza_path,
        mza_bytes,
    })
}
