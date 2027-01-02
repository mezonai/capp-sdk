use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Read;

use anyhow::{bail, Context, Result};
use serde_json::Value;

use crate::crypto::{
    constant_time_eq, key_id_from_public_key_hex, sha256_bytes, sign_ed25519, verify_ed25519,
};
use crate::manifest::{
    canonicalize_bundle_path, clamp_host_budgets, validate_manifest, CappManifest,
    EffectiveHostBudgets,
};

pub const MZA_MAGIC: u32 = 0x3141_5a4d; // "MZA1" LE
pub const MZA_TRAILER_MAGIC: u32 = 0x5341_5a4d; // "MZAS" LE
pub const MZA_FORMAT_VERSION: u16 = 1;
pub const MZA_HEADER_SIZE: usize = 24;
pub const MZA_TRAILER_SIZE: usize = 196;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum CompressionCodec {
    Raw = 0,
    Zstd = 1,
}

#[derive(Debug, Clone)]
pub struct BundleInputFile {
    pub path: String,
    pub data: Vec<u8>,
    pub compress: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct MzaTocEntry {
    pub path: String,
    pub chunk_offset: usize,
    pub compressed_size: usize,
    pub uncompressed_size: usize,
    pub codec: CompressionCodec,
    pub sha256: [u8; 32],
}

#[derive(Debug, Clone, Default)]
pub struct SignMzaOptions {
    pub developer_private_key_hex: Option<String>,
    pub developer_public_key_hex: Option<String>,
    pub registry_private_key_hex: Option<String>,
    pub registry_public_key_hex: Option<String>,
}

#[derive(Debug, Clone)]
pub struct OpenMzaOptions {
    pub require_developer_sig: bool,
    pub require_registry_sig: bool,
    pub trusted_developer_keys: HashMap<String, String>,
    pub trusted_registry_keys: HashMap<String, String>,
}

impl Default for OpenMzaOptions {
    fn default() -> Self {
        Self {
            require_developer_sig: true,
            require_registry_sig: true,
            trusted_developer_keys: HashMap::new(),
            trusted_registry_keys: HashMap::new(),
        }
    }
}

struct PreparedEntry {
    path_bytes: Vec<u8>,
    raw_len: usize,
    compressed: Vec<u8>,
    codec: CompressionCodec,
    sha256: [u8; 32],
}

pub fn pack_mza(
    manifest_input: &CappManifest,
    files: &[BundleInputFile],
    sign_opts: Option<&SignMzaOptions>,
) -> Result<Vec<u8>> {
    let manifest_val = serde_json::to_value(manifest_input)?;
    let manifest = validate_manifest(&manifest_val)?;
    let budgets = clamp_host_budgets(&manifest);

    let mut seen_paths = HashSet::new();
    let mut total_uncompressed = 0usize;
    let mut prepared = Vec::with_capacity(files.len());

    for f in files {
        let path = canonicalize_bundle_path(&f.path)?;
        if !seen_paths.insert(path.clone()) {
            bail!("Duplicate bundle path: {path}");
        }
        if f.data.len() > budgets.ceilings.max_asset_bytes {
            bail!(
                "Asset '{path}' ({}B) exceeds single-asset limit ({}B)",
                f.data.len(),
                budgets.ceilings.max_asset_bytes
            );
        }
        total_uncompressed = total_uncompressed
            .checked_add(f.data.len())
            .context("Total uncompressed bundle size overflow")?;
        if total_uncompressed > budgets.ceilings.max_bundle_uncompressed_mb * 1024 * 1024 {
            bail!("Total uncompressed bundle size exceeds tier limit");
        }

        let use_zstd = f.compress.unwrap_or_else(|| {
            !path.ends_with(".png") && !path.ends_with(".jpg") && !path.ends_with(".webp")
        });
        let (compressed, codec) = if use_zstd {
            (
                zstd::bulk::compress(&f.data, 3)
                    .with_context(|| format!("Zstd compression failed for '{path}'"))?,
                CompressionCodec::Zstd,
            )
        } else {
            (f.data.clone(), CompressionCodec::Raw)
        };

        prepared.push(PreparedEntry {
            path_bytes: path.into_bytes(),
            raw_len: f.data.len(),
            compressed,
            codec,
            sha256: sha256_bytes(&f.data),
        });
    }

    if !seen_paths.contains(&manifest.entry) {
        bail!(
            "Manifest entry '{}' missing from bundle files",
            manifest.entry
        );
    }

    let manifest_bytes = serde_json::to_vec(&manifest)?;
    let manifest_offset = MZA_HEADER_SIZE;
    let toc_offset = manifest_offset + 4 + manifest_bytes.len();

    let mut toc_size = 4usize;
    for p in &prepared {
        toc_size += 2 + p.path_bytes.len() + 8 + 4 + 4 + 1 + 32;
    }
    let chunks_start = toc_offset + toc_size;
    let total_compressed: usize = prepared.iter().map(|p| p.compressed.len()).sum();

    let mut out = Vec::with_capacity(chunks_start + total_compressed + MZA_TRAILER_SIZE);

    // 1. Header (24 bytes)
    out.extend_from_slice(&MZA_MAGIC.to_le_bytes());
    out.extend_from_slice(&MZA_FORMAT_VERSION.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(manifest_offset as u64).to_le_bytes());
    out.extend_from_slice(&(toc_offset as u64).to_le_bytes());

    // 2. Manifest Block
    let manifest_len_u32: u32 = manifest_bytes
        .len()
        .try_into()
        .context("Manifest JSON exceeds u32 length")?;
    out.extend_from_slice(&manifest_len_u32.to_le_bytes());
    out.extend_from_slice(&manifest_bytes);

    // 3. File TOC
    let count_u32: u32 = prepared
        .len()
        .try_into()
        .context("Bundle entry count exceeds u32")?;
    out.extend_from_slice(&count_u32.to_le_bytes());
    let mut cur_chunk_offset = chunks_start;
    for p in &prepared {
        let path_len_u16: u16 = p
            .path_bytes
            .len()
            .try_into()
            .context("Bundle path length exceeds u16")?;
        let comp_len_u32: u32 = p
            .compressed
            .len()
            .try_into()
            .context("Compressed chunk exceeds u32")?;
        let raw_len_u32: u32 = p.raw_len.try_into().context("Asset exceeds u32")?;

        out.extend_from_slice(&path_len_u16.to_le_bytes());
        out.extend_from_slice(&p.path_bytes);
        out.extend_from_slice(&(cur_chunk_offset as u64).to_le_bytes());
        out.extend_from_slice(&comp_len_u32.to_le_bytes());
        out.extend_from_slice(&raw_len_u32.to_le_bytes());
        out.push(p.codec as u8);
        out.extend_from_slice(&p.sha256);
        cur_chunk_offset += p.compressed.len();
    }

    if out.len() != chunks_start {
        bail!("Internal TOC offset mismatch");
    }

    // 4. Data Chunks
    for p in &prepared {
        out.extend_from_slice(&p.compressed);
    }

    // 5. Signature Trailer (196 bytes)
    let signed_digest = sha256_bytes(&out[..chunks_start]);
    out.extend_from_slice(&MZA_TRAILER_MAGIC.to_le_bytes());

    if let (Some(priv_hex), Some(pub_hex)) = (
        sign_opts.and_then(|s| s.developer_private_key_hex.as_deref()),
        sign_opts.and_then(|s| s.developer_public_key_hex.as_deref()),
    ) {
        out.extend_from_slice(&key_id_from_public_key_hex(pub_hex)?);
        out.extend_from_slice(&sign_ed25519(&signed_digest, priv_hex)?);
    } else {
        out.extend_from_slice(&[0u8; 16]);
        out.extend_from_slice(&[0u8; 64]);
    }

    if let (Some(priv_hex), Some(pub_hex)) = (
        sign_opts.and_then(|s| s.registry_private_key_hex.as_deref()),
        sign_opts.and_then(|s| s.registry_public_key_hex.as_deref()),
    ) {
        out.extend_from_slice(&key_id_from_public_key_hex(pub_hex)?);
        out.extend_from_slice(&sign_ed25519(&signed_digest, priv_hex)?);
    } else {
        out.extend_from_slice(&[0u8; 16]);
        out.extend_from_slice(&[0u8; 64]);
    }

    out.extend_from_slice(&signed_digest);
    Ok(out)
}

struct ParsedArchive<'a> {
    manifest_bytes: &'a [u8],
    toc_end_offset: usize,
    trailer_offset: usize,
    entries: Vec<MzaTocEntry>,
    dev_key_id: &'a [u8],
    dev_sig: &'a [u8],
    reg_key_id: &'a [u8],
    reg_sig: &'a [u8],
    signed_digest: &'a [u8],
}

fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

fn read_u64_le(bytes: &[u8], off: usize) -> u64 {
    u64::from_le_bytes([
        bytes[off],
        bytes[off + 1],
        bytes[off + 2],
        bytes[off + 3],
        bytes[off + 4],
        bytes[off + 5],
        bytes[off + 6],
        bytes[off + 7],
    ])
}

fn parse_archive_structure(bytes: &[u8]) -> Result<ParsedArchive<'_>> {
    if bytes.len() < MZA_HEADER_SIZE + MZA_TRAILER_SIZE {
        bail!("MZA bundle too short");
    }
    let magic = read_u32_le(bytes, 0);
    if magic != MZA_MAGIC {
        bail!("Invalid MZA magic: 0x{magic:x}");
    }
    let format_version = read_u16_le(bytes, 4);
    if format_version != MZA_FORMAT_VERSION {
        bail!("Unsupported MZA version: {format_version}");
    }
    let manifest_offset = usize::try_from(read_u64_le(bytes, 8))
        .context("MZA manifest offset overflows usize")?;
    let toc_offset =
        usize::try_from(read_u64_le(bytes, 16)).context("MZA TOC offset overflows usize")?;
    let trailer_offset = bytes.len() - MZA_TRAILER_SIZE;

    if manifest_offset != MZA_HEADER_SIZE
        || toc_offset <= manifest_offset + 4
        || toc_offset > trailer_offset
    {
        bail!("Corrupt MZA header offsets");
    }
    let manifest_len = read_u32_le(bytes, manifest_offset) as usize;
    let computed_toc_offset = manifest_offset
        .checked_add(4)
        .and_then(|v| v.checked_add(manifest_len))
        .context("Manifest length overflow")?;
    if computed_toc_offset != toc_offset {
        bail!("Manifest length does not align with TOC offset");
    }

    let trailer_magic = read_u32_le(bytes, trailer_offset);
    if trailer_magic != MZA_TRAILER_MAGIC {
        bail!("Missing MZAS signature trailer");
    }

    let dev_key_id = &bytes[trailer_offset + 4..trailer_offset + 20];
    let dev_sig = &bytes[trailer_offset + 20..trailer_offset + 84];
    let reg_key_id = &bytes[trailer_offset + 84..trailer_offset + 100];
    let reg_sig = &bytes[trailer_offset + 100..trailer_offset + 164];
    let signed_digest = &bytes[trailer_offset + 164..trailer_offset + 196];

    let mut pos = toc_offset;
    if pos + 4 > trailer_offset {
        bail!("Truncated TOC");
    }
    let entry_count = read_u32_le(bytes, pos) as usize;
    pos += 4;

    let mut entries = Vec::with_capacity(entry_count.min(1024));
    let mut seen = HashSet::new();
    for _ in 0..entry_count {
        if pos + 2 > trailer_offset {
            bail!("Truncated TOC entry");
        }
        let path_len = read_u16_le(bytes, pos) as usize;
        pos += 2;
        if path_len + 49 > trailer_offset - pos {
            bail!("Truncated TOC entry payload");
        }
        let raw_path =
            std::str::from_utf8(&bytes[pos..pos + path_len]).context("Invalid UTF-8 TOC path")?;
        pos += path_len;
        let path = canonicalize_bundle_path(raw_path)?;
        if !seen.insert(path.clone()) {
            bail!("Duplicate TOC path: {path}");
        }

        let chunk_offset = usize::try_from(read_u64_le(bytes, pos))
            .context("TOC chunk offset overflows usize")?;
        pos += 8;
        let compressed_size = read_u32_le(bytes, pos) as usize;
        pos += 4;
        let uncompressed_size = read_u32_le(bytes, pos) as usize;
        pos += 4;
        let codec = match bytes[pos] {
            0 => CompressionCodec::Raw,
            1 => CompressionCodec::Zstd,
            other => bail!("Unknown compression codec {other} for {path}"),
        };
        pos += 1;
        let mut sha256 = [0u8; 32];
        sha256.copy_from_slice(&bytes[pos..pos + 32]);
        pos += 32;

        entries.push(MzaTocEntry {
            path,
            chunk_offset,
            compressed_size,
            uncompressed_size,
            codec,
            sha256,
        });
    }

    Ok(ParsedArchive {
        manifest_bytes: &bytes[manifest_offset + 4..toc_offset],
        toc_end_offset: pos,
        trailer_offset,
        entries,
        dev_key_id,
        dev_sig,
        reg_key_id,
        reg_sig,
        signed_digest,
    })
}

pub fn sign_mza(mza_bytes: &[u8], sign_opts: &SignMzaOptions) -> Result<Vec<u8>> {
    let parsed = parse_archive_structure(mza_bytes)?;
    let computed_digest = sha256_bytes(&mza_bytes[..parsed.toc_end_offset]);
    let trailer_offset = parsed.trailer_offset;
    let mut out = mza_bytes.to_vec();

    if let (Some(priv_hex), Some(pub_hex)) = (
        sign_opts.developer_private_key_hex.as_deref(),
        sign_opts.developer_public_key_hex.as_deref(),
    ) {
        let key_id = key_id_from_public_key_hex(pub_hex)?;
        let sig = sign_ed25519(&computed_digest, priv_hex)?;
        out[trailer_offset + 4..trailer_offset + 20].copy_from_slice(&key_id);
        out[trailer_offset + 20..trailer_offset + 84].copy_from_slice(&sig);
    }
    if let (Some(priv_hex), Some(pub_hex)) = (
        sign_opts.registry_private_key_hex.as_deref(),
        sign_opts.registry_public_key_hex.as_deref(),
    ) {
        let key_id = key_id_from_public_key_hex(pub_hex)?;
        let sig = sign_ed25519(&computed_digest, priv_hex)?;
        out[trailer_offset + 84..trailer_offset + 100].copy_from_slice(&key_id);
        out[trailer_offset + 100..trailer_offset + 164].copy_from_slice(&sig);
    }
    out[trailer_offset + 164..trailer_offset + 196].copy_from_slice(&computed_digest);
    Ok(out)
}

pub struct MzaReader {
    bytes: Vec<u8>,
    pub manifest: CappManifest,
    pub budgets: EffectiveHostBudgets,
    entries_by_path: BTreeMap<String, MzaTocEntry>,
    pub dev_key_id_hex: String,
    pub reg_key_id_hex: String,
    pub has_dev_sig: bool,
    pub has_reg_sig: bool,
}

impl MzaReader {
    pub fn list_paths(&self) -> Vec<String> {
        self.entries_by_path.keys().cloned().collect()
    }

    pub fn has_file(&self, path: &str) -> Result<bool> {
        let canon = canonicalize_bundle_path(path)?;
        Ok(self.entries_by_path.contains_key(&canon))
    }

    pub fn read_file(&self, raw_path: &str) -> Result<Vec<u8>> {
        let path = canonicalize_bundle_path(raw_path)?;
        let entry = self
            .entries_by_path
            .get(&path)
            .with_context(|| format!("File not found in bundle: {path}"))?;
        if entry.uncompressed_size > self.budgets.ceilings.max_asset_bytes {
            bail!(
                "Entry '{path}' uncompressed size {} exceeds cap {}",
                entry.uncompressed_size,
                self.budgets.ceilings.max_asset_bytes
            );
        }
        let end = entry
            .chunk_offset
            .checked_add(entry.compressed_size)
            .context("Chunk bounds overflow")?;
        let slice = self
            .bytes
            .get(entry.chunk_offset..end)
            .with_context(|| format!("Chunk out of bounds for '{path}'"))?;

        let out = match entry.codec {
            CompressionCodec::Raw => slice.to_vec(),
            CompressionCodec::Zstd => {
                let mut decoder = zstd::stream::read::Decoder::new(slice)
                    .with_context(|| format!("Zstd init failed for '{path}'"))?;
                decoder
                    .window_log_max(23)
                    .with_context(|| format!("Zstd window_log_max failed for '{path}'"))?;
                let mut limited = decoder.take(entry.uncompressed_size as u64 + 1);
                let mut buf = Vec::with_capacity(entry.uncompressed_size.min(64 * 1024));
                limited
                    .read_to_end(&mut buf)
                    .with_context(|| format!("Zstd decompression failed for '{path}'"))?;
                buf
            }
        };

        if out.len() != entry.uncompressed_size {
            bail!(
                "Zip-bomb / size mismatch for '{path}': declared {}, actual {}",
                entry.uncompressed_size,
                out.len()
            );
        }
        let actual_hash = sha256_bytes(&out);
        if !constant_time_eq(&actual_hash, &entry.sha256) {
            bail!("SHA-256 verification failed for '{path}'");
        }
        Ok(out)
    }

    pub fn read_text(&self, path: &str) -> Result<String> {
        let data = self.read_file(path)?;
        String::from_utf8(data).with_context(|| format!("Invalid UTF-8 in '{path}'"))
    }
}

pub fn open_mza(bytes: &[u8], opts: &OpenMzaOptions) -> Result<MzaReader> {
    let parsed = parse_archive_structure(bytes)?;

    // 1. Verify signed_digest before touching manifest/TOC chunks.
    let actual_digest = sha256_bytes(&bytes[..parsed.toc_end_offset]);
    if !constant_time_eq(&actual_digest, parsed.signed_digest) {
        bail!("Bundle header/manifest/TOC digest mismatch");
    }

    let dev_key_id_hex = hex::encode(parsed.dev_key_id);
    let reg_key_id_hex = hex::encode(parsed.reg_key_id);
    let has_dev_sig = parsed.dev_sig.iter().any(|b| *b != 0);
    let has_reg_sig = parsed.reg_sig.iter().any(|b| *b != 0);

    // 2. Verify developer & registry signatures.
    if opts.require_developer_sig {
        let dev_pub = opts.trusted_developer_keys.get(&dev_key_id_hex);
        if !dev_pub.is_some_and(|pk| verify_ed25519(&actual_digest, parsed.dev_sig, pk)) {
            bail!("Developer Ed25519 signature verification failed (keyId={dev_key_id_hex})");
        }
    }
    if opts.require_registry_sig {
        let reg_pub = opts.trusted_registry_keys.get(&reg_key_id_hex);
        if !reg_pub.is_some_and(|pk| verify_ed25519(&actual_digest, parsed.reg_sig, pk)) {
            bail!("Registry Ed25519 countersignature verification failed (keyId={reg_key_id_hex})");
        }
    }

    // 3. Parse & validate manifest.
    let manifest_str =
        std::str::from_utf8(parsed.manifest_bytes).context("Invalid UTF-8 manifest JSON")?;
    let manifest_val: Value =
        serde_json::from_str(manifest_str).context("Invalid manifest JSON")?;
    let manifest = validate_manifest(&manifest_val)?;
    let budgets = clamp_host_budgets(&manifest);

    // 4. Enforce chunk bounds & cumulative uncompressed size caps before any reads.
    let mut total_uncompressed = 0usize;
    let mut entries_by_path = BTreeMap::new();
    for e in &parsed.entries {
        let end = e
            .chunk_offset
            .checked_add(e.compressed_size)
            .with_context(|| format!("Chunk bounds overflow for '{}'", e.path))?;
        if e.chunk_offset < parsed.toc_end_offset || end > parsed.trailer_offset {
            bail!("Chunk out of bounds for '{}'", e.path);
        }
        if e.uncompressed_size > budgets.ceilings.max_asset_bytes {
            bail!("TOC asset size exceeds limit for '{}'", e.path);
        }
        total_uncompressed = total_uncompressed
            .checked_add(e.uncompressed_size)
            .context("Total uncompressed bundle size overflow")?;
        entries_by_path.insert(e.path.clone(), e.clone());
    }
    if total_uncompressed > budgets.ceilings.max_bundle_uncompressed_mb * 1024 * 1024 {
        bail!("Total uncompressed bundle size exceeds tier cap");
    }
    if !entries_by_path.contains_key(&manifest.entry) {
        bail!(
            "Manifest entry '{}' missing from archive TOC",
            manifest.entry
        );
    }

    Ok(MzaReader {
        bytes: bytes.to_vec(),
        manifest,
        budgets,
        entries_by_path,
        dev_key_id_hex,
        reg_key_id_hex,
        has_dev_sig,
        has_reg_sig,
    })
}
