import { Decompress } from "fzstd";
import {
  CapId,
  CapStatus,
  ControlMsgType,
  ELEVATED_LIMITS,
  EMPTY_VOICE_SESSION_SNAPSHOT,
  STANDARD_LIMITS,
  buildHostSessionAssertion,
  decodeControlMessage,
  encodeControlMessage,
  normalizeVoiceRoomKey,
  type HostSessionAssertion,
  type VoiceSessionSnapshot,
  type WireLimits,
} from "@mezon/capp-wire";
import type { CappManifest, MzaReader } from "@mezon/capp-bundle";
import {
  isRemoteVideoTrackAuthorized,
  type BoundVideoTileInfo,
  type RemoteVideoAttachBinding,
  type RemoteVideoTrackDescriptor,
  type RemoteVideoTrackSource,
  type RemoteVideoTracksSnapshot,
  type VideoFitName,
  type VideoQualityName,
} from "./remote-video.js";
import { ShadowDomRenderer, type ShadowRendererOptions } from "./shadow-renderer.js";
import {
  SANDBOX_CSP,
  SANDBOX_IFRAME_ATTRS,
  SandboxWatchdog,
  buildSandboxCsp,
  buildSandboxIframeHtml,
} from "./sandbox-iframe.js";
import { SHADOW_STYLESHEET } from "./tokens.js";
import { CoreWasmComputeRunner, WasmComputeError, type CoreWasmComputeOptions } from "./wasm-compute.js";
import {
  WasmCappSandbox,
  WasmSandboxError,
  type WasmCappSandboxOptions,
  type WasmMountConfig,
  type WasmSandboxLogEntry,
} from "./wasm-sandbox.js";

export {
  ShadowDomRenderer,
  SHADOW_STYLESHEET,
  SANDBOX_CSP,
  SANDBOX_IFRAME_ATTRS,
  SandboxWatchdog,
  buildSandboxCsp,
  buildSandboxIframeHtml,
  CoreWasmComputeRunner,
  WasmComputeError,
  WasmCappSandbox,
  WasmSandboxError,
  isRemoteVideoTrackAuthorized,
};
export type {
  CoreWasmComputeOptions,
  WasmCappSandboxOptions,
  WasmMountConfig,
  WasmSandboxLogEntry,
  ShadowRendererOptions,
  BoundVideoTileInfo,
  RemoteVideoAttachBinding,
  RemoteVideoTrackDescriptor,
  RemoteVideoTrackSource,
  RemoteVideoTracksSnapshot,
  VideoFitName,
  VideoQualityName,
};

export const MZA_MAGIC = 0x31415a4d; // "MZA1"
export const MZA_TRAILER_MAGIC = 0x53415a4d; // "MZAS"
export const MZA_HEADER_SIZE = 24;
export const MZA_TRAILER_SIZE = 196;

export interface BrowserMzaEntry {
  path: string;
  chunkOffset: number;
  compressedSize: number;
  uncompressedSize: number;
  codec: number;
  sha256Hex: string;
}

export interface BrowserMzaBundle {
  manifest: CappManifest;
  entries: BrowserMzaEntry[];
  tocEndOffset: number;
  signedDigestHex: string;
  hasFile(path: string): boolean;
  readFile(path: string): Uint8Array;
  readText(path: string): string;
}

export function isCappBundleUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/^capp:\/\//i.test(trimmed)) return true;
  try {
    const normalized = trimmed.replace(/^capp:\/\//i, "https://");
    const u = new URL(normalized, "https://placeholder.local");
    if (u.pathname.toLowerCase().endsWith(".mza")) return true;
    const uiMode = u.searchParams.get("ui_mode")?.toLowerCase();
    const format = u.searchParams.get("format")?.toLowerCase();
    return uiMode === "retained" || format === "mza";
  } catch {
    return trimmed.toLowerCase().endsWith(".mza");
  }
}

export function resolveCappFetchUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  return /^capp:\/\//i.test(trimmed) ? `https://${trimmed.slice("capp://".length)}` : trimmed;
}

export interface OpenMzaBrowserOptions {
  requireDeveloperSig?: boolean;
  requireRegistrySig?: boolean;
  trustedDeveloperKeys?: Map<string, string>;
  trustedRegistryKeys?: Map<string, string>;
}

const APP_ID_RE = /^[a-z][a-z0-9_]*(\.[a-z0-9][a-z0-9_-]*)+$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/;
const SPKI_ED25519_PREFIX = new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]);
const browserUtf8Encoder = new TextEncoder();

export function canonicalizeBrowserPath(rawPath: string): string {
  if (
    !rawPath ||
    rawPath.includes("\0") ||
    /[\x00-\x1f\x7f]/.test(rawPath) ||
    rawPath.startsWith("/") ||
    rawPath.includes("\\") ||
    rawPath.includes("//")
  ) {
    throw new Error(`Illegal bundle path: ${rawPath}`);
  }
  const parts = rawPath.split("/");
  for (const p of parts) {
    if (!p || p === "." || p === "..") {
      throw new Error(`Illegal path segment '${p}' in ${rawPath}`);
    }
  }
  return parts.join("/");
}

function validateOriginAllowlistBrowser(list: unknown, fieldName: string): string[] {
  if (!Array.isArray(list)) {
    throw new Error(`Manifest ${fieldName} must be an array`);
  }
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") throw new Error(`Manifest ${fieldName} entries must be strings`);
    let u: URL;
    try {
      u = new URL(item);
    } catch {
      throw new Error(`Invalid URL in ${fieldName}: ${item}`);
    }
    if (u.protocol !== "https:") {
      throw new Error(`Manifest ${fieldName} only permits https:// origins (got ${item})`);
    }
    if (u.pathname !== "/" || u.search || u.hash) {
      throw new Error(`Manifest ${fieldName} entries must be origins without path/query (${item})`);
    }
    out.push(u.origin);
  }
  return out;
}

export function validateManifestBrowser(raw: unknown): CappManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Manifest must be a JSON object");
  }
  const m = raw as Record<string, unknown>;
  if (typeof m.id !== "string" || m.id.length > 128 || !APP_ID_RE.test(m.id)) {
    throw new Error(`Invalid reverse-DNS app id: ${String(m.id)}`);
  }
  if (typeof m.version !== "string" || !SEMVER_RE.test(m.version)) {
    throw new Error(`Invalid SemVer version: ${String(m.version)}`);
  }
  if (typeof m.version_code !== "number" || !Number.isInteger(m.version_code) || m.version_code < 1) {
    throw new Error(`Invalid version_code: ${String(m.version_code)}`);
  }
  if (m.sdk_api_version !== 1) {
    throw new Error(`Unsupported sdk_api_version: ${String(m.sdk_api_version)}`);
  }
  if (typeof m.min_host_version !== "string" || !SEMVER_RE.test(m.min_host_version)) {
    throw new Error(`Invalid min_host_version: ${String(m.min_host_version)}`);
  }
  if (m.ui_mode !== "retained") {
    throw new Error(
      `Invalid ui_mode: ${String(m.ui_mode)} (only 'retained' Core Wasm mode is supported)`
    );
  }
  if (typeof m.entry !== "string") {
    throw new Error("Manifest missing string entry path");
  }
  const entry = canonicalizeBrowserPath(m.entry);
  if (!entry.endsWith(".wasm")) {
    throw new Error(`Manifest entry must be a .wasm binary (got ${entry})`);
  }
  if (m.requested_tier !== "standard" && m.requested_tier !== "elevated") {
    throw new Error(`Invalid requested_tier: ${String(m.requested_tier)}`);
  }
  if (!m.capabilities || typeof m.capabilities !== "object" || Array.isArray(m.capabilities)) {
    throw new Error("Manifest missing capabilities object");
  }
  const c = m.capabilities as Record<string, unknown>;
  if (
    typeof c.kv_local_quota_mb !== "number" ||
    !Number.isFinite(c.kv_local_quota_mb) ||
    c.kv_local_quota_mb < 0
  ) {
    throw new Error("Manifest capabilities.kv_local_quota_mb must be a non-negative finite number");
  }
  if (!Array.isArray(c.auth_audiences) || !c.auth_audiences.every((a) => typeof a === "string")) {
    throw new Error("Manifest capabilities.auth_audiences must be string[]");
  }
  const network_allowlist = validateOriginAllowlistBrowser(c.network_allowlist, "network_allowlist");
  const image_proxy_allowlist = validateOriginAllowlistBrowser(
    c.image_proxy_allowlist,
    "image_proxy_allowlist"
  );
  if (
    typeof c.chat_card_post !== "boolean" ||
    typeof c.sfu_audio_meter !== "boolean" ||
    typeof c.payments !== "boolean"
  ) {
    throw new Error("Manifest capabilities booleans missing");
  }
  for (const optBool of ["sfu_remote_video", "sfu_voice_room", "camera", "audio", "wallet_send_token"] as const) {
    if (c[optBool] !== undefined && typeof c[optBool] !== "boolean") {
      throw new Error(`Manifest capabilities.${optBool} must be a boolean`);
    }
  }
  if (m.webview !== undefined) {
    throw new Error("WebView mode is not supported");
  }
  return {
    id: m.id,
    version: m.version,
    version_code: m.version_code,
    sdk_api_version: 1,
    min_host_version: m.min_host_version,
    ui_mode: m.ui_mode,
    entry,
    requested_tier: m.requested_tier,
    capabilities: {
      kv_local_quota_mb: c.kv_local_quota_mb,
      auth_audiences: [...c.auth_audiences],
      network_allowlist,
      image_proxy_allowlist,
      chat_card_post: c.chat_card_post,
      sfu_audio_meter: c.sfu_audio_meter,
      ...(typeof c.sfu_remote_video === "boolean" ? { sfu_remote_video: c.sfu_remote_video } : {}),
      ...(typeof c.sfu_voice_room === "boolean" ? { sfu_voice_room: c.sfu_voice_room } : {}),
      payments: c.payments,
      camera: (c.camera as boolean | undefined) ?? false,
      audio: (c.audio as boolean | undefined) ?? false,
      wallet_send_token: (c.wallet_send_token as boolean | undefined) ?? false,
    },
    ...(m.assets ? { assets: m.assets as CappManifest["assets"] } : {}),
    ...(m.integrity ? { integrity: m.integrity as CappManifest["integrity"] } : {}),
  };
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error("Invalid hex string");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function verifyEd25519Browser(
  message: Uint8Array,
  signature: Uint8Array,
  publicKeyHex: string
): Promise<boolean> {
  if (signature.byteLength !== 64) return false;
  let rawPub: Uint8Array;
  try {
    rawPub = hexToBytes(publicKeyHex);
  } catch {
    return false;
  }
  if (rawPub.byteLength !== 32) return false;
  const spki = new Uint8Array(SPKI_ED25519_PREFIX.byteLength + 32);
  spki.set(SPKI_ED25519_PREFIX, 0);
  spki.set(rawPub, SPKI_ED25519_PREFIX.byteLength);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto SubtleCrypto unavailable for Ed25519 verification");
  }
  try {
    const key = await subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
    return await subtle.verify(
      { name: "Ed25519" },
      key,
      new Uint8Array(signature),
      new Uint8Array(message)
    );
  } catch {
    return false;
  }
}

export async function verifyMzaDigestBrowser(bytes: Uint8Array): Promise<boolean> {
  if (bytes.byteLength < MZA_HEADER_SIZE + MZA_TRAILER_SIZE) return false;
  try {
    const parsed = parseMzaStructureBrowser(bytes);
    const hashBuf = await globalThis.crypto.subtle.digest(
      "SHA-256",
      new Uint8Array(bytes.subarray(0, parsed.tocEndOffset))
    );
    const actualHex = toHex(new Uint8Array(hashBuf));
    return actualHex === parsed.signedDigestHex;
  } catch {
    return false;
  }
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256BytesSync(data: Uint8Array): Uint8Array {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLen = BigInt(data.byteLength) * 8n;
  const paddedLen = Math.ceil((data.byteLength + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data, 0);
  buf[data.byteLength] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Number((bitLen >> 32n) & 0xffffffffn), false);
  view.setUint32(paddedLen - 4, Number(bitLen & 0xffffffffn), false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => ((x >>> n) | (x << (32 - n))) >>> 0;

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function validateZstdFrameHeaderBrowser(
  compressed: Uint8Array,
  maxWindowBytes = 8 * 1024 * 1024,
  maxContentBytes = 4 * 1024 * 1024
): void {
  if (compressed.byteLength < 5) {
    throw new Error("Truncated Zstd frame header");
  }
  const magic =
    ((compressed[0]! |
      (compressed[1]! << 8) |
      (compressed[2]! << 16) |
      (compressed[3]! << 24)) >>>
      0);
  if (magic !== 0xfd2fb528) {
    throw new Error(`Disallowed or invalid Zstd frame magic: 0x${magic.toString(16)}`);
  }
  const desc = compressed[4]!;
  if ((desc & 0x08) !== 0) {
    throw new Error("Invalid Zstd frame descriptor (reserved bit set)");
  }
  const singleSegment = ((desc >> 5) & 1) === 1;
  const dictIdFlag = desc & 0x03;
  const fcsFlag = desc >> 6;
  let pos = 5;
  if (!singleSegment) {
    if (pos >= compressed.byteLength) {
      throw new Error("Truncated Zstd window descriptor");
    }
    const wd = compressed[pos++]!;
    const exponent = wd >> 3;
    const mantissa = wd & 0x07;
    const winBase = 2 ** (10 + exponent);
    const windowSize = winBase + (winBase / 8) * mantissa;
    if (windowSize > maxWindowBytes) {
      throw new Error(`Zstd window size (${windowSize}B) exceeds limit (${maxWindowBytes}B)`);
    }
  }
  pos += dictIdFlag === 3 ? 4 : dictIdFlag;
  const fcsBytes = fcsFlag === 0 ? (singleSegment ? 1 : 0) : 1 << fcsFlag;
  if (pos + fcsBytes > compressed.byteLength) {
    throw new Error("Truncated Zstd frame content size");
  }
  let frameContentSize = 0n;
  for (let i = 0; i < fcsBytes; i++) {
    frameContentSize |= BigInt(compressed[pos + i]!) << BigInt(i * 8);
  }
  if (fcsFlag === 1) {
    frameContentSize += 256n;
  }
  if (fcsBytes > 0 && frameContentSize > BigInt(maxContentBytes)) {
    throw new Error(`Zstd frame content size (${frameContentSize}B) exceeds limit (${maxContentBytes}B)`);
  }
  if (singleSegment && frameContentSize > BigInt(maxWindowBytes)) {
    throw new Error(`Zstd single-segment window (${frameContentSize}B) exceeds limit (${maxWindowBytes}B)`);
  }
}

function isBlockedDeepLinkIpBrowser(rawHost: string): boolean {
  const h = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const [a, b] = h.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (h.includes(":")) {
    return h === "::" || h === "::1" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80") || h.startsWith("fec0") || h.startsWith("ff") || h.startsWith("::ffff:");
  }
  return false;
}

function isSafeDeepLinkTargetBrowser(target: string): boolean {
  if (!target || target.length > 2048) return false;
  for (let i = 0; i < target.length; i++) {
    const c = target.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f || c === 0x5c) return false;
  }
  const hasInstallRoute = (rawPath: string): boolean => {
    const p = rawPath.replace(/^\/+/, "").toLowerCase();
    const match = (route: string) =>
      p === route || p.startsWith(`${route}/`) || p.startsWith(`${route}?`) || p.startsWith(`${route}#`);
    return match("capp/install") || match("app/install");
  };
  if (target.startsWith("https://")) {
    try {
      const u = new URL(target);
      if (u.protocol !== "https:" || u.username || u.password || isBlockedDeepLinkIpBrowser(u.hostname)) {
        return false;
      }
      if (hasInstallRoute(u.pathname)) return false;
      return true;
    } catch {
      return false;
    }
  }
  let rest = "";
  if (target.startsWith("mezon://")) rest = target.slice("mezon://".length);
  else if (target.startsWith("mezon.ai://")) rest = target.slice("mezon.ai://".length);
  else return false;
  if (!rest || rest.includes("@")) return false;
  return !hasInstallRoute(rest);
}

function defaultZstdDecompressBrowser(compressed: Uint8Array, expectedBytes: number): Uint8Array {
  validateZstdFrameHeaderBrowser(compressed, 8 * 1024 * 1024, Math.min(expectedBytes, 4 * 1024 * 1024));
  const out = new Uint8Array(expectedBytes);
  let offset = 0;
  const dec = new Decompress((chunk) => {
    if (offset + chunk.byteLength > expectedBytes) {
      throw new Error(`Zstd zip-bomb: decompressed output exceeds declared size ${expectedBytes}`);
    }
    out.set(chunk, offset);
    offset += chunk.byteLength;
  });
  dec.push(compressed, true);
  if (offset !== expectedBytes) {
    throw new Error(`Zstd size mismatch: got ${offset}, expected ${expectedBytes}`);
  }
  return out;
}

function parseMzaStructureBrowser(bytes: Uint8Array) {
  if (bytes.byteLength < MZA_HEADER_SIZE + MZA_TRAILER_SIZE) {
    throw new Error("MZA archive too short");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== MZA_MAGIC) {
    throw new Error("Invalid MZA1 magic");
  }
  if (view.getUint16(4, true) !== 1) {
    throw new Error("Unsupported MZA version");
  }
  const manifestOffset = Number(view.getBigUint64(8, true));
  const tocOffset = Number(view.getBigUint64(16, true));
  const trailerOffset = bytes.byteLength - MZA_TRAILER_SIZE;
  if (manifestOffset !== MZA_HEADER_SIZE || tocOffset <= manifestOffset + 4 || tocOffset > trailerOffset) {
    throw new Error("Corrupt MZA header offsets");
  }
  const manifestLen = view.getUint32(manifestOffset, true);
  if (manifestOffset + 4 + manifestLen !== tocOffset) {
    throw new Error("Manifest length mismatch");
  }
  if (view.getUint32(trailerOffset, true) !== MZA_TRAILER_MAGIC) {
    throw new Error("Missing MZAS signature trailer");
  }

  let pos = tocOffset;
  if (pos + 4 > trailerOffset) throw new Error("Truncated MZA TOC");
  const entryCount = view.getUint32(pos, true);
  pos += 4;
  const dec = new TextDecoder("utf-8", { fatal: true });
  const entries: BrowserMzaEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < entryCount; i++) {
    if (pos + 2 > trailerOffset) throw new Error("Truncated MZA TOC entry");
    const plen = view.getUint16(pos, true);
    pos += 2;
    if (pos + plen + 49 > trailerOffset) throw new Error("Truncated MZA TOC entry body");
    const rawPath = dec.decode(bytes.subarray(pos, pos + plen));
    pos += plen;
    const path = canonicalizeBrowserPath(rawPath);
    if (seen.has(path)) throw new Error(`Duplicate TOC path: ${path}`);
    seen.add(path);
    const chunkOffset = Number(view.getBigUint64(pos, true));
    pos += 8;
    const compressedSize = view.getUint32(pos, true);
    pos += 4;
    const uncompressedSize = view.getUint32(pos, true);
    pos += 4;
    const codec = bytes[pos]!;
    pos += 1;
    if (codec !== 0 && codec !== 1) {
      throw new Error(`Unknown compression codec ${codec} for '${path}'`);
    }
    const sha256Hex = toHex(bytes.subarray(pos, pos + 32));
    pos += 32;
    entries.push({ path, chunkOffset, compressedSize, uncompressedSize, codec, sha256Hex });
  }
  const tocEndOffset = pos;
  const manifest = validateManifestBrowser(
    JSON.parse(dec.decode(bytes.subarray(manifestOffset + 4, tocOffset)))
  );
  const maxBundleBytes = (manifest.requested_tier === "elevated" ? 40 : 20) * 1024 * 1024;
  let totalUncompressed = 0;
  for (const e of entries) {
    if (
      e.chunkOffset < tocEndOffset ||
      e.chunkOffset > trailerOffset ||
      e.compressedSize > trailerOffset - e.chunkOffset
    ) {
      throw new Error(`Chunk out of bounds for '${e.path}'`);
    }
    if (e.uncompressedSize > 4 * 1024 * 1024) {
      throw new Error(`Asset '${e.path}' exceeds 4 MB limit`);
    }
    totalUncompressed += e.uncompressedSize;
  }
  if (totalUncompressed > maxBundleBytes) {
    throw new Error("Total uncompressed bundle size exceeds tier cap");
  }
  if (!entries.some((e) => e.path === manifest.entry)) {
    throw new Error(`Manifest entry '${manifest.entry}' missing from archive TOC`);
  }
  const devKeyIdHex = toHex(bytes.subarray(trailerOffset + 4, trailerOffset + 20));
  const devSig = bytes.subarray(trailerOffset + 20, trailerOffset + 84);
  const regKeyIdHex = toHex(bytes.subarray(trailerOffset + 84, trailerOffset + 100));
  const regSig = bytes.subarray(trailerOffset + 100, trailerOffset + 164);
  const signedDigest = bytes.subarray(trailerOffset + 164, trailerOffset + 196);
  const signedDigestHex = toHex(signedDigest);
  return {
    manifest,
    entries,
    tocEndOffset,
    devKeyIdHex,
    devSig,
    regKeyIdHex,
    regSig,
    signedDigest,
    signedDigestHex,
  };
}

export async function openMzaBrowser(
  bytes: Uint8Array,
  opts: OpenMzaBrowserOptions = {},
  zstdDecompress: (compressed: Uint8Array, maxBytes: number) => Uint8Array = defaultZstdDecompressBrowser
): Promise<BrowserMzaBundle> {
  const parsed = parseMzaStructureBrowser(bytes);
  const hashBuf = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new Uint8Array(bytes.subarray(0, parsed.tocEndOffset))
  );
  const actualDigest = new Uint8Array(hashBuf);
  if (toHex(actualDigest) !== parsed.signedDigestHex) {
    throw new Error("MZA signed header/TOC digest mismatch");
  }

  const requireDev = opts.requireDeveloperSig ?? true;
  const requireReg = opts.requireRegistrySig ?? true;
  if (requireDev) {
    const devPub = opts.trustedDeveloperKeys?.get(parsed.devKeyIdHex);
    if (!devPub || !(await verifyEd25519Browser(actualDigest, parsed.devSig, devPub))) {
      throw new Error(`Developer Ed25519 signature verification failed (keyId=${parsed.devKeyIdHex})`);
    }
  }
  if (requireReg) {
    const regPub = opts.trustedRegistryKeys?.get(parsed.regKeyIdHex);
    if (!regPub || !(await verifyEd25519Browser(actualDigest, parsed.regSig, regPub))) {
      throw new Error(`Registry Ed25519 countersignature verification failed (keyId=${parsed.regKeyIdHex})`);
    }
  }

  const byPath = new Map(parsed.entries.map((e) => [e.path, e]));
  const verifiedFiles = new Map<string, Uint8Array>();

  for (const entry of parsed.entries) {
    const slice = bytes.subarray(entry.chunkOffset, entry.chunkOffset + entry.compressedSize);
    let out: Uint8Array;
    if (entry.codec === 0) {
      if (slice.byteLength !== entry.uncompressedSize) {
        throw new Error(`Size mismatch for ${entry.path}`);
      }
      out = new Uint8Array(slice);
    } else {
      out = zstdDecompress(slice, entry.uncompressedSize);
      if (out.byteLength !== entry.uncompressedSize) {
        throw new Error(`Zip-bomb / size mismatch for ${entry.path}`);
      }
    }
    const fileDigest = await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(out));
    if (toHex(new Uint8Array(fileDigest)) !== entry.sha256Hex) {
      throw new Error(`Chunk SHA-256 mismatch for '${entry.path}'`);
    }
    verifiedFiles.set(entry.path, out);
  }

  const readFile = (rawPath: string): Uint8Array => {
    const path = canonicalizeBrowserPath(rawPath);
    const hit = verifiedFiles.get(path);
    if (!hit) throw new Error(`Missing bundle entry: ${path}`);
    return new Uint8Array(hit);
  };

  return {
    manifest: parsed.manifest,
    entries: parsed.entries,
    tocEndOffset: parsed.tocEndOffset,
    signedDigestHex: parsed.signedDigestHex,
    hasFile: (p: string) => byPath.has(canonicalizeBrowserPath(p)),
    readFile,
    readText: (p: string) => new TextDecoder("utf-8", { fatal: true }).decode(readFile(p)),
  };
}

/** @internal Test-only synchronous archive reader; verifies SHA-256 digest & chunk hashes (no Ed25519 signature check). */
export function parseMzaBrowser(
  bytes: Uint8Array,
  zstdDecompress: (compressed: Uint8Array, maxBytes: number) => Uint8Array = defaultZstdDecompressBrowser
): BrowserMzaBundle {
  const parsed = parseMzaStructureBrowser(bytes);
  const actualDigestHex = toHex(sha256BytesSync(bytes.subarray(0, parsed.tocEndOffset)));
  if (actualDigestHex !== parsed.signedDigestHex) {
    throw new Error("MZA signed header/TOC digest mismatch");
  }
  const byPath = new Map(parsed.entries.map((e) => [e.path, e]));

  const readFile = (rawPath: string): Uint8Array => {
    const path = canonicalizeBrowserPath(rawPath);
    const entry = byPath.get(path);
    if (!entry) throw new Error(`Missing bundle entry: ${path}`);
    const slice = bytes.subarray(entry.chunkOffset, entry.chunkOffset + entry.compressedSize);
    let out: Uint8Array;
    if (entry.codec === 0) {
      if (slice.byteLength !== entry.uncompressedSize) {
        throw new Error(`Size mismatch for ${path}`);
      }
      out = new Uint8Array(slice);
    } else {
      validateZstdFrameHeaderBrowser(slice, 8 * 1024 * 1024, Math.min(entry.uncompressedSize, 4 * 1024 * 1024));
      out = zstdDecompress(slice, entry.uncompressedSize);
      if (out.byteLength !== entry.uncompressedSize) {
        throw new Error(`Zip-bomb / size mismatch for ${path}`);
      }
    }
    if (toHex(sha256BytesSync(out)) !== entry.sha256Hex) {
      throw new Error(`Chunk SHA-256 mismatch for '${path}'`);
    }
    return out;
  };

  return {
    manifest: parsed.manifest,
    entries: parsed.entries,
    tocEndOffset: parsed.tocEndOffset,
    signedDigestHex: parsed.signedDigestHex,
    hasFile: (p: string) => byPath.has(canonicalizeBrowserPath(p)),
    readFile,
    readText: (p: string) => new TextDecoder("utf-8", { fatal: true }).decode(readFile(p)),
  };
}

export interface BrowserVoiceRoomDelegate {
  join(opts: { roomKey: string; audio: boolean; video: boolean }): Promise<VoiceSessionSnapshot> | VoiceSessionSnapshot;
  leave(): Promise<VoiceSessionSnapshot> | VoiceSessionSnapshot;
  setMicrophoneEnabled(enabled: boolean): Promise<VoiceSessionSnapshot> | VoiceSessionSnapshot;
  setCameraEnabled(enabled: boolean): Promise<VoiceSessionSnapshot> | VoiceSessionSnapshot;
  setScreenShareEnabled(enabled: boolean): Promise<VoiceSessionSnapshot> | VoiceSessionSnapshot;
}

async function sha256HexBrowser(text: string): Promise<string> {
  const bytes = browserUtf8Encoder.encode(text);
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", new Uint8Array(bytes));
    return toHex(new Uint8Array(digest));
  }
  return toHex(sha256BytesSync(bytes));
}

export interface BrowserCapabilityDelegates {
  platform?: "web" | "desktop" | "android" | "ios";
  getAuthToken?: (audience: string) => Promise<string>;
  getHostSession?: (opts: { forceRefresh: boolean }) => Promise<string | HostSessionAssertion>;
  netFetch?: (url: string, init: Record<string, unknown>) => Promise<{ status: number; headers: Record<string, string>; body: string }>;
  postChatCard?: (card: Record<string, unknown>, gestureToken: string) => Promise<void>;
  onPickMedia?: (req: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
  resolveMediaToken?: (token: string) => string | null;
  voiceRoom?: BrowserVoiceRoomDelegate;
  resolveRemoteVideoStream?: (trackId: string, quality: VideoQualityName) => unknown | null;
  onAttachRemoteVideo?: (videoEl: HTMLVideoElement, binding: RemoteVideoAttachBinding) => void;
  wasmRunner?: { invoke(fnName: string, input: Uint8Array): Promise<Uint8Array> | Uint8Array };
  initialPermissions?: Partial<Record<"camera" | "audio" | "wallet.send_token", { status: "granted" | "denied"; mode?: "once" | "always" }>>;
  onRequestPermission?: (req: { scope: "camera" | "audio" | "wallet.send_token"; reason?: string }) => Promise<{ granted: boolean; mode?: "once" | "always" }> | { granted: boolean; mode?: "once" | "always" };
  onConfirmWalletTransfer?: (req: { recipientId: string; amount: string; token: string; purpose: string; memo?: string; idempotencyKey: string }) => Promise<{ approved: boolean; transactionId?: string; txHash?: string }> | { approved: boolean; transactionId?: string; txHash?: string };
  onLog?: (entry: Record<string, unknown>) => void;
}

export class BrowserCappHost {
  public readonly renderer: ShadowDomRenderer;
  private readonly kvMap = new Map<string, string>();
  private kvBytes = 0;
  private readonly kvQuotaBytes: number;
  private readonly gestures = new Map<bigint, number>();
  private readonly chatTimestamps: number[] = [];
  private readonly audioMeterSubscriptions = new Map<number, number>();
  private readonly remoteVideoSubscriptions = new Map<number, number>();
  private readonly voiceSessionSubscriptions = new Map<number, number>();
  private remoteVideoSnapshot: RemoteVideoTracksSnapshot = { callActive: false, tracks: [] };
  private voiceSessionSnapshot: VoiceSessionSnapshot = { ...EMPTY_VOICE_SESSION_SNAPSHOT, participants: [] };
  private readonly wasmRunner?: { invoke(fnName: string, input: Uint8Array): Promise<Uint8Array> | Uint8Array };
  private readonly permissionGrants = new Map<string, { status: "granted" | "denied"; mode: "once" | "always" | "denied" }>();
  private readonly walletReceipts = new Map<string, { fingerprint: string; receipt: Record<string, unknown> }>();
  private readonly inFlightWalletTransfers = new Map<string, { fingerprint: string; promise: Promise<Record<string, unknown>> }>();

  private isPermissionDeclared(scope: "camera" | "audio" | "wallet.send_token"): boolean {
    const caps = this.manifest.capabilities;
    if (scope === "camera") return Boolean(caps.camera || caps.sfu_voice_room);
    if (scope === "audio") return Boolean(caps.audio || caps.sfu_audio_meter || caps.sfu_voice_room);
    if (scope === "wallet.send_token") return Boolean(caps.wallet_send_token);
    return false;
  }

  getPermissionStatus(scope: "camera" | "audio" | "wallet.send_token"): "undeclared" | "prompt" | "granted" | "denied" {
    if (!this.isPermissionDeclared(scope)) return "undeclared";
    return this.permissionGrants.get(scope)?.status ?? "prompt";
  }

  setPermissionGrant(scope: "camera" | "audio" | "wallet.send_token", status: "granted" | "denied", mode?: "once" | "always"): void {
    if (!this.isPermissionDeclared(scope)) {
      throw new Error(`Permission scope '${scope}' is not declared in manifest`);
    }
    this.permissionGrants.set(scope, {
      status,
      mode: status === "denied" ? "denied" : (mode === "always" ? "always" : "once"),
    });
  }

  revokePermission(scope: "camera" | "audio" | "wallet.send_token"): void {
    this.permissionGrants.delete(scope);
  }

  private consumeIfOnce(scope: "camera" | "audio" | "wallet.send_token"): void {
    const entry = this.permissionGrants.get(scope);
    if (entry?.status === "granted" && entry.mode === "once") {
      this.permissionGrants.delete(scope);
    }
  }

  private async ensureMediaPermission(
    scope: "camera" | "audio",
    reason: string,
    failClosedWithoutPrompt: boolean
  ): Promise<void> {
    const status = this.getPermissionStatus(scope);
    if (status === "undeclared") {
      throw Object.assign(new Error(`${scope} capability is not declared in manifest`), {
        statusCode: CapStatus.PERMISSION_DENIED,
      });
    }
    if (status === "denied") {
      throw Object.assign(new Error(`${scope} permission denied by user`), {
        statusCode: CapStatus.PERMISSION_DENIED,
      });
    }
    if (status === "prompt") {
      if (!this.delegates.onRequestPermission) {
        if (failClosedWithoutPrompt) {
          throw Object.assign(new Error(`${scope} permission not granted`), {
            statusCode: CapStatus.PERMISSION_DENIED,
          });
        }
        return;
      }
      const decision = await this.delegates.onRequestPermission({ scope, reason });
      if (!decision.granted) {
        this.setPermissionGrant(scope, "denied");
        throw Object.assign(new Error(`${scope} permission denied by user`), {
          statusCode: CapStatus.PERMISSION_DENIED,
        });
      }
      this.setPermissionGrant(scope, "granted", decision.mode === "always" ? "always" : "once");
    }
    this.consumeIfOnce(scope);
  }

  private pruneExpiredGestures(now = Date.now()): void {
    for (const [tok, ts] of this.gestures.entries()) {
      if (now - ts > 5_000) this.gestures.delete(tok);
    }
  }

  private consumeGestureToken(token: bigint): boolean {
    const now = Date.now();
    this.pruneExpiredGestures(now);
    const issuedAt = this.gestures.get(token);
    this.gestures.delete(token);
    return token !== 0n && issuedAt !== undefined && now - issuedAt <= 5_000;
  }

  constructor(
    container: HTMLElement,
    private readonly manifest: CappManifest,
    private readonly sendToSandbox: (bytes: Uint8Array) => void,
    private readonly delegates: BrowserCapabilityDelegates & {
      replyInteraction?: (payload: Record<string, unknown>, gestureToken: string) => Promise<void>;
      openDeepLink?: (target: string) => Promise<void> | void;
    } = {},
    bundleReader?: MzaReader
  ) {
    const tierMaxMb = manifest.requested_tier === "elevated" ? 32 : 16;
    const clampedMb = Math.min(manifest.capabilities.kv_local_quota_mb, tierMaxMb);
    this.kvQuotaBytes = Math.max(0, Math.floor(clampedMb * 1024 * 1024));

    const videoTileCapEnabled = Boolean(manifest.capabilities.sfu_remote_video || manifest.capabilities.sfu_voice_room);
    const tierLimits = manifest.requested_tier === "elevated" ? ELEVATED_LIMITS : STANDARD_LIMITS;
    const limits: WireLimits = {
      ...tierLimits,
      maxVideoTiles: videoTileCapEnabled ? tierLimits.maxVideoTiles : 0,
    };

    this.renderer = new ShadowDomRenderer(container, {
      sendControlMessage: (b) => this.sendToSandbox(b),
      mintGestureToken: () => {
        this.pruneExpiredGestures();
        let tok: bigint;
        if (globalThis.crypto?.getRandomValues) {
          const w = globalThis.crypto.getRandomValues(new Uint32Array(2));
          tok = ((BigInt(w[1]!) << 32n) | BigInt(w[0]!)) || 1n;
        } else {
          tok = BigInt(Math.floor(Math.random() * 0x7fffffff) + 1);
        }
        this.gestures.set(tok, Date.now());
        return tok;
      },
      bundleReader,
      imageProxyAllowlist: manifest.capabilities.image_proxy_allowlist,
      resolveMediaToken: delegates.resolveMediaToken,
      limits,
      sfuRemoteVideoEnabled: videoTileCapEnabled,
      resolveRemoteVideoStream: delegates.resolveRemoteVideoStream,
      onAttachRemoteVideo: delegates.onAttachRemoteVideo,
    });
    if (delegates.initialPermissions) {
      for (const [scope, entry] of Object.entries(delegates.initialPermissions) as Array<
        ["camera" | "audio" | "wallet.send_token", { status: "granted" | "denied"; mode?: "once" | "always" } | undefined]
      >) {
        if (!entry || (scope !== "camera" && scope !== "audio" && scope !== "wallet.send_token")) continue;
        if (!this.isPermissionDeclared(scope)) continue;
        this.permissionGrants.set(scope, {
          status: entry.status,
          mode: entry.status === "denied" ? "denied" : (entry.mode === "always" ? "always" : "once"),
        });
      }
    }
    if (videoTileCapEnabled) {
      this.renderer.setAuthorizedRemoteVideoTracks([]);
    }
    if (delegates.wasmRunner) {
      this.wasmRunner = delegates.wasmRunner;
    } else if (manifest.integrity?.wasm_compute && bundleReader) {
      const wasmPath = manifest.integrity.wasm_compute;
      this.wasmRunner = new CoreWasmComputeRunner({
        loadBytes: () => bundleReader.readFile(wasmPath),
      });
    }
  }

  applyCommit(bytes: Uint8Array): void {
    this.renderer.applyCommit(bytes);
  }

  getRemoteVideoTracks(): RemoteVideoTracksSnapshot {
    return {
      callActive: this.remoteVideoSnapshot.callActive,
      tracks: this.remoteVideoSnapshot.tracks.map((t) => ({ ...t })),
    };
  }

  setRemoteVideoTracks(snapshot: RemoteVideoTracksSnapshot): void {
    this.remoteVideoSnapshot = {
      callActive: snapshot.callActive,
      tracks: snapshot.tracks.map((t) => ({ ...t })),
    };
    const enabled = Boolean(this.manifest.capabilities.sfu_remote_video || this.manifest.capabilities.sfu_voice_room);
    const authorizedIds = this.remoteVideoSnapshot.tracks
      .filter((t) => isRemoteVideoTrackAuthorized(this.remoteVideoSnapshot, t.trackId, enabled))
      .map((t) => t.trackId);
    this.renderer.setAuthorizedRemoteVideoTracks(authorizedIds);

    const payload = JSON.stringify(this.remoteVideoSnapshot);
    for (const [reqId, seq] of this.remoteVideoSubscriptions.entries()) {
      this.sendToSandbox(
        encodeControlMessage({
          type: ControlMsgType.CAP_STREAM_CHUNK,
          reqId,
          seq,
          isFinal: false,
          payload,
        })
      );
      this.remoteVideoSubscriptions.set(reqId, seq + 1);
    }
  }

  getVoiceSession(): VoiceSessionSnapshot {
    return {
      ...this.voiceSessionSnapshot,
      participants: this.voiceSessionSnapshot.participants.map((p) => ({ ...p })),
    };
  }

  setVoiceSession(snapshot: VoiceSessionSnapshot): void {
    this.voiceSessionSnapshot = {
      ...snapshot,
      participants: snapshot.participants.map((p) => ({ ...p })),
    };
    const payload = JSON.stringify(this.voiceSessionSnapshot);
    for (const [reqId, seq] of this.voiceSessionSubscriptions.entries()) {
      this.sendToSandbox(
        encodeControlMessage({
          type: ControlMsgType.CAP_STREAM_CHUNK,
          reqId,
          seq,
          isFinal: false,
          payload,
        })
      );
      this.voiceSessionSubscriptions.set(reqId, seq + 1);
    }
  }

  async handleCapCallBytes(bytes: Uint8Array): Promise<void> {
    const msg = decodeControlMessage(bytes);
    if (msg.type === ControlMsgType.CAP_CANCEL) {
      this.audioMeterSubscriptions.delete(msg.reqId);
      this.remoteVideoSubscriptions.delete(msg.reqId);
      this.voiceSessionSubscriptions.delete(msg.reqId);
      return;
    }
    if (msg.type !== ControlMsgType.CAP_CALL) return;

    let payload: Record<string, unknown> = {};
    try {
      payload = msg.payload ? (JSON.parse(msg.payload) as Record<string, unknown>) : {};
    } catch {
      this.sendToSandbox(
        encodeControlMessage({
          type: ControlMsgType.CAP_RESULT,
          reqId: msg.reqId,
          status: CapStatus.INVALID_ARGS,
          payload: JSON.stringify({ error: "Invalid JSON payload" }),
        })
      );
      return;
    }

    try {
      let result: unknown = null;
      switch (msg.capId) {
        case CapId.KV: {
          const key = String(payload.key ?? "");
          const keyBytes = browserUtf8Encoder.encode(key).byteLength;
          if (msg.methodId === 1) result = this.kvMap.get(key) ?? null;
          else if (msg.methodId === 2) {
            if (!key || keyBytes > 4096) {
              throw Object.assign(new Error("KV key length must be 1..4096 UTF-8 bytes"), {
                statusCode: CapStatus.INVALID_ARGS,
              });
            }
            const val = String(payload.value ?? "");
            const valBytes = browserUtf8Encoder.encode(val).byteLength;
            const entryBytes = keyBytes + valBytes;
            const prevVal = this.kvMap.get(key);
            const prevBytes = prevVal !== undefined ? keyBytes + browserUtf8Encoder.encode(prevVal).byteLength : 0;
            const nextBytes = this.kvBytes - prevBytes + entryBytes;
            if (nextBytes > this.kvQuotaBytes) {
              throw Object.assign(new Error("KV quota exceeded"), { statusCode: CapStatus.QUOTA_EXCEEDED });
            }
            this.kvMap.set(key, val);
            this.kvBytes = nextBytes;
            result = true;
          } else if (msg.methodId === 3) {
            const prevVal = this.kvMap.get(key);
            if (prevVal !== undefined) {
              this.kvMap.delete(key);
              this.kvBytes -= keyBytes + browserUtf8Encoder.encode(prevVal).byteLength;
            }
            result = true;
          } else if (msg.methodId === 4) {
            const prefix = typeof payload.prefix === "string" ? payload.prefix : undefined;
            result = Array.from(this.kvMap.keys()).filter((k) => !prefix || k.startsWith(prefix));
          } else if (msg.methodId === 5) {
            result = this.kvBytes;
          }
          break;
        }
        case CapId.AUTH: {
          if (this.manifest.capabilities.auth_audiences.length === 0) {
            throw Object.assign(new Error("auth_audiences is empty in manifest"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (msg.methodId === 2) {
            if (!this.delegates.getHostSession) {
              throw Object.assign(new Error("Host session auth delegate unavailable"), {
                statusCode: CapStatus.HOST_ERROR,
              });
            }
            const raw = await this.delegates.getHostSession({
              forceRefresh: Boolean(payload.forceRefresh),
            });
            result = typeof raw === "string" ? buildHostSessionAssertion(raw) : raw;
            break;
          }
          const aud = String(payload.audience ?? "");
          if (!this.manifest.capabilities.auth_audiences.includes(aud)) {
            throw Object.assign(new Error(`Audience not allowlisted: ${aud}`), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (this.delegates.getAuthToken) {
            result = await this.delegates.getAuthToken(aud);
            break;
          }
          throw Object.assign(new Error("Auth JWT token delegate unavailable"), {
            statusCode: CapStatus.HOST_ERROR,
          });
        }
        case CapId.NET: {
          const rawUrl = String(payload.url ?? "");
          const u = new URL(rawUrl);
          if (u.protocol !== "https:" || !this.manifest.capabilities.network_allowlist.includes(u.origin)) {
            throw Object.assign(new Error(`Origin not allowlisted: ${u.origin}`), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (!this.delegates.netFetch) {
            throw Object.assign(new Error("Network proxy delegate unavailable"), {
              statusCode: CapStatus.HOST_ERROR,
            });
          }
          result = await this.delegates.netFetch(rawUrl, (payload.init as Record<string, unknown>) ?? {});
          break;
        }
        case CapId.CHAT: {
          if (msg.methodId === 1) {
            result = this.manifest.capabilities.chat_card_post;
            break;
          }
          if (msg.methodId === 4) {
            if (!this.consumeGestureToken(msg.userGestureToken)) {
              throw Object.assign(new Error("Valid user_gesture_token required for openDeepLink"), {
                statusCode: CapStatus.GESTURE_REQUIRED,
              });
            }
            const now = Date.now();
            while (this.chatTimestamps.length > 0 && now - this.chatTimestamps[0]! > 10_000) {
              this.chatTimestamps.shift();
            }
            if (this.chatTimestamps.length >= 5) {
              throw Object.assign(new Error("Chat rate limit exceeded"), {
                statusCode: CapStatus.RATE_LIMITED,
              });
            }
            this.chatTimestamps.push(now);
            const target = typeof payload.target === "string" ? payload.target.trim() : "";
            if (!isSafeDeepLinkTargetBrowser(target)) {
              throw Object.assign(new Error("Invalid or disallowed deep link target"), {
                statusCode: CapStatus.INVALID_ARGS,
              });
            }
            await this.delegates.openDeepLink?.(target);
            result = { ok: true, target };
            break;
          }
          if (!this.manifest.capabilities.chat_card_post) {
            throw Object.assign(new Error("chat_card_post disabled"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (!this.consumeGestureToken(msg.userGestureToken)) {
            throw Object.assign(new Error("Valid user_gesture_token required"), {
              statusCode: CapStatus.GESTURE_REQUIRED,
            });
          }
          if (msg.methodId === 2) {
            await this.delegates.postChatCard?.(
              (payload.card as Record<string, unknown>) ?? payload,
              `0x${msg.userGestureToken.toString(16)}`
            );
            result = { ok: true };
            break;
          }
          if (msg.methodId === 3) {
            const replyCb = this.delegates.replyInteraction ?? this.delegates.postChatCard;
            await replyCb?.(
              (payload.payload as Record<string, unknown>) ?? payload,
              `0x${msg.userGestureToken.toString(16)}`
            );
            result = { ok: true };
            break;
          }
          throw Object.assign(new Error(`Unsupported CHAT method ${msg.methodId}`), {
            statusCode: CapStatus.INVALID_ARGS,
          });
        }
        case CapId.MEDIA: {
          if (msg.methodId === 1) {
            if (!this.manifest.capabilities.sfu_audio_meter) {
              throw Object.assign(new Error("sfu_audio_meter disabled in manifest"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            await this.ensureMediaPermission("audio", "Monitor microphone audio levels", false);
            this.audioMeterSubscriptions.set(msg.reqId, 1);
            result = { subscribed: true };
            break;
          }
          if (msg.methodId === 2) {
            if (!this.consumeGestureToken(msg.userGestureToken)) {
              throw Object.assign(new Error("Valid user_gesture_token required for media picker"), {
                statusCode: CapStatus.GESTURE_REQUIRED,
              });
            }
            if (payload.source === "camera") {
              await this.ensureMediaPermission(
                "camera",
                typeof payload.reason === "string" ? payload.reason : "Capture a photo with your camera",
                true
              );
            }
            result = this.delegates.onPickMedia
              ? await this.delegates.onPickMedia(payload)
              : {
                  assetToken: `media_${Date.now()}`,
                  mimeType: "image/png",
                  width: 512,
                  height: 512,
                  byteSize: 1024,
                };
            break;
          }
          if (msg.methodId === 3) {
            if (!this.manifest.capabilities.sfu_remote_video && !this.manifest.capabilities.sfu_voice_room) {
              throw Object.assign(new Error("sfu_remote_video disabled in manifest"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            result = this.remoteVideoSnapshot;
            break;
          }
          if (msg.methodId === 4) {
            if (!this.manifest.capabilities.sfu_remote_video && !this.manifest.capabilities.sfu_voice_room) {
              throw Object.assign(new Error("sfu_remote_video disabled in manifest"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            this.remoteVideoSubscriptions.set(msg.reqId, 2);
            result = { subscribed: true, snapshot: this.remoteVideoSnapshot };
            break;
          }
          if (msg.methodId >= 5 && msg.methodId <= 11) {
            if (!this.manifest.capabilities.sfu_voice_room) {
              throw Object.assign(new Error("sfu_voice_room disabled in manifest"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            const consumeGesture = () => {
              if (!this.consumeGestureToken(msg.userGestureToken)) {
                throw Object.assign(new Error("Valid user_gesture_token required for voice room"), {
                  statusCode: CapStatus.GESTURE_REQUIRED,
                });
              }
            };
            if (msg.methodId === 5) {
              consumeGesture();
              let roomKey: string;
              try {
                roomKey = normalizeVoiceRoomKey(String(payload.roomKey ?? ""));
              } catch (err) {
                throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
                  statusCode: CapStatus.INVALID_ARGS,
                });
              }
              const audio = payload.audio !== false;
              const video = Boolean(payload.video);
              const failClosed = Boolean(this.delegates.voiceRoom);
              if (audio) {
                await this.ensureMediaPermission("audio", "Join voice room with microphone audio", failClosed);
              }
              if (video) {
                await this.ensureMediaPermission("camera", "Join voice room with camera video", failClosed);
              }
              const next = this.delegates.voiceRoom
                ? await this.delegates.voiceRoom.join({ roomKey, audio, video })
                : {
                    state: "connected" as const,
                    roomKey,
                    localMicEnabled: audio,
                    localCameraEnabled: video,
                    localScreenEnabled: false,
                    participants: this.voiceSessionSnapshot.participants,
                  };
              this.setVoiceSession(next);
              result = this.getVoiceSession();
              break;
            }
            if (msg.methodId === 6) {
              const next = this.delegates.voiceRoom
                ? await this.delegates.voiceRoom.leave()
                : { ...EMPTY_VOICE_SESSION_SNAPSHOT, participants: [] };
              this.setVoiceSession(next);
              result = this.getVoiceSession();
              break;
            }
            if (msg.methodId === 7 || msg.methodId === 8 || msg.methodId === 9) {
              if (typeof payload.enabled !== "boolean") {
                throw Object.assign(new Error("enabled boolean required"), {
                  statusCode: CapStatus.INVALID_ARGS,
                });
              }
              const enabled = payload.enabled;
              if (enabled) consumeGesture();
              if (this.voiceSessionSnapshot.state !== "connected" && enabled) {
                throw Object.assign(new Error("Must join private voice room first"), {
                  statusCode: CapStatus.INVALID_ARGS,
                });
              }
              const failClosed = Boolean(this.delegates.voiceRoom);
              if (enabled && msg.methodId === 7) {
                await this.ensureMediaPermission("audio", "Enable microphone in voice room", failClosed);
              } else if (enabled && msg.methodId === 8) {
                await this.ensureMediaPermission("camera", "Enable camera in voice room", failClosed);
              }
              let next: VoiceSessionSnapshot;
              if (this.delegates.voiceRoom) {
                next =
                  msg.methodId === 7
                    ? await this.delegates.voiceRoom.setMicrophoneEnabled(enabled)
                    : msg.methodId === 8
                      ? await this.delegates.voiceRoom.setCameraEnabled(enabled)
                      : await this.delegates.voiceRoom.setScreenShareEnabled(enabled);
              } else {
                next = {
                  ...this.voiceSessionSnapshot,
                  localMicEnabled: msg.methodId === 7 ? enabled : this.voiceSessionSnapshot.localMicEnabled,
                  localCameraEnabled: msg.methodId === 8 ? enabled : this.voiceSessionSnapshot.localCameraEnabled,
                  localScreenEnabled: msg.methodId === 9 ? enabled : this.voiceSessionSnapshot.localScreenEnabled,
                };
              }
              this.setVoiceSession(next);
              result = this.getVoiceSession();
              break;
            }
            if (msg.methodId === 10) {
              this.voiceSessionSubscriptions.set(msg.reqId, 2);
              result = { subscribed: true, snapshot: this.getVoiceSession() };
              break;
            }
            result = this.getVoiceSession();
            break;
          }
          throw Object.assign(new Error(`Unsupported MEDIA method ${msg.methodId}`), {
            statusCode: CapStatus.INVALID_ARGS,
          });
        }
        case CapId.COMPUTE: {
          if (!this.manifest.integrity?.wasm_compute || !this.wasmRunner) {
            throw Object.assign(new Error("wasm_compute module not configured on host"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          const fnName = String(payload.fnName ?? "");
          const inputB64 = String(payload.inputBase64 ?? "");
          if (!fnName) {
            throw Object.assign(new Error("compute fnName required"), {
              statusCode: CapStatus.INVALID_ARGS,
            });
          }
          const rawBin = atob(inputB64);
          const inputBytes = new Uint8Array(rawBin.length);
          for (let i = 0; i < rawBin.length; i++) inputBytes[i] = rawBin.charCodeAt(i);
          const outBytes = await this.wasmRunner.invoke(fnName, inputBytes);
          let outBin = "";
          for (let i = 0; i < outBytes.byteLength; i++) outBin += String.fromCharCode(outBytes[i]!);
          result = { outputBase64: btoa(outBin) };
          break;
        }
        case CapId.LOG:
          this.delegates.onLog?.(payload);
          return;
        case CapId.PERMISSIONS: {
          const validScopes = new Set(["camera", "audio", "wallet.send_token"]);
          if (msg.methodId === 1) {
            const scopes = Array.isArray(payload.scopes)
              ? payload.scopes.map(String)
              : ["camera", "audio", "wallet.send_token"];
            const grants: Record<string, string> = {};
            for (const s of scopes) {
              if (!validScopes.has(s)) {
                throw Object.assign(new Error(`Unknown permission scope: ${s}`), { statusCode: CapStatus.INVALID_ARGS });
              }
              grants[s] = this.getPermissionStatus(s as "camera" | "audio" | "wallet.send_token");
            }
            result = { grants };
            break;
          }
          if (msg.methodId === 2) {
            const scope = String(payload.scope ?? "") as "camera" | "audio" | "wallet.send_token";
            if (!validScopes.has(scope)) {
              throw Object.assign(new Error(`Unknown permission scope: ${scope}`), { statusCode: CapStatus.INVALID_ARGS });
            }
            if (!this.isPermissionDeclared(scope)) {
              throw Object.assign(new Error(`Permission scope '${scope}' not declared in manifest`), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            if (!this.consumeGestureToken(msg.userGestureToken)) {
              throw Object.assign(new Error("Valid user_gesture_token required to request permission"), {
                statusCode: CapStatus.GESTURE_REQUIRED,
              });
            }
            const existing = this.permissionGrants.get(scope);
            if (existing?.status === "granted") {
              result = { scope, status: "granted", mode: existing.mode };
              break;
            }
            if (!this.delegates.onRequestPermission) {
              throw Object.assign(new Error("Host permission prompt UI is required"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            const decision = await this.delegates.onRequestPermission({
              scope,
              reason: typeof payload.reason === "string" ? payload.reason.slice(0, 256) : undefined,
            });
            if (decision.granted) {
              const mode = decision.mode === "always" ? "always" : "once";
              this.setPermissionGrant(scope, "granted", mode);
              result = { scope, status: "granted", mode };
            } else {
              this.setPermissionGrant(scope, "denied");
              result = { scope, status: "denied", mode: "denied" };
            }
            break;
          }
          if (msg.methodId === 3) {
            const scope = String(payload.scope ?? "") as "camera" | "audio" | "wallet.send_token";
            if (!validScopes.has(scope)) {
              throw Object.assign(new Error(`Unknown permission scope: ${scope}`), { statusCode: CapStatus.INVALID_ARGS });
            }
            if (!this.isPermissionDeclared(scope)) {
              throw Object.assign(new Error(`Permission scope '${scope}' not declared in manifest`), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            this.revokePermission(scope);
            result = { scope, status: "prompt" };
            break;
          }
          throw Object.assign(new Error(`Unsupported PERMISSIONS method ${msg.methodId}`), {
            statusCode: CapStatus.INVALID_ARGS,
          });
        }
        case CapId.WALLET: {
          const permStatus = this.getPermissionStatus("wallet.send_token");
          if (msg.methodId === 1) {
            const enabled = Boolean(this.manifest.capabilities.wallet_send_token);
            result = { enabled, sendToken: enabled, permission: permStatus };
            break;
          }
          if (msg.methodId !== 2) {
            throw Object.assign(new Error(`Unsupported WALLET method ${msg.methodId}`), {
              statusCode: CapStatus.INVALID_ARGS,
            });
          }
          if (!this.manifest.capabilities.wallet_send_token) {
            throw Object.assign(new Error("wallet_send_token disabled in manifest"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (!this.consumeGestureToken(msg.userGestureToken)) {
            throw Object.assign(new Error("Valid user_gesture_token required for wallet transfer"), {
              statusCode: CapStatus.GESTURE_REQUIRED,
            });
          }
          const recipientId = String(payload.recipientId ?? "").trim();
          const amount =
            typeof payload.amount === "number" && Number.isSafeInteger(payload.amount) && payload.amount > 0
              ? String(payload.amount)
              : typeof payload.amount === "string"
                ? payload.amount.trim()
                : "";
          const token = String(payload.token ?? "MEZON").trim().toUpperCase();
          const purpose = String(payload.purpose ?? "p2p").trim();
          const memo = typeof payload.memo === "string" && payload.memo.length > 0 ? payload.memo : undefined;
          const idempotencyKey = String(payload.idempotencyKey ?? "").trim();
          if (
            !recipientId ||
            recipientId.length > 128 ||
            /[\x00-\x1f\x7f]/.test(recipientId) ||
            !/^[1-9][0-9]{0,17}$/.test(amount) ||
            !/^[A-Z0-9_-]{2,16}$/.test(token) ||
            !["p2p", "tip", "physical_good", "digital_good"].includes(purpose) ||
            (memo !== undefined && memo.length > 256) ||
            !idempotencyKey ||
            idempotencyKey.length > 128
          ) {
            throw Object.assign(new Error("Invalid wallet transfer parameters"), {
              statusCode: CapStatus.INVALID_ARGS,
            });
          }
          const platform = this.delegates.platform ?? "web";
          if ((platform === "ios" || platform === "android") && purpose === "digital_good") {
            throw Object.assign(
              new Error(`Platform '${platform}' requires store billing for digital_good purchases`),
              { statusCode: CapStatus.PERMISSION_DENIED }
            );
          }
          const fingerprint = `${recipientId}|${amount}|${token}|${purpose}|${memo ?? ""}`;
          const cached = this.walletReceipts.get(idempotencyKey);
          if (cached) {
            if (cached.fingerprint !== fingerprint) {
              throw Object.assign(new Error("Idempotency key reused with mismatched wallet transfer parameters"), {
                statusCode: CapStatus.INVALID_ARGS,
              });
            }
            result = cached.receipt;
            break;
          }
          const inFlight = this.inFlightWalletTransfers.get(idempotencyKey);
          if (inFlight) {
            if (inFlight.fingerprint !== fingerprint) {
              throw Object.assign(new Error("Idempotency key reused concurrently with mismatched wallet parameters"), {
                statusCode: CapStatus.INVALID_ARGS,
              });
            }
            result = await inFlight.promise;
            break;
          }
          if (permStatus === "denied") {
            throw Object.assign(new Error("wallet.send_token permission denied by user"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (permStatus === "prompt") {
            if (!this.delegates.onRequestPermission) {
              throw Object.assign(new Error("wallet.send_token permission not granted"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            const decision = await this.delegates.onRequestPermission({
              scope: "wallet.send_token",
              reason: `Send ${amount} ${token} to ${recipientId}`,
            });
            if (!decision.granted) {
              this.setPermissionGrant("wallet.send_token", "denied");
              throw Object.assign(new Error("wallet.send_token permission denied by user"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            this.setPermissionGrant("wallet.send_token", "granted", decision.mode === "always" ? "always" : "once");
          }
          if (!this.delegates.onConfirmWalletTransfer) {
            this.consumeIfOnce("wallet.send_token");
            throw Object.assign(new Error("Host wallet confirmation UI is required"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          const transferPromise = (async (): Promise<Record<string, unknown>> => {
            const confirm = await this.delegates.onConfirmWalletTransfer!({
              recipientId,
              amount,
              token,
              purpose,
              ...(memo !== undefined ? { memo } : {}),
              idempotencyKey,
            });
            if (!confirm.approved) {
              throw Object.assign(new Error("User cancelled wallet transfer confirmation"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            const txId = confirm.transactionId ?? `tx_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
            const txHash = confirm.txHash ?? `0x${await sha256HexBrowser(`${txId}|${fingerprint}`)}`;
            const receipt = {
              transactionId: txId,
              txHash,
              status: "confirmed",
              recipientId,
              amount,
              token,
              purpose,
              ...(memo !== undefined ? { memo } : {}),
              timestampMs: Date.now(),
            };
            this.walletReceipts.set(idempotencyKey, { fingerprint, receipt });
            return receipt;
          })();
          this.inFlightWalletTransfers.set(idempotencyKey, { fingerprint, promise: transferPromise });
          try {
            result = await transferPromise;
          } finally {
            this.consumeIfOnce("wallet.send_token");
            if (this.inFlightWalletTransfers.get(idempotencyKey)?.promise === transferPromise) {
              this.inFlightWalletTransfers.delete(idempotencyKey);
            }
          }
          break;
        }
        default:
          throw Object.assign(new Error(`Unsupported capability ${msg.capId}`), {
            statusCode: CapStatus.PERMISSION_DENIED,
          });
      }

      this.sendToSandbox(
        encodeControlMessage({
          type: ControlMsgType.CAP_RESULT,
          reqId: msg.reqId,
          status: CapStatus.OK,
          payload: JSON.stringify(result ?? null),
        })
      );
      if (msg.capId === CapId.MEDIA && msg.methodId === 4) {
        this.sendToSandbox(
          encodeControlMessage({
            type: ControlMsgType.CAP_STREAM_CHUNK,
            reqId: msg.reqId,
            seq: 1,
            isFinal: false,
            payload: JSON.stringify(this.remoteVideoSnapshot),
          })
        );
      }
      if (msg.capId === CapId.MEDIA && msg.methodId === 10) {
        this.sendToSandbox(
          encodeControlMessage({
            type: ControlMsgType.CAP_STREAM_CHUNK,
            reqId: msg.reqId,
            seq: 1,
            isFinal: false,
            payload: JSON.stringify(this.voiceSessionSnapshot),
          })
        );
      }
    } catch (err: any) {
      this.sendToSandbox(
        encodeControlMessage({
          type: ControlMsgType.CAP_RESULT,
          reqId: msg.reqId,
          status: typeof err?.statusCode === "number" ? err.statusCode : CapStatus.HOST_ERROR,
          payload: JSON.stringify({ error: String(err?.message ?? err) }),
        })
      );
    }
  }
}
