import zlib from "node:zlib";
import { ByteWriter } from "@mezon/capp-wire";
import {
  keyIdFromPublicKeyHex,
  sha256Bytes,
  signEd25519,
  verifyEd25519,
  type RevocationEntry,
  findRevocationReason,
} from "./crypto.js";
import {
  canonicalizeBundlePath,
  clampHostBudgets,
  validateManifest,
  type EffectiveHostBudgets,
  type CappManifest,
} from "./manifest.js";

export const MZA_MAGIC = 0x31415a4d; // "MZA1" LE
export const MZA_TRAILER_MAGIC = 0x53415a4d; // "MZAS" LE
export const MZA_FORMAT_VERSION = 1;
export const MZA_HEADER_SIZE = 24;
export const MZA_TRAILER_SIZE = 196;

export const CompressionCodec = {
  RAW: 0,
  ZSTD: 1,
} as const;
export type CompressionCodec = (typeof CompressionCodec)[keyof typeof CompressionCodec];

export interface BundleInputFile {
  path: string;
  data: Uint8Array;
  compress?: boolean;
}

export interface MzaTocEntry {
  path: string;
  chunkOffset: number;
  compressedSize: number;
  uncompressedSize: number;
  codec: CompressionCodec;
  sha256: Uint8Array;
}

export interface SignMzaOptions {
  developerPrivateKeyHex?: string;
  developerPublicKeyHex?: string;
  registryPrivateKeyHex?: string;
  registryPublicKeyHex?: string;
}

export interface OpenMzaOptions {
  requireDeveloperSig?: boolean;
  requireRegistrySig?: boolean;
  trustedDeveloperKeys?: Map<string, string>;
  trustedRegistryKeys?: Map<string, string>;
  revocations?: RevocationEntry[];
  versionStore?: VersionCodeStore;
}

export class BundleSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BundleSecurityError";
  }
}

export class VersionCodeStore {
  private readonly highest = new Map<string, number>();

  checkAndRecord(appId: string, versionCode: number): void {
    const prev = this.highest.get(appId);
    if (prev !== undefined && versionCode < prev) {
      throw new BundleSecurityError(
        `Anti-downgrade violation for ${appId}: version_code ${versionCode} < seen ${prev}`
      );
    }
    this.highest.set(appId, versionCode);
  }

  getHighest(appId: string): number | undefined {
    return this.highest.get(appId);
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

export function packMza(
  manifestInput: CappManifest,
  files: BundleInputFile[],
  signOpts?: SignMzaOptions
): Uint8Array {
  const manifest = validateManifest(manifestInput);
  const budgets = clampHostBudgets(manifest);
  const utf8Enc = new TextEncoder();

  const seenPaths = new Set<string>();
  let totalUncompressed = 0;
  const prepared = files.map((f) => {
    const path = canonicalizeBundlePath(f.path);
    if (seenPaths.has(path)) {
      throw new BundleSecurityError(`Duplicate bundle path: ${path}`);
    }
    seenPaths.add(path);

    if (f.data.byteLength > budgets.maxAssetBytes) {
      throw new BundleSecurityError(
        `Asset '${path}' (${f.data.byteLength}B) exceeds single-asset limit (${budgets.maxAssetBytes}B)`
      );
    }
    totalUncompressed += f.data.byteLength;
    if (totalUncompressed > budgets.maxBundleUncompressedMb * 1024 * 1024) {
      throw new BundleSecurityError("Total uncompressed bundle size exceeds tier limit");
    }

    const useZstd = f.compress ?? (!path.endsWith(".png") && !path.endsWith(".jpg") && !path.endsWith(".webp"));
    const compressed = useZstd ? new Uint8Array(zlib.zstdCompressSync(f.data)) : f.data;
    return {
      path,
      pathBytes: utf8Enc.encode(path),
      raw: f.data,
      compressed,
      codec: useZstd ? CompressionCodec.ZSTD : CompressionCodec.RAW,
      sha256: sha256Bytes(f.data),
    };
  });

  if (!seenPaths.has(manifest.entry)) {
    throw new BundleSecurityError(`Manifest entry '${manifest.entry}' missing from bundle files`);
  }

  const manifestBytes = utf8Enc.encode(JSON.stringify(manifest));
  const manifestOffset = MZA_HEADER_SIZE;
  const tocOffset = manifestOffset + 4 + manifestBytes.byteLength;

  let tocSize = 4;
  for (const p of prepared) {
    tocSize += 2 + p.pathBytes.byteLength + 8 + 4 + 4 + 1 + 32;
  }
  const chunksStart = tocOffset + tocSize;

  let curChunkOffset = chunksStart;
  const w = new ByteWriter(chunksStart + 1024);

  // 1. Header (24 bytes)
  w.writeU32(MZA_MAGIC);
  w.writeU16(MZA_FORMAT_VERSION);
  w.writeU16(0);
  w.writeU64(BigInt(manifestOffset));
  w.writeU64(BigInt(tocOffset));

  // 2. Manifest Block
  w.writeU32(manifestBytes.byteLength);
  w.writeBytes(manifestBytes);

  // 3. File TOC
  w.writeU32(prepared.length);
  for (const p of prepared) {
    w.writeU16(p.pathBytes.byteLength);
    w.writeBytes(p.pathBytes);
    w.writeU64(BigInt(curChunkOffset));
    w.writeU32(p.compressed.byteLength);
    w.writeU32(p.raw.byteLength);
    w.writeU8(p.codec);
    w.writeBytes(p.sha256);
    curChunkOffset += p.compressed.byteLength;
  }

  if (w.length !== chunksStart) {
    throw new Error("Internal TOC offset mismatch");
  }

  // 4. Data Chunks
  for (const p of prepared) {
    w.writeBytes(p.compressed);
  }

  // 5. Signature Trailer (196 bytes)
  const unsignedPrefix = w.toUint8Array();
  const signedDigest = sha256Bytes(unsignedPrefix.subarray(0, chunksStart));

  w.writeU32(MZA_TRAILER_MAGIC);

  if (signOpts?.developerPrivateKeyHex && signOpts.developerPublicKeyHex) {
    w.writeBytes(keyIdFromPublicKeyHex(signOpts.developerPublicKeyHex));
    w.writeBytes(signEd25519(signedDigest, signOpts.developerPrivateKeyHex));
  } else {
    w.writeBytes(new Uint8Array(16));
    w.writeBytes(new Uint8Array(64));
  }

  if (signOpts?.registryPrivateKeyHex && signOpts.registryPublicKeyHex) {
    w.writeBytes(keyIdFromPublicKeyHex(signOpts.registryPublicKeyHex));
    w.writeBytes(signEd25519(signedDigest, signOpts.registryPrivateKeyHex));
  } else {
    w.writeBytes(new Uint8Array(16));
    w.writeBytes(new Uint8Array(64));
  }

  w.writeBytes(signedDigest);
  return w.toUint8Array();
}

function parseArchiveStructure(bytes: Uint8Array) {
  if (bytes.byteLength < MZA_HEADER_SIZE + MZA_TRAILER_SIZE) {
    throw new BundleSecurityError("MZA bundle too short");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== MZA_MAGIC) {
    throw new BundleSecurityError(`Invalid MZA magic: 0x${magic.toString(16)}`);
  }
  const formatVersion = view.getUint16(4, true);
  if (formatVersion !== MZA_FORMAT_VERSION) {
    throw new BundleSecurityError(`Unsupported MZA version: ${formatVersion}`);
  }
  const manifestOffset = Number(view.getBigUint64(8, true));
  const tocOffset = Number(view.getBigUint64(16, true));
  const trailerOffset = bytes.byteLength - MZA_TRAILER_SIZE;

  if (manifestOffset !== MZA_HEADER_SIZE || tocOffset <= manifestOffset + 4 || tocOffset > trailerOffset) {
    throw new BundleSecurityError("Corrupt MZA header offsets");
  }
  const manifestLen = view.getUint32(manifestOffset, true);
  if (manifestOffset + 4 + manifestLen !== tocOffset) {
    throw new BundleSecurityError("Manifest length does not align with TOC offset");
  }

  const trailerMagic = view.getUint32(trailerOffset, true);
  if (trailerMagic !== MZA_TRAILER_MAGIC) {
    throw new BundleSecurityError("Missing MZAS signature trailer");
  }

  const devKeyId = bytes.subarray(trailerOffset + 4, trailerOffset + 20);
  const devSig = bytes.subarray(trailerOffset + 20, trailerOffset + 84);
  const regKeyId = bytes.subarray(trailerOffset + 84, trailerOffset + 100);
  const regSig = bytes.subarray(trailerOffset + 100, trailerOffset + 164);
  const signedDigest = bytes.subarray(trailerOffset + 164, trailerOffset + 196);

  // Determine exact TOC end before decompressing any chunks.
  let pos = tocOffset;
  if (pos + 4 > trailerOffset) throw new BundleSecurityError("Truncated TOC");
  const entryCount = view.getUint32(pos, true);
  pos += 4;

  const utf8Dec = new TextDecoder("utf-8", { fatal: true });
  const entries: MzaTocEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < entryCount; i++) {
    if (pos + 2 > trailerOffset) throw new BundleSecurityError("Truncated TOC entry");
    const pathLen = view.getUint16(pos, true);
    pos += 2;
    if (pos + pathLen + 49 > trailerOffset) throw new BundleSecurityError("Truncated TOC entry payload");
    const rawPath = utf8Dec.decode(bytes.subarray(pos, pos + pathLen));
    pos += pathLen;
    const path = canonicalizeBundlePath(rawPath);
    if (seen.has(path)) throw new BundleSecurityError(`Duplicate TOC path: ${path}`);
    seen.add(path);

    const chunkOffset = Number(view.getBigUint64(pos, true));
    pos += 8;
    const compressedSize = view.getUint32(pos, true);
    pos += 4;
    const uncompressedSize = view.getUint32(pos, true);
    pos += 4;
    const codec = bytes[pos]! as CompressionCodec;
    pos += 1;
    const sha256 = bytes.slice(pos, pos + 32);
    pos += 32;

    if (codec !== CompressionCodec.RAW && codec !== CompressionCodec.ZSTD) {
      throw new BundleSecurityError(`Unknown compression codec ${codec} for ${path}`);
    }
    entries.push({ path, chunkOffset, compressedSize, uncompressedSize, codec, sha256 });
  }

  const tocEndOffset = pos;
  return {
    manifestBytes: bytes.subarray(manifestOffset + 4, tocOffset),
    tocEndOffset,
    trailerOffset,
    entries,
    devKeyId,
    devSig,
    regKeyId,
    regSig,
    signedDigest,
  };
}

export function signMza(mzaBytes: Uint8Array, signOpts: SignMzaOptions): Uint8Array {
  const parsed = parseArchiveStructure(mzaBytes);
  const out = new Uint8Array(mzaBytes);
  const computedDigest = sha256Bytes(out.subarray(0, parsed.tocEndOffset));
  const trailerOffset = parsed.trailerOffset;

  if (signOpts.developerPrivateKeyHex && signOpts.developerPublicKeyHex) {
    out.set(keyIdFromPublicKeyHex(signOpts.developerPublicKeyHex), trailerOffset + 4);
    out.set(signEd25519(computedDigest, signOpts.developerPrivateKeyHex), trailerOffset + 20);
  }
  if (signOpts.registryPrivateKeyHex && signOpts.registryPublicKeyHex) {
    out.set(keyIdFromPublicKeyHex(signOpts.registryPublicKeyHex), trailerOffset + 84);
    out.set(signEd25519(computedDigest, signOpts.registryPrivateKeyHex), trailerOffset + 100);
  }
  out.set(computedDigest, trailerOffset + 164);
  return out;
}

export function validateZstdFrameHeader(
  compressed: Uint8Array,
  maxWindowBytes = 8 * 1024 * 1024,
  maxContentBytes = 4 * 1024 * 1024
): void {
  if (compressed.byteLength < 5) {
    throw new BundleSecurityError("Truncated Zstd frame header");
  }
  const magic =
    ((compressed[0]! |
      (compressed[1]! << 8) |
      (compressed[2]! << 16) |
      (compressed[3]! << 24)) >>>
      0);
  if (magic !== 0xfd2fb528) {
    throw new BundleSecurityError(`Disallowed or invalid Zstd frame magic: 0x${magic.toString(16)}`);
  }
  const desc = compressed[4]!;
  if ((desc & 0x08) !== 0) {
    throw new BundleSecurityError("Invalid Zstd frame descriptor (reserved bit set)");
  }
  const singleSegment = ((desc >> 5) & 1) === 1;
  const dictIdFlag = desc & 0x03;
  const fcsFlag = desc >> 6;
  let pos = 5;
  let windowSize = 0;
  if (!singleSegment) {
    if (pos >= compressed.byteLength) {
      throw new BundleSecurityError("Truncated Zstd window descriptor");
    }
    const wd = compressed[pos++]!;
    const exponent = wd >> 3;
    const mantissa = wd & 0x07;
    const winBase = 2 ** (10 + exponent);
    windowSize = winBase + (winBase / 8) * mantissa;
    if (windowSize > maxWindowBytes) {
      throw new BundleSecurityError(
        `Zstd window size (${windowSize}B) exceeds limit (${maxWindowBytes}B)`
      );
    }
  }
  const dictBytes = dictIdFlag === 3 ? 4 : dictIdFlag;
  pos += dictBytes;
  const fcsBytes = fcsFlag === 0 ? (singleSegment ? 1 : 0) : 1 << fcsFlag;
  if (pos + fcsBytes > compressed.byteLength) {
    throw new BundleSecurityError("Truncated Zstd frame content size");
  }
  let frameContentSize = 0n;
  for (let i = 0; i < fcsBytes; i++) {
    frameContentSize |= BigInt(compressed[pos + i]!) << BigInt(i * 8);
  }
  if (fcsFlag === 1) {
    frameContentSize += 256n;
  }
  if (fcsBytes > 0 && frameContentSize > BigInt(maxContentBytes)) {
    throw new BundleSecurityError(
      `Zstd frame content size (${frameContentSize}B) exceeds limit (${maxContentBytes}B)`
    );
  }
  if (singleSegment && frameContentSize > BigInt(maxWindowBytes)) {
    throw new BundleSecurityError(
      `Zstd single-segment window (${frameContentSize}B) exceeds limit (${maxWindowBytes}B)`
    );
  }
}

export class MzaReader {
  private readonly entriesByPath = new Map<string, MzaTocEntry>();

  constructor(
    private readonly bytes: Uint8Array,
    public readonly manifest: CappManifest,
    public readonly budgets: EffectiveHostBudgets,
    entries: MzaTocEntry[]
  ) {
    for (const e of entries) {
      this.entriesByPath.set(e.path, e);
    }
  }

  listPaths(): string[] {
    return Array.from(this.entriesByPath.keys());
  }

  hasFile(path: string): boolean {
    return this.entriesByPath.has(canonicalizeBundlePath(path));
  }

  readFile(rawPath: string): Uint8Array {
    const path = canonicalizeBundlePath(rawPath);
    const entry = this.entriesByPath.get(path);
    if (!entry) {
      throw new BundleSecurityError(`File not found in bundle: ${path}`);
    }
    if (entry.uncompressedSize > this.budgets.maxAssetBytes) {
      throw new BundleSecurityError(
        `Entry '${path}' uncompressed size ${entry.uncompressedSize} exceeds cap ${this.budgets.maxAssetBytes}`
      );
    }
    const slice = this.bytes.subarray(entry.chunkOffset, entry.chunkOffset + entry.compressedSize);
    let out: Uint8Array;
    if (entry.codec === CompressionCodec.RAW) {
      out = new Uint8Array(slice);
    } else {
      validateZstdFrameHeader(slice, 8 * 1024 * 1024, this.budgets.maxAssetBytes);
      try {
        out = new Uint8Array(
          zlib.zstdDecompressSync(slice, { maxOutputLength: entry.uncompressedSize })
        );
      } catch (err) {
        throw new BundleSecurityError(`Zstd decompression failed or exceeded cap for '${path}': ${String(err)}`);
      }
    }
    if (out.byteLength !== entry.uncompressedSize) {
      throw new BundleSecurityError(
        `Zip-bomb / size mismatch for '${path}': declared ${entry.uncompressedSize}, actual ${out.byteLength}`
      );
    }
    const actualHash = sha256Bytes(out);
    if (!bytesEqual(actualHash, entry.sha256)) {
      throw new BundleSecurityError(`SHA-256 verification failed for '${path}'`);
    }
    return out;
  }

  readText(path: string): string {
    return new TextDecoder("utf-8", { fatal: true }).decode(this.readFile(path));
  }
}

export function openMza(bytes: Uint8Array, opts: OpenMzaOptions = {}): MzaReader {
  const parsed = parseArchiveStructure(bytes);

  // 1. Verify signed_digest before touching manifest/TOC chunks.
  const actualDigest = sha256Bytes(bytes.subarray(0, parsed.tocEndOffset));
  if (!bytesEqual(actualDigest, parsed.signedDigest)) {
    throw new BundleSecurityError("Bundle header/manifest/TOC digest mismatch");
  }

  // 2. Verify developer & registry signatures.
  const requireDev = opts.requireDeveloperSig ?? true;
  const requireReg = opts.requireRegistrySig ?? true;

  if (requireDev) {
    const devKeyHex = Buffer.from(parsed.devKeyId).toString("hex");
    const devPub = opts.trustedDeveloperKeys?.get(devKeyHex);
    if (!devPub || !verifyEd25519(actualDigest, parsed.devSig, devPub)) {
      throw new BundleSecurityError(`Developer Ed25519 signature verification failed (keyId=${devKeyHex})`);
    }
  }
  if (requireReg) {
    const regKeyHex = Buffer.from(parsed.regKeyId).toString("hex");
    const regPub = opts.trustedRegistryKeys?.get(regKeyHex);
    if (!regPub || !verifyEd25519(actualDigest, parsed.regSig, regPub)) {
      throw new BundleSecurityError(`Registry Ed25519 countersignature verification failed (keyId=${regKeyHex})`);
    }
  }

  // 3. Parse & validate manifest.
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(parsed.manifestBytes));
  } catch (err) {
    throw new BundleSecurityError(`Invalid manifest JSON: ${String(err)}`);
  }
  const manifest = validateManifest(manifestJson);
  const budgets = clampHostBudgets(manifest);

  // 4. Revocation check + enforce chunk bounds & cumulative uncompressed size caps before recording version.
  if (opts.revocations) {
    const reason = findRevocationReason(opts.revocations, manifest.id, manifest.version_code);
    if (reason !== null) {
      throw new BundleSecurityError(
        `App ${manifest.id}@${manifest.version_code} is quarantined/revoked: ${reason}`
      );
    }
  }

  // 5. Enforce chunk bounds & cumulative uncompressed size caps before any reads.
  let totalUncompressed = 0;
  for (const e of parsed.entries) {
    if (e.chunkOffset < parsed.tocEndOffset || e.chunkOffset + e.compressedSize > parsed.trailerOffset) {
      throw new BundleSecurityError(`Chunk out of bounds for '${e.path}'`);
    }
    if (e.uncompressedSize > budgets.maxAssetBytes) {
      throw new BundleSecurityError(`TOC asset size exceeds limit for '${e.path}'`);
    }
    totalUncompressed += e.uncompressedSize;
  }
  if (totalUncompressed > budgets.maxBundleUncompressedMb * 1024 * 1024) {
    throw new BundleSecurityError("Total uncompressed bundle size exceeds tier cap");
  }
  if (!parsed.entries.some((e) => e.path === manifest.entry)) {
    throw new BundleSecurityError(`Manifest entry '${manifest.entry}' missing from archive TOC`);
  }

  if (opts.versionStore) {
    opts.versionStore.checkAndRecord(manifest.id, manifest.version_code);
  }

  return new MzaReader(bytes, manifest, budgets, parsed.entries);
}
