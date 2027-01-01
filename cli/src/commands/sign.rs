use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::Serialize;

use crate::crypto::{generate_ed25519_keypair, key_id_from_public_key_hex, Ed25519KeyPairHex};
use crate::mza::{open_mza, sign_mza, OpenMzaOptions, SignMzaOptions};

#[derive(Debug, Clone, Serialize)]
pub struct VerifyReport {
    pub app_id: String,
    pub version: String,
    pub version_code: u64,
    pub entry: String,
    pub file_count: usize,
    pub developer_verified: bool,
    pub registry_verified: bool,
    pub developer_key_id_hex: String,
    pub registry_key_id_hex: String,
}

pub fn keygen_command(out_path: Option<&Path>) -> Result<Ed25519KeyPairHex> {
    let kp = generate_ed25519_keypair()?;
    if let Some(out) = out_path {
        if let Some(parent) = out.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        let mut text = serde_json::to_string_pretty(&kp)?;
        text.push('\n');

        let mut opts = OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts
            .open(out)
            .with_context(|| format!("Failed to write key file {}", out.display()))?;
        file.write_all(text.as_bytes())?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(out, fs::Permissions::from_mode(0o600))?;
        }
    }
    Ok(kp)
}

fn read_keypair(path: &Path) -> Result<Ed25519KeyPairHex> {
    let text = fs::read_to_string(path)
        .with_context(|| format!("Failed to read key file {}", path.display()))?;
    let kp: Ed25519KeyPairHex = serde_json::from_str(&text)
        .with_context(|| format!("Invalid key JSON in {}", path.display()))?;
    Ok(kp)
}

fn load_public_key_entry(spec: &str) -> Result<(String, String)> {
    let path = Path::new(spec);
    if path.is_file() {
        let kp = read_keypair(path)?;
        let expected_id = hex::encode(key_id_from_public_key_hex(&kp.public_key_hex)?);
        if expected_id != kp.key_id_hex.to_ascii_lowercase() {
            bail!(
                "keyIdHex mismatch in {} (expected {expected_id}, found {})",
                path.display(),
                kp.key_id_hex
            );
        }
        return Ok((expected_id, kp.public_key_hex));
    }

    let trimmed = spec.trim();
    if trimmed.len() == 64 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        let id = hex::encode(key_id_from_public_key_hex(trimmed)?);
        return Ok((id, trimmed.to_ascii_lowercase()));
    }

    bail!("Invalid key spec '{spec}': expected a key JSON file path or 64-char hex Ed25519 public key");
}

pub fn sign_command(
    input_path: &Path,
    out_path: Option<&Path>,
    dev_key_path: Option<&Path>,
    registry_key_path: Option<&Path>,
) -> Result<PathBuf> {
    let raw = fs::read(input_path)
        .with_context(|| format!("Failed to read bundle {}", input_path.display()))?;
    let dev_kp = dev_key_path.map(read_keypair).transpose()?;
    let reg_kp = registry_key_path.map(read_keypair).transpose()?;

    let signed = sign_mza(
        &raw,
        &SignMzaOptions {
            developer_private_key_hex: dev_kp.as_ref().map(|k| k.private_key_hex.clone()),
            developer_public_key_hex: dev_kp.as_ref().map(|k| k.public_key_hex.clone()),
            registry_private_key_hex: reg_kp.as_ref().map(|k| k.private_key_hex.clone()),
            registry_public_key_hex: reg_kp.as_ref().map(|k| k.public_key_hex.clone()),
        },
    )?;

    let dest = out_path.unwrap_or(input_path).to_path_buf();
    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    fs::write(&dest, signed)
        .with_context(|| format!("Failed to write signed bundle {}", dest.display()))?;
    Ok(dest)
}

pub fn verify_command(
    input_path: &Path,
    dev_key: Option<&str>,
    registry_key: Option<&str>,
    allow_unsigned: bool,
) -> Result<VerifyReport> {
    let raw = fs::read(input_path)
        .with_context(|| format!("Failed to read bundle {}", input_path.display()))?;

    let mut trusted_developer_keys = HashMap::new();
    let mut trusted_registry_keys = HashMap::new();

    if let Some(spec) = dev_key {
        let (id, pub_hex) = load_public_key_entry(spec)?;
        trusted_developer_keys.insert(id, pub_hex);
    }
    if let Some(spec) = registry_key {
        let (id, pub_hex) = load_public_key_entry(spec)?;
        trusted_registry_keys.insert(id, pub_hex);
    }

    let both_omitted = dev_key.is_none() && registry_key.is_none();
    let require_developer_sig = dev_key.is_some() || (both_omitted && !allow_unsigned);
    let require_registry_sig = registry_key.is_some() || (both_omitted && !allow_unsigned);

    let reader = open_mza(
        &raw,
        &OpenMzaOptions {
            require_developer_sig,
            require_registry_sig,
            trusted_developer_keys,
            trusted_registry_keys,
        },
    )?;

    let paths = reader.list_paths();
    for path in &paths {
        let _ = reader.read_file(path)?;
    }

    Ok(VerifyReport {
        app_id: reader.manifest.id,
        version: reader.manifest.version,
        version_code: reader.manifest.version_code,
        entry: reader.manifest.entry,
        file_count: paths.len(),
        developer_verified: require_developer_sig,
        registry_verified: require_registry_sig,
        developer_key_id_hex: reader.dev_key_id_hex,
        registry_key_id_hex: reader.reg_key_id_hex,
    })
}
