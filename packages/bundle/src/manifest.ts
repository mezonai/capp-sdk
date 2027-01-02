export type UiMode = "retained" | "webview";
export type ResourceTier = "standard" | "elevated";

export interface ManifestCapabilities {
  kv_local_quota_mb: number;
  auth_audiences: string[];
  network_allowlist: string[];
  image_proxy_allowlist: string[];
  chat_card_post: boolean;
  sfu_audio_meter: boolean;
  sfu_remote_video?: boolean;
  sfu_voice_room?: boolean;
  payments: boolean;
  camera?: boolean;
  audio?: boolean;
  wallet_send_token?: boolean;
}

export interface ManifestAssets {
  icon?: string;
  preload?: string[];
}

export interface ManifestIntegrity {
  hash_algorithm: "sha256";
  wasm_compute: string | null;
}

export type WebViewPresentation = "stage" | "modal";

export interface ManifestWebView {
  presentation: WebViewPresentation;
  webgl?: boolean;
  webgpu?: boolean;
  preferred_aspect_ratio?: string;
}

export interface CappManifest {
  id: string;
  version: string;
  version_code: number;
  sdk_api_version: number;
  min_host_version: string;
  ui_mode: UiMode;
  entry: string;
  requested_tier: ResourceTier;
  capabilities: ManifestCapabilities;
  assets?: ManifestAssets;
  integrity?: ManifestIntegrity;
  webview?: ManifestWebView;
}

export interface TierCeilings {
  maxHeapMb: number;
  framePatchMs: number;
  tickTimeoutMs: number;
  maxNodes: number;
  maxTreeDepth: number;
  maxKvMb: number;
  maxBundleUncompressedMb: number;
  maxAssetBytes: number;
  maxVideoTiles: number;
}

export const TIER_CEILINGS: Record<ResourceTier, TierCeilings> = {
  standard: {
    maxHeapMb: 32,
    framePatchMs: 4,
    tickTimeoutMs: 50,
    maxNodes: 3_000,
    maxTreeDepth: 64,
    maxKvMb: 16,
    maxBundleUncompressedMb: 20,
    maxAssetBytes: 4 * 1024 * 1024,
    maxVideoTiles: 4,
  },
  elevated: {
    maxHeapMb: 64,
    framePatchMs: 6,
    tickTimeoutMs: 100,
    maxNodes: 8_000,
    maxTreeDepth: 96,
    maxKvMb: 32,
    maxBundleUncompressedMb: 40,
    maxAssetBytes: 4 * 1024 * 1024,
    maxVideoTiles: 9,
  },
};

export interface EffectiveHostBudgets extends TierCeilings {
  effectiveKvQuotaBytes: number;
}

export class ManifestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestValidationError";
  }
}

const APP_ID_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/;

export function canonicalizeBundlePath(rawPath: string): string {
  if (!rawPath || typeof rawPath !== "string") {
    throw new ManifestValidationError("Bundle path must be a non-empty string");
  }
  if (rawPath.includes("\0")) {
    throw new ManifestValidationError("Bundle path contains NUL byte");
  }
  for (let i = 0; i < rawPath.length; i++) {
    const code = rawPath.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new ManifestValidationError("Bundle path contains control characters");
    }
  }
  if (rawPath.startsWith("/") || rawPath.includes("\\")) {
    throw new ManifestValidationError(`Illegal absolute or backslash path: ${rawPath}`);
  }
  if (rawPath.includes("//")) {
    throw new ManifestValidationError(`Duplicate slashes in path: ${rawPath}`);
  }
  const parts = rawPath.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") {
      throw new ManifestValidationError(`Illegal path segment '${part}' in ${rawPath}`);
    }
  }
  return parts.join("/");
}

function assertOriginUrl(raw: string, fieldName: string): void {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ManifestValidationError(`Invalid URL in ${fieldName}: ${raw}`);
  }
  if (u.protocol !== "https:" && u.protocol !== "wss:") {
    throw new ManifestValidationError(`${fieldName} requires https:// or wss:// origin: ${raw}`);
  }
}

export function validateManifest(input: unknown): CappManifest {
  if (!input || typeof input !== "object") {
    throw new ManifestValidationError("Manifest must be a JSON object");
  }
  const m = input as Record<string, unknown>;

  if (typeof m.id !== "string" || !APP_ID_RE.test(m.id)) {
    throw new ManifestValidationError(`Invalid reverse-DNS app id: ${String(m.id)}`);
  }
  if (typeof m.version !== "string" || !SEMVER_RE.test(m.version)) {
    throw new ManifestValidationError(`Invalid SemVer version: ${String(m.version)}`);
  }
  if (typeof m.version_code !== "number" || !Number.isInteger(m.version_code) || m.version_code < 1) {
    throw new ManifestValidationError(`version_code must be a positive integer: ${String(m.version_code)}`);
  }
  if (typeof m.sdk_api_version !== "number" || !Number.isInteger(m.sdk_api_version) || m.sdk_api_version < 1) {
    throw new ManifestValidationError("sdk_api_version must be an integer >= 1");
  }
  if (typeof m.min_host_version !== "string" || !SEMVER_RE.test(m.min_host_version)) {
    throw new ManifestValidationError(`Invalid min_host_version: ${String(m.min_host_version)}`);
  }
  if (m.ui_mode !== "retained" && m.ui_mode !== "webview") {
    throw new ManifestValidationError(`Invalid ui_mode: ${String(m.ui_mode)}`);
  }
  if (typeof m.entry !== "string") {
    throw new ManifestValidationError("Manifest entry must be a string path");
  }
  const entry = canonicalizeBundlePath(m.entry);
  if (m.ui_mode === "retained" && !entry.endsWith(".wasm")) {
    throw new ManifestValidationError(`Retained ui_mode requires a .wasm entry: ${entry}`);
  }

  if (m.requested_tier !== "standard" && m.requested_tier !== "elevated") {
    throw new ManifestValidationError(`Invalid requested_tier: ${String(m.requested_tier)}`);
  }
  if (!m.capabilities || typeof m.capabilities !== "object") {
    throw new ManifestValidationError("Manifest capabilities must be an object");
  }
  const caps = m.capabilities as Record<string, unknown>;
  if (typeof caps.kv_local_quota_mb !== "number" || !Number.isFinite(caps.kv_local_quota_mb) || caps.kv_local_quota_mb < 0) {
    throw new ManifestValidationError("capabilities.kv_local_quota_mb must be >= 0");
  }
  for (const listField of ["auth_audiences", "network_allowlist", "image_proxy_allowlist"] as const) {
    const val = caps[listField];
    if (!Array.isArray(val) || val.some((x) => typeof x !== "string")) {
      throw new ManifestValidationError(`capabilities.${listField} must be an array of strings`);
    }
    if (listField === "network_allowlist" || listField === "image_proxy_allowlist") {
      for (const item of val as string[]) {
        assertOriginUrl(item, `capabilities.${listField}`);
      }
    }
  }
  for (const boolField of ["chat_card_post", "sfu_audio_meter", "payments"] as const) {
    if (typeof caps[boolField] !== "boolean") {
      throw new ManifestValidationError(`capabilities.${boolField} must be a boolean`);
    }
  }
  if (caps.sfu_remote_video !== undefined && typeof caps.sfu_remote_video !== "boolean") {
    throw new ManifestValidationError("capabilities.sfu_remote_video must be a boolean");
  }
  if (caps.sfu_voice_room !== undefined && typeof caps.sfu_voice_room !== "boolean") {
    throw new ManifestValidationError("capabilities.sfu_voice_room must be a boolean");
  }
  for (const optBool of ["camera", "audio", "wallet_send_token"] as const) {
    if (caps[optBool] !== undefined && typeof caps[optBool] !== "boolean") {
      throw new ManifestValidationError(`capabilities.${optBool} must be a boolean`);
    }
  }

  let assets: ManifestAssets | undefined;
  if (m.assets !== undefined) {
    if (!m.assets || typeof m.assets !== "object") {
      throw new ManifestValidationError("assets must be an object");
    }
    const a = m.assets as Record<string, unknown>;
    assets = {};
    if (a.icon !== undefined) {
      if (typeof a.icon !== "string") throw new ManifestValidationError("assets.icon must be string");
      assets.icon = canonicalizeBundlePath(a.icon);
    }
    if (a.preload !== undefined) {
      if (!Array.isArray(a.preload) || a.preload.some((x) => typeof x !== "string")) {
        throw new ManifestValidationError("assets.preload must be string[]");
      }
      assets.preload = (a.preload as string[]).map(canonicalizeBundlePath);
    }
  }

  let integrity: ManifestIntegrity | undefined;
  if (m.integrity !== undefined) {
    if (!m.integrity || typeof m.integrity !== "object") {
      throw new ManifestValidationError("integrity must be an object");
    }
    const i = m.integrity as Record<string, unknown>;
    if (i.hash_algorithm !== "sha256") {
      throw new ManifestValidationError("integrity.hash_algorithm must be sha256");
    }
    if (i.wasm_compute !== null && typeof i.wasm_compute !== "string") {
      throw new ManifestValidationError("integrity.wasm_compute must be string or null");
    }
    integrity = {
      hash_algorithm: "sha256",
      wasm_compute: i.wasm_compute === null ? null : canonicalizeBundlePath(i.wasm_compute),
    };
  }

  let webview: ManifestWebView | undefined;
  if (m.webview !== undefined) {
    if (!m.webview || typeof m.webview !== "object") {
      throw new ManifestValidationError("webview must be an object");
    }
    const w = m.webview as Record<string, unknown>;
    if (w.presentation !== "stage" && w.presentation !== "modal") {
      throw new ManifestValidationError(
        `webview.presentation must be 'stage' or 'modal' (inline placement is forbidden): ${String(w.presentation)}`
      );
    }
    if (w.webgl !== undefined && typeof w.webgl !== "boolean") {
      throw new ManifestValidationError("webview.webgl must be boolean");
    }
    if (w.webgpu !== undefined && typeof w.webgpu !== "boolean") {
      throw new ManifestValidationError("webview.webgpu must be boolean");
    }
    if (w.preferred_aspect_ratio !== undefined && typeof w.preferred_aspect_ratio !== "string") {
      throw new ManifestValidationError("webview.preferred_aspect_ratio must be string");
    }
    webview = {
      presentation: w.presentation,
      webgl: w.webgl,
      webgpu: w.webgpu,
      preferred_aspect_ratio: w.preferred_aspect_ratio,
    };
  }

  return {
    id: m.id,
    version: m.version,
    version_code: m.version_code,
    sdk_api_version: m.sdk_api_version,
    min_host_version: m.min_host_version,
    ui_mode: m.ui_mode,
    entry,
    requested_tier: m.requested_tier,
    capabilities: {
      kv_local_quota_mb: caps.kv_local_quota_mb,
      auth_audiences: [...(caps.auth_audiences as string[])],
      network_allowlist: [...(caps.network_allowlist as string[])],
      image_proxy_allowlist: [...(caps.image_proxy_allowlist as string[])],
      chat_card_post: caps.chat_card_post as boolean,
      sfu_audio_meter: caps.sfu_audio_meter as boolean,
      sfu_remote_video: (caps.sfu_remote_video as boolean | undefined) ?? false,
      sfu_voice_room: (caps.sfu_voice_room as boolean | undefined) ?? false,
      payments: caps.payments as boolean,
      camera: (caps.camera as boolean | undefined) ?? false,
      audio: (caps.audio as boolean | undefined) ?? false,
      wallet_send_token: (caps.wallet_send_token as boolean | undefined) ?? false,
    },
    assets,
    integrity,
    webview,
  };
}

export function clampHostBudgets(manifest: CappManifest): EffectiveHostBudgets {
  const ceiling = TIER_CEILINGS[manifest.requested_tier];
  const clampedKvMb = Math.min(manifest.capabilities.kv_local_quota_mb, ceiling.maxKvMb);
  return {
    ...ceiling,
    effectiveKvQuotaBytes: Math.floor(clampedKvMb * 1024 * 1024),
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split("-")[0]!.split(".").map(Number);
  const pb = b.split("-")[0]!.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}
