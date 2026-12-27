use std::collections::{HashMap, HashSet};
use std::io::Read;
use thiserror::Error;

use crate::crypto::{
    find_revocation_reason, key_id_from_public_hex, sha256_bytes, sign_ed25519, verify_ed25519,
    RevocationEntry,
};
use crate::manifest::{
    canonicalize_bundle_path, clamp_host_budgets, validate_manifest, EffectiveHostBudgets,
    ManifestError, MiniAppManifest,
};

pub const MZA_MAGIC: u32 = 0x3141_5A4D; // "MZA1" LE
pub const MZA_TRAILER_MAGIC: u32 = 0x5341_5A4D; // "MZAS" LE
pub const MZA_FORMAT_VERSION: u16 = 1;
pub const MZA_HEADER_SIZE: usize = 24;
pub const MZA_TRAILER_SIZE: usize = 196;
pub const CODEC_RAW: u8 = 0;
pub const CODEC_ZSTD: u8 = 1;

#[derive(Debug, Error)]
pub enum BundleError {
    #[error("Manifest error: {0}")]
    Manifest(#[from] ManifestError),
    #[error("{0}")]
    Security(String),
}

#[derive(Debug, Clone)]
pub struct BundleInputFile<'a> {
    pub path: &'a str,
    pub data: &'a [u8],
    pub compress: bool,
}

#[derive(Debug, Clone)]
pub struct MzaTocEntry {
    pub path: String,
    pub chunk_offset: usize,
    pub compressed_size: usize,
    pub uncompressed_size: usize,
    pub codec: u8,
    pub sha256: [u8; 32],
}

#[derive(Debug, Default)]
pub struct SignMzaOptions<'a> {
    pub developer_private_hex: Option<&'a str>,
    pub developer_public_hex: Option<&'a str>,
    pub registry_private_hex: Option<&'a str>,
    pub registry_public_hex: Option<&'a str>,
}

#[derive(Default)]
pub struct OpenMzaOptions<'a> {
    pub require_developer_sig: bool,
    pub require_registry_sig: bool,
    pub trusted_developer_keys: Option<&'a HashMap<String, String>>,
    pub trusted_registry_keys: Option<&'a HashMap<String, String>>,
    pub revocations: Option<&'a [RevocationEntry]>,
    pub version_store: Option<&'a mut VersionCodeStore>,
}

#[derive(Default)]
pub struct VersionCodeStore {
    highest: HashMap<String, u64>,
}

impl VersionCodeStore {
    pub fn check_and_record(&mut self, app_id: &str, version_code: u64) -> Result<(), BundleError> {
        if let Some(&prev) = self.highest.get(app_id) {
            if version_code < prev {
                return Err(BundleError::Security(format!(
                    "Anti-downgrade violation for {app_id}: {version_code} < {prev}"
                )));
            }
        }
        self.highest.insert(app_id.to_owned(), version_code);
        Ok(())
    }
}

pub fn pack_mza(
    manifest_in: &MiniAppManifest,
    files: &[BundleInputFile<'_>],
    sign_opts: Option<&SignMzaOptions<'_>>,
) -> Result<Vec<u8>, BundleError> {
    let mut manifest = manifest_in.clone();
    validate_manifest(&mut manifest)?;
    let budgets = clamp_host_budgets(&manifest);

    let mut seen = HashSet::new();
    let mut total_uncompressed = 0usize;
    struct Prepared {
        path: String,
        compressed: Vec<u8>,
        uncompressed_size: usize,
        codec: u8,
        sha256: [u8; 32],
    }
    let mut prepared = Vec::with_capacity(files.len());
    for f in files {
        let p = canonicalize_bundle_path(f.path)?;
        if !seen.insert(p.clone()) {
            return Err(BundleError::Security(format!("Duplicate bundle path {p}")));
        }
        if f.data.len() > budgets.ceilings.max_asset_bytes {
            return Err(BundleError::Security(format!("Asset '{p}' exceeds single-asset limit")));
        }
        total_uncompressed += f.data.len();
        if total_uncompressed > budgets.ceilings.max_bundle_uncompressed_mb * 1024 * 1024 {
            return Err(BundleError::Security("Bundle uncompressed size exceeds tier limit".into()));
        }
        let compressed = if f.compress {
            zstd::bulk::compress(f.data, 3)
                .map_err(|e| BundleError::Security(format!("Zstd compress error: {e}")))?
        } else {
            f.data.to_vec()
        };
        prepared.push(Prepared {
            path: p,
            compressed,
            uncompressed_size: f.data.len(),
            codec: if f.compress { CODEC_ZSTD } else { CODEC_RAW },
            sha256: sha256_bytes(f.data),
        });
    }

    if !seen.contains(&manifest.entry) {
        return Err(BundleError::Security("Manifest entry missing from bundle".into()));
    }

    let manifest_bytes =
        serde_json::to_vec(&manifest).map_err(|e| BundleError::Security(e.to_string()))?;
    let manifest_offset = MZA_HEADER_SIZE as u64;
    let toc_offset = manifest_offset + 4 + manifest_bytes.len() as u64;

    let mut toc_size = 4usize;
    for p in &prepared {
        toc_size += 2 + p.path.len() + 8 + 4 + 4 + 1 + 32;
    }
    let chunks_start = toc_offset as usize + toc_size;
    let mut cur_chunk_off = chunks_start as u64;

    let mut out = Vec::with_capacity(chunks_start + 1024);
    out.extend_from_slice(&MZA_MAGIC.to_le_bytes());
    out.extend_from_slice(&MZA_FORMAT_VERSION.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&manifest_offset.to_le_bytes());
    out.extend_from_slice(&toc_offset.to_le_bytes());

    out.extend_from_slice(&(manifest_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&manifest_bytes);

    out.extend_from_slice(&(prepared.len() as u32).to_le_bytes());
    for p in &prepared {
        let pb = p.path.as_bytes();
        out.extend_from_slice(&(pb.len() as u16).to_le_bytes());
        out.extend_from_slice(pb);
        out.extend_from_slice(&cur_chunk_off.to_le_bytes());
        out.extend_from_slice(&(p.compressed.len() as u32).to_le_bytes());
        out.extend_from_slice(&(p.uncompressed_size as u32).to_le_bytes());
        out.push(p.codec);
        out.extend_from_slice(&p.sha256);
        cur_chunk_off += p.compressed.len() as u64;
    }

    for p in &prepared {
        out.extend_from_slice(&p.compressed);
    }

    let signed_digest = sha256_bytes(&out[..chunks_start]);
    out.extend_from_slice(&MZA_TRAILER_MAGIC.to_le_bytes());

    if let Some(opts) = sign_opts {
        if let (Some(priv_h), Some(pub_h)) = (opts.developer_private_hex, opts.developer_public_hex) {
            out.extend_from_slice(&key_id_from_public_hex(pub_h).map_err(|e| BundleError::Security(e.to_string()))?);
            out.extend_from_slice(&sign_ed25519(&signed_digest, priv_h).map_err(|e| BundleError::Security(e.to_string()))?);
        } else {
            out.extend_from_slice(&[0u8; 80]);
        }
        if let (Some(priv_h), Some(pub_h)) = (opts.registry_private_hex, opts.registry_public_hex) {
            out.extend_from_slice(&key_id_from_public_hex(pub_h).map_err(|e| BundleError::Security(e.to_string()))?);
            out.extend_from_slice(&sign_ed25519(&signed_digest, priv_h).map_err(|e| BundleError::Security(e.to_string()))?);
        } else {
            out.extend_from_slice(&[0u8; 80]);
        }
    } else {
        out.extend_from_slice(&[0u8; 160]);
    }
    out.extend_from_slice(&signed_digest);

    Ok(out)
}

pub struct MzaReader<'a> {
    bytes: &'a [u8],
    pub manifest: MiniAppManifest,
    pub budgets: EffectiveHostBudgets,
    entries: HashMap<String, MzaTocEntry>,
}

impl<'a> MzaReader<'a> {
    pub fn list_paths(&self) -> Vec<String> {
        self.entries.keys().cloned().collect()
    }

    pub fn has_file(&self, path: &str) -> bool {
        canonicalize_bundle_path(path).map_or(false, |p| self.entries.contains_key(&p))
    }

    pub fn read_file(&self, raw_path: &str) -> Result<Vec<u8>, BundleError> {
        let path = canonicalize_bundle_path(raw_path)?;
        let entry = self
            .entries
            .get(&path)
            .ok_or_else(|| BundleError::Security(format!("File not found in bundle: {path}")))?;
        if entry.uncompressed_size > self.budgets.ceilings.max_asset_bytes {
            return Err(BundleError::Security("Asset uncompressed size exceeds cap".into()));
        }
        let slice = &self.bytes[entry.chunk_offset..entry.chunk_offset + entry.compressed_size];
        let out = if entry.codec == CODEC_RAW {
            slice.to_vec()
        } else {
            // Streaming decode bounded to max_asset_bytes + 1 to stop zip bombs cleanly.
            let cap = self.budgets.ceilings.max_asset_bytes;
            let decoder = zstd::stream::Decoder::new(slice)
                .map_err(|e| BundleError::Security(format!("Zstd init failed: {e}")))?;
            let mut limited = decoder.take((cap + 1) as u64);
            let mut buf = Vec::with_capacity(entry.uncompressed_size.min(cap));
            limited
                .read_to_end(&mut buf)
                .map_err(|e| BundleError::Security(format!("Zstd decode failed: {e}")))?;
            if buf.len() > cap {
                return Err(BundleError::Security(format!("Zip-bomb cap exceeded for {path}")));
            }
            buf
        };

        if out.len() != entry.uncompressed_size {
            return Err(BundleError::Security(format!(
                "Zip-bomb / size mismatch for '{path}': declared {}, actual {}",
                entry.uncompressed_size,
                out.len()
            )));
        }
        if sha256_bytes(&out) != entry.sha256 {
            return Err(BundleError::Security(format!("SHA-256 verification failed for '{path}'")));
        }
        Ok(out)
    }

    pub fn read_text(&self, path: &str) -> Result<String, BundleError> {
        let bytes = self.read_file(path)?;
        String::from_utf8(bytes).map_err(|_| BundleError::Security("Invalid UTF-8 file".into()))
    }
}

pub fn open_mza<'a>(bytes: &'a [u8], opts: OpenMzaOptions<'_>) -> Result<MzaReader<'a>, BundleError> {
    if bytes.len() < MZA_HEADER_SIZE + MZA_TRAILER_SIZE {
        return Err(BundleError::Security("MZA archive too short".into()));
    }
    let magic = u32::from_le_bytes(bytes[0..4].try_into().unwrap());
    if magic != MZA_MAGIC {
        return Err(BundleError::Security("Invalid MZA1 magic".into()));
    }
    let version = u16::from_le_bytes(bytes[4..6].try_into().unwrap());
    if version != MZA_FORMAT_VERSION {
        return Err(BundleError::Security(format!("Unsupported MZA version {version}")));
    }
    let manifest_offset = u64::from_le_bytes(bytes[8..16].try_into().unwrap()) as usize;
    let toc_offset = u64::from_le_bytes(bytes[16..24].try_into().unwrap()) as usize;
    let trailer_offset = bytes.len() - MZA_TRAILER_SIZE;

    if manifest_offset != MZA_HEADER_SIZE || toc_offset <= manifest_offset + 4 || toc_offset > trailer_offset {
        return Err(BundleError::Security("Corrupt MZA offsets".into()));
    }
    let manifest_len = u32::from_le_bytes(bytes[manifest_offset..manifest_offset + 4].try_into().unwrap()) as usize;
    if manifest_offset + 4 + manifest_len != toc_offset {
        return Err(BundleError::Security("Manifest length mismatch".into()));
    }

    let trailer_magic = u32::from_le_bytes(bytes[trailer_offset..trailer_offset + 4].try_into().unwrap());
    if trailer_magic != MZA_TRAILER_MAGIC {
        return Err(BundleError::Security("Missing MZAS trailer".into()));
    }
    let dev_key_id = &bytes[trailer_offset + 4..trailer_offset + 20];
    let dev_sig = &bytes[trailer_offset + 20..trailer_offset + 84];
    let reg_key_id = &bytes[trailer_offset + 84..trailer_offset + 100];
    let reg_sig = &bytes[trailer_offset + 100..trailer_offset + 164];
    let signed_digest = &bytes[trailer_offset + 164..trailer_offset + 196];

    // Parse TOC structure to locate exact toc_end_offset before reading chunks.
    let mut pos = toc_offset;
    if pos + 4 > trailer_offset {
        return Err(BundleError::Security("Truncated TOC".into()));
    }
    let entry_count = u32::from_le_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
    pos += 4;
    let mut entries = HashMap::with_capacity(entry_count.min(1024));
    for _ in 0..entry_count {
        if pos + 2 > trailer_offset {
            return Err(BundleError::Security("Truncated TOC entry".into()));
        }
        let plen = u16::from_le_bytes(bytes[pos..pos + 2].try_into().unwrap()) as usize;
        pos += 2;
        if pos + plen + 49 > trailer_offset {
            return Err(BundleError::Security("Truncated TOC payload".into()));
        }
        let raw_path = std::str::from_utf8(&bytes[pos..pos + plen])
            .map_err(|_| BundleError::Security("Invalid UTF-8 path in TOC".into()))?;
        let path = canonicalize_bundle_path(raw_path)?;
        if entries.contains_key(&path) {
            return Err(BundleError::Security(format!("Duplicate TOC path: {path}")));
        }
        pos += plen;

        let chunk_offset = u64::from_le_bytes(bytes[pos..pos + 8].try_into().unwrap()) as usize;
        pos += 8;
        let compressed_size = u32::from_le_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
        pos += 4;
        let uncompressed_size = u32::from_le_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
        pos += 4;
        let codec = bytes[pos];
        pos += 1;
        let mut sha = [0u8; 32];
        sha.copy_from_slice(&bytes[pos..pos + 32]);
        pos += 32;

        if codec != CODEC_RAW && codec != CODEC_ZSTD {
            return Err(BundleError::Security(format!("Unknown codec {codec}")));
        }
        entries.insert(
            path.clone(),
            MzaTocEntry {
                path,
                chunk_offset,
                compressed_size,
                uncompressed_size,
                codec,
                sha256: sha,
            },
        );
    }
    let toc_end_offset = pos;

    // Verify digest & Ed25519 signatures BEFORE reading/decompressing any chunks.
    let actual_digest = sha256_bytes(&bytes[..toc_end_offset]);
    if actual_digest.as_slice() != signed_digest {
        return Err(BundleError::Security("Bundle signed_digest mismatch".into()));
    }

    if opts.require_developer_sig {
        let key_hex = hex::encode(dev_key_id);
        let pub_hex = opts
            .trusted_developer_keys
            .and_then(|m| m.get(&key_hex))
            .ok_or_else(|| BundleError::Security(format!("Untrusted developer keyId {key_hex}")))?;
        if !verify_ed25519(&actual_digest, dev_sig, pub_hex) {
            return Err(BundleError::Security("Developer signature invalid".into()));
        }
    }
    if opts.require_registry_sig {
        let key_hex = hex::encode(reg_key_id);
        let pub_hex = opts
            .trusted_registry_keys
            .and_then(|m| m.get(&key_hex))
            .ok_or_else(|| BundleError::Security(format!("Untrusted registry keyId {key_hex}")))?;
        if !verify_ed25519(&actual_digest, reg_sig, pub_hex) {
            return Err(BundleError::Security("Registry countersignature invalid".into()));
        }
    }

    let mut manifest: MiniAppManifest = serde_json::from_slice(&bytes[manifest_offset + 4..toc_offset])
        .map_err(|e| BundleError::Security(format!("Invalid manifest JSON: {e}")))?;
    validate_manifest(&mut manifest)?;
    let budgets = clamp_host_budgets(&manifest);

    if let Some(revs) = opts.revocations {
        if let Some(reason) = find_revocation_reason(revs, &manifest.id, manifest.version_code) {
            return Err(BundleError::Security(format!("App quarantined: {reason}")));
        }
    }
    if let Some(store) = opts.version_store {
        store.check_and_record(&manifest.id, manifest.version_code)?;
    }

    let mut total_uncompressed = 0usize;
    for e in entries.values() {
        let end = e
            .chunk_offset
            .checked_add(e.compressed_size)
            .ok_or_else(|| BundleError::Security("Chunk offset overflow".into()))?;
        if e.chunk_offset < toc_end_offset || end > trailer_offset {
            return Err(BundleError::Security(format!("Chunk out of bounds for {}", e.path)));
        }
        if e.uncompressed_size > budgets.ceilings.max_asset_bytes {
            return Err(BundleError::Security("Asset uncompressed cap exceeded".into()));
        }
        total_uncompressed = total_uncompressed.saturating_add(e.uncompressed_size);
    }
    if total_uncompressed > budgets.ceilings.max_bundle_uncompressed_mb * 1024 * 1024 {
        return Err(BundleError::Security("Total uncompressed size exceeds tier cap".into()));
    }

    Ok(MzaReader {
        bytes,
        manifest,
        budgets,
        entries,
    })
}
