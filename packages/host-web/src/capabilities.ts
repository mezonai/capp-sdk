import crypto from "node:crypto";
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {
  CapId,
  CapStatus,
  ControlMsgType,
  EMPTY_VOICE_SESSION_SNAPSHOT,
  buildHostSessionAssertion,
  decodeControlMessage,
  encodeControlMessage,
  normalizeVoiceRoomKey,
  type HostSessionAssertion,
  type VoiceSessionSnapshot,
} from "@mezon/capp-wire";
import {
  clampHostBudgets,
  signEd25519,
  verifyEd25519,
  type EffectiveHostBudgets,
  type CappManifest,
} from "@mezon/capp-bundle";
import {
  isRemoteVideoTrackAuthorized,
  type RemoteVideoTracksSnapshot,
} from "./remote-video.js";

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast/reserved
  return false;
}

function stripIpv6ZoneAndBrackets(raw: string): string {
  let s = raw.trim().toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) {
    s = s.slice(1, -1);
  }
  const zoneIdx = s.indexOf("%");
  if (zoneIdx !== -1) {
    s = s.slice(0, zoneIdx);
  }
  return s;
}

function parseIpv6Hextets(ip: string): number[] | null {
  if (ip.includes(":::")) return null;
  const halves = ip.split("::");
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const parts = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (!part) return null;
      if (part.includes(".")) {
        if (i !== parts.length - 1 || !net.isIPv4(part)) return null;
        const octets = part.split(".").map(Number);
        out.push(((octets[0]! << 8) | octets[1]!) & 0xffff);
        out.push(((octets[2]! << 8) | octets[3]!) & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
        out.push(Number.parseInt(part, 16));
      }
    }
    return out;
  };

  const left = parseSide(halves[0]!);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseSide(halves[1]!);
  if (!right) return null;
  const fill = 8 - (left.length + right.length);
  if (fill < 1) return null;
  return [...left, ...new Array<number>(fill).fill(0), ...right];
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = stripIpv6ZoneAndBrackets(rawIp);
  if (net.isIPv4(ip)) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (net.isIPv6(ip)) {
    const h = parseIpv6Hextets(ip);
    if (!h) return true;
    const allZero = h.every((x) => x === 0);
    if (allZero) return true; // ::/128
    if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true; // ::1/128
    // ::/96 deprecated IPv4-compatible & ::ffff:0:0/96 IPv4-mapped
    if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0 || h[5] === 0xffff)) {
      return true;
    }
    // ::ffff:0:0:0/96 IPv4-translated
    if (h.slice(0, 4).every((x) => x === 0) && h[4] === 0xffff && h[5] === 0) {
      return true;
    }
    // 64:ff9b::/96 NAT64 well-known & 64:ff9b:1::/48 NAT64 local-use
    if (h[0] === 0x0064 && h[1] === 0xff9b && ((h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) || h[2] === 1)) {
      return true;
    }
    // 100::/64 discard-only
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
      return true;
    }
    // 2001::/32 Teredo, 2001:2::/48 benchmarking, 2002::/16 6to4
    if (h[0] === 0x2001 && (h[1] === 0 || (h[1] === 2 && h[2] === 0))) {
      return true;
    }
    if (h[0] === 0x2002) {
      return true;
    }
    if ((h[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((h[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((h[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
    if ((h[0]! & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }
  return true;
}

export class EncryptedKvStore {
  private readonly dek: Buffer;
  private readonly records = new Map<string, Buffer>();
  private totalBytes = 0;

  constructor(
    public readonly quotaBytes: number,
    wrappingDek?: Uint8Array
  ) {
    this.dek = wrappingDek ? Buffer.from(wrappingDek) : crypto.randomBytes(32);
    if (this.dek.length !== 32) {
      throw new Error("KV wrapping DEK must be 32 bytes");
    }
  }

  private encrypt(key: string, plaintext: string): Buffer {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.dek, iv);
    cipher.setAAD(Buffer.from(key, "utf8"));
    const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, enc]);
  }

  private decrypt(key: string, blob: Buffer): string {
    const iv = blob.subarray(0, 12);
    const tag = blob.subarray(12, 28);
    const ct = blob.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", this.dek, iv);
    decipher.setAAD(Buffer.from(key, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  }

  private entryCost(key: string, blob: Buffer): number {
    return Buffer.byteLength(key, "utf8") + blob.byteLength;
  }

  get(key: string): string | null {
    const blob = this.records.get(key);
    return blob ? this.decrypt(key, blob) : null;
  }

  set(key: string, value: string): void {
    if (!key || Buffer.byteLength(key, "utf8") > 4096) {
      throw Object.assign(new Error("KV key length must be 1..4096 UTF-8 bytes"), {
        statusCode: CapStatus.INVALID_ARGS,
      });
    }
    const nextBlob = this.encrypt(key, value);
    const prevBlob = this.records.get(key);
    const prevSize = prevBlob ? this.entryCost(key, prevBlob) : 0;
    const nextTotal = this.totalBytes - prevSize + this.entryCost(key, nextBlob);
    if (nextTotal > this.quotaBytes) {
      throw new Error(`KV quota exceeded: ${nextTotal} > ${this.quotaBytes}`);
    }
    this.records.set(key, nextBlob);
    this.totalBytes = nextTotal;
  }

  delete(key: string): void {
    const prev = this.records.get(key);
    if (prev) {
      this.totalBytes -= this.entryCost(key, prev);
      this.records.delete(key);
    }
  }

  listKeys(prefix?: string): string[] {
    const keys = Array.from(this.records.keys());
    return prefix ? keys.filter((k) => k.startsWith(prefix)) : keys;
  }

  usageBytes(): number {
    return this.totalBytes;
  }
}

export class GestureTokenRegistry {
  private readonly tokens = new Map<bigint, number>();

  constructor(private readonly ttlMs = 5_000) {}

  private pruneExpired(nowMs: number): void {
    for (const [tok, issuedAt] of this.tokens.entries()) {
      if (nowMs - issuedAt > this.ttlMs) {
        this.tokens.delete(tok);
      }
    }
  }

  mint(nowMs = Date.now()): bigint {
    this.pruneExpired(nowMs);
    const tok = BigInt.asUintN(64, BigInt("0x" + crypto.randomBytes(8).toString("hex")) || 1n);
    const nonZero = tok === 0n ? 1n : tok;
    this.tokens.set(nonZero, nowMs);
    return nonZero;
  }

  consume(token: bigint, nowMs = Date.now()): boolean {
    this.pruneExpired(nowMs);
    if (token === 0n) return false;
    const issuedAt = this.tokens.get(token);
    if (issuedAt === undefined) return false;
    this.tokens.delete(token);
    return nowMs - issuedAt <= this.ttlMs;
  }
}

export function verifyJwtEd25519(
  jwt: string,
  publicKeyHex: string,
  expectedAudience?: string,
  nowSec = Math.floor(Date.now() / 1000),
  expectedIssuer?: string
): Record<string, unknown> {
  const parts = jwt.split(".");
  if (parts.length !== 3) throw new Error("Invalid JWT format");
  const [h, p, s] = parts as [string, string, string];
  let header: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new Error("Invalid JWT header JSON");
  }
  if (header?.alg !== "EdDSA") {
    throw new Error(`Invalid JWT alg: ${String(header?.alg)}`);
  }
  const signingInput = new TextEncoder().encode(`${h}.${p}`);
  const sig = Buffer.from(s, "base64url");
  if (!verifyEd25519(signingInput, sig, publicKeyHex)) {
    throw new Error("Invalid JWT Ed25519 signature");
  }
  const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as Record<string, unknown>;
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
    throw new Error("JWT missing numeric exp claim");
  }
  if (nowSec > claims.exp) {
    throw new Error("JWT expired");
  }
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || nowSec < claims.nbf) {
      throw new Error("JWT not yet valid (nbf)");
    }
  }
  if (expectedIssuer && claims.iss !== expectedIssuer) {
    throw new Error(`JWT issuer mismatch: ${String(claims.iss)}`);
  }
  if (expectedAudience && claims.aud !== expectedAudience) {
    throw new Error(`JWT audience mismatch: ${String(claims.aud)}`);
  }
  return claims;
}

export interface NetProxyDeps {
  dnsLookup?: (hostname: string) => Promise<string[]>;
  fetcher?: (
    url: string,
    init: { method: string; headers?: Record<string, string>; body?: string }
  ) => Promise<{ status: number; headers: Record<string, string>; body: string }>;
}

export interface PaymentConfirmRequest {
  provider: string;
  productId: string;
  amountMinor: number;
  currency: string;
  kind: string;
  idempotencyKey: string;
  description?: string;
}

export type PermissionScope = "camera" | "audio" | "wallet.send_token";
export type PermissionStatus = "undeclared" | "prompt" | "granted" | "denied";
export type PermissionGrantMode = "once" | "always" | "denied";
export type WalletTransferPurpose = "p2p" | "tip" | "physical_good" | "digital_good";

const VALID_PERMISSION_SCOPES = new Set<PermissionScope>(["camera", "audio", "wallet.send_token"]);
const VALID_WALLET_PURPOSES = new Set<WalletTransferPurpose>(["p2p", "tip", "physical_good", "digital_good"]);
const WALLET_AMOUNT_RE = /^[1-9][0-9]{0,17}$/;
const WALLET_TOKEN_RE = /^[A-Z0-9_-]{2,16}$/;

export interface PermissionRequest {
  scope: PermissionScope;
  reason?: string;
}

export interface WalletSendTokenRequest {
  recipientId: string;
  amount: string;
  token: string;
  purpose: WalletTransferPurpose;
  memo?: string;
  idempotencyKey: string;
}

export interface WalletTransferReceipt {
  transactionId: string;
  txHash: string;
  status: "confirmed";
  recipientId: string;
  amount: string;
  token: string;
  purpose: WalletTransferPurpose;
  memo?: string;
  timestampMs: number;
}

export interface CapabilityBrokerVoiceRoomDelegate {
  join(opts: { roomKey: string; audio: boolean; video: boolean }): Promise<VoiceSessionSnapshot> | VoiceSessionSnapshot;
  leave(): Promise<VoiceSessionSnapshot> | VoiceSessionSnapshot;
  setMicrophoneEnabled(enabled: boolean): Promise<VoiceSessionSnapshot> | VoiceSessionSnapshot;
  setCameraEnabled(enabled: boolean): Promise<VoiceSessionSnapshot> | VoiceSessionSnapshot;
  setScreenShareEnabled(enabled: boolean): Promise<VoiceSessionSnapshot> | VoiceSessionSnapshot;
}

export interface CapabilityBrokerOptions {
  manifest: CappManifest;
  platform?: "web" | "desktop" | "android" | "ios";
  userId: string;
  channelId: string;
  authPrivateKeyHex: string;
  authPublicKeyHex: string;
  hostSessionAppToken?: string;
  getHostSession?: (opts: { forceRefresh: boolean }) => Promise<string | HostSessionAssertion> | string | HostSessionAssertion;
  netDeps?: NetProxyDeps;
  wasmRunner?: { invoke(fnName: string, input: Uint8Array): Promise<Uint8Array> | Uint8Array };
  onPostCard?: (card: Record<string, unknown>) => void;
  onReplyInteraction?: (payload: Record<string, unknown>) => void;
  onOpenDeepLink?: (target: string) => void;
  onLog?: (entry: Record<string, unknown>) => void;
  onControlMessage?: (msgBytes: Uint8Array) => void;
  onPickMedia?: (req: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
  voiceRoom?: CapabilityBrokerVoiceRoomDelegate;
  onConfirmPayment?: (
    req: PaymentConfirmRequest
  ) => Promise<{ approved: boolean; transactionId?: string }> | { approved: boolean; transactionId?: string };
  initialPermissions?: Partial<Record<PermissionScope, { status: "granted" | "denied"; mode?: "once" | "always" }>>;
  onRequestPermission?: (
    req: PermissionRequest
  ) => Promise<{ granted: boolean; mode?: "once" | "always" }> | { granted: boolean; mode?: "once" | "always" };
  onConfirmWalletTransfer?: (
    req: WalletSendTokenRequest
  ) => Promise<{ approved: boolean; transactionId?: string; txHash?: string }> | { approved: boolean; transactionId?: string; txHash?: string };
}

export class CapabilityBroker {
  public readonly budgets: EffectiveHostBudgets;
  public readonly kv: EncryptedKvStore;
  public readonly gestures = new GestureTokenRegistry();
  private readonly chatTimestamps: number[] = [];
  private readonly audioMeterSubscriptions = new Map<number, number>();
  private readonly remoteVideoSubscriptions = new Map<number, number>();
  private readonly voiceSessionSubscriptions = new Map<number, number>();
  private remoteVideoSnapshot: RemoteVideoTracksSnapshot = { callActive: false, tracks: [] };
  private voiceSessionSnapshot: VoiceSessionSnapshot = { ...EMPTY_VOICE_SESSION_SNAPSHOT, participants: [] };
  private readonly paymentReceipts = new Map<string, { fingerprint: string; receipt: Record<string, unknown> }>();
  private readonly inFlightPayments = new Map<string, { fingerprint: string; promise: Promise<Record<string, unknown>> }>();
  private readonly permissionGrants = new Map<PermissionScope, { status: "granted" | "denied"; mode: PermissionGrantMode }>();
  private readonly walletReceipts = new Map<string, { fingerprint: string; receipt: WalletTransferReceipt }>();
  private readonly inFlightWalletTransfers = new Map<string, { fingerprint: string; promise: Promise<WalletTransferReceipt> }>();

  constructor(private readonly opts: CapabilityBrokerOptions) {
    this.budgets = clampHostBudgets(opts.manifest);
    this.kv = new EncryptedKvStore(this.budgets.effectiveKvQuotaBytes);
    if (opts.initialPermissions) {
      for (const [scope, entry] of Object.entries(opts.initialPermissions) as Array<
        [PermissionScope, { status: "granted" | "denied"; mode?: "once" | "always" } | undefined]
      >) {
        if (!entry || !VALID_PERMISSION_SCOPES.has(scope)) continue;
        this.permissionGrants.set(scope, {
          status: entry.status,
          mode: entry.status === "denied" ? "denied" : entry.mode ?? "once",
        });
      }
    }
  }

  private isPermissionDeclared(scope: PermissionScope): boolean {
    const caps = this.opts.manifest.capabilities;
    if (scope === "camera") return Boolean(caps.camera || caps.sfu_voice_room);
    if (scope === "audio") return Boolean(caps.audio || caps.sfu_audio_meter || caps.sfu_voice_room);
    if (scope === "wallet.send_token") return Boolean(caps.wallet_send_token);
    return false;
  }

  getPermissionStatus(scope: PermissionScope): PermissionStatus {
    if (!this.isPermissionDeclared(scope)) return "undeclared";
    return this.permissionGrants.get(scope)?.status ?? "prompt";
  }

  setPermissionGrant(scope: PermissionScope, status: "granted" | "denied", mode?: "once" | "always"): void {
    if (!this.isPermissionDeclared(scope)) {
      throw new Error(`Permission scope '${scope}' is not declared in manifest`);
    }
    this.permissionGrants.set(scope, {
      status,
      mode: status === "denied" ? "denied" : mode ?? "once",
    });
  }

  revokePermission(scope: PermissionScope): void {
    this.permissionGrants.delete(scope);
  }

  private consumeIfOnce(scope: PermissionScope): void {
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
      if (!this.opts.onRequestPermission) {
        if (failClosedWithoutPrompt) {
          throw Object.assign(new Error(`${scope} permission not granted`), {
            statusCode: CapStatus.PERMISSION_DENIED,
          });
        }
        return;
      }
      const decision = await this.opts.onRequestPermission({ scope, reason });
      if (!decision.granted) {
        this.setPermissionGrant(scope, "denied");
        throw Object.assign(new Error(`${scope} permission denied by user`), {
          statusCode: CapStatus.PERMISSION_DENIED,
        });
      }
      this.setPermissionGrant(scope, "granted", decision.mode ?? "once");
    }
    this.consumeIfOnce(scope);
  }

  mintAuthJwt(audience: string, nowSec = Math.floor(Date.now() / 1000)): string {
    if (!this.opts.manifest.capabilities.auth_audiences.includes(audience)) {
      throw new Error(`Audience not allowlisted: ${audience}`);
    }
    const pairwiseSub = crypto
      .createHash("sha256")
      .update(`${this.opts.manifest.id}:${this.opts.userId}`)
      .digest("hex");
    const header = Buffer.from(JSON.stringify({ alg: "EdDSA", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({
        iss: "https://auth.mezon.ai",
        sub: pairwiseSub,
        app_id: this.opts.manifest.id,
        channel_id: this.opts.channelId,
        aud: audience,
        iat: nowSec,
        exp: nowSec + 300,
        jti: crypto.randomUUID(),
      })
    ).toString("base64url");
    const sig = signEd25519(
      new TextEncoder().encode(`${header}.${payload}`),
      this.opts.authPrivateKeyHex
    );
    return `${header}.${payload}.${Buffer.from(sig).toString("base64url")}`;
  }

  async safeFetch(
    rawUrl: string,
    init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {}
  ): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    const timeoutMs = Math.min(30_000, Math.max(100, Number(init.timeoutMs) || 15_000));
    const dnsFn =
      this.opts.netDeps?.dnsLookup ??
      (async (hostname: string) => {
        const res = await dns.lookup(hostname, { all: true });
        return res.map((r) => r.address);
      });

    const injectedFetcher = this.opts.netDeps?.fetcher;

    let currentUrl = rawUrl;
    let initialOrigin: string | null = null;
    let currentMethod = (init.method ?? "GET").toUpperCase();
    let currentHeaders: Record<string, string> = { ...(init.headers ?? {}) };
    let currentBody = init.body;

    for (let hop = 0; hop <= 5; hop++) {
      let u: URL;
      try {
        u = new URL(currentUrl);
      } catch {
        throw Object.assign(new Error(`Invalid URL: ${currentUrl}`), { statusCode: CapStatus.INVALID_ARGS });
      }
      if (u.protocol !== "https:") {
        throw Object.assign(new Error(`Only https:// allowed: ${currentUrl}`), {
          statusCode: CapStatus.PERMISSION_DENIED,
        });
      }
      if (!this.opts.manifest.capabilities.network_allowlist.includes(u.origin)) {
        throw Object.assign(new Error(`Origin not in network_allowlist: ${u.origin}`), {
          statusCode: CapStatus.PERMISSION_DENIED,
        });
      }
      if (initialOrigin === null) {
        initialOrigin = u.origin;
      } else if (u.origin !== initialOrigin) {
        for (const hk of Object.keys(currentHeaders)) {
          const low = hk.toLowerCase();
          if (low === "authorization" || low === "cookie" || low === "proxy-authorization") {
            delete currentHeaders[hk];
          }
        }
      }

      const hostBare = stripIpv6ZoneAndBrackets(u.hostname);
      let pinnedIp: string | null = null;
      if (net.isIP(hostBare)) {
        if (isBlockedIpAddress(hostBare)) {
          throw Object.assign(new Error(`SSRF blocked literal IP: ${u.hostname}`), {
            statusCode: CapStatus.SSRF_BLOCKED,
          });
        }
        pinnedIp = hostBare;
      } else {
        const ips = await dnsFn(u.hostname);
        if (ips.length === 0 || ips.some(isBlockedIpAddress)) {
          throw Object.assign(new Error(`SSRF blocked DNS resolution for ${u.hostname}: ${ips.join(",")}`), {
            statusCode: CapStatus.SSRF_BLOCKED,
          });
        }
        pinnedIp = stripIpv6ZoneAndBrackets(ips[0]!);
      }

      let res: { status: number; headers: Record<string, string>; body: string };
      if (injectedFetcher) {
        let tmoHandle: ReturnType<typeof setTimeout> | null = null;
        try {
          res = await Promise.race([
            injectedFetcher(currentUrl, {
              method: currentMethod,
              headers: currentHeaders,
              body: currentBody,
            }),
            new Promise<never>((_, reject) => {
              tmoHandle = setTimeout(
                () => reject(Object.assign(new Error("Network request timed out"), { statusCode: CapStatus.HOST_ERROR })),
                timeoutMs
              );
            }),
          ]);
        } finally {
          if (tmoHandle !== null) clearTimeout(tmoHandle);
        }
        if (Buffer.byteLength(res.body, "utf8") > MAX_RESPONSE_BYTES) {
          throw Object.assign(new Error("Response body exceeds 2 MiB limit"), {
            statusCode: CapStatus.QUOTA_EXCEEDED,
          });
        }
      } else {
        const family = net.isIP(pinnedIp!) === 6 ? 6 : 4;
        const resolvedAddr = pinnedIp!;
        res = await new Promise((resolve, reject) => {
          const req = https.request(
            u,
            {
              method: currentMethod,
              headers: currentHeaders,
              timeout: timeoutMs,
              lookup: (_hostname, _options, cb) => {
                cb(null, resolvedAddr, family);
              },
            },
            (resp: http.IncomingMessage) => {
              const chunks: Buffer[] = [];
              let totalBytes = 0;
              resp.on("data", (chunk: Buffer) => {
                totalBytes += chunk.length;
                if (totalBytes > MAX_RESPONSE_BYTES) {
                  req.destroy(
                    Object.assign(new Error("Response body exceeds 2 MiB limit"), {
                      statusCode: CapStatus.QUOTA_EXCEEDED,
                    })
                  );
                  return;
                }
                chunks.push(chunk);
              });
              resp.on("end", () => {
                const headers: Record<string, string> = {};
                for (const [k, v] of Object.entries(resp.headers)) {
                  if (typeof v === "string") headers[k.toLowerCase()] = v;
                  else if (Array.isArray(v)) headers[k.toLowerCase()] = v.join(", ");
                }
                resolve({
                  status: resp.statusCode ?? 0,
                  headers,
                  body: Buffer.concat(chunks).toString("utf8"),
                });
              });
              resp.on("error", reject);
            }
          );
          req.on("timeout", () => {
            req.destroy(
              Object.assign(new Error("Network request timed out"), { statusCode: CapStatus.HOST_ERROR })
            );
          });
          req.on("error", reject);
          if (currentBody !== undefined && currentMethod !== "GET" && currentMethod !== "HEAD") {
            req.write(currentBody);
          }
          req.end();
        });
      }

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers["location"];
        if (!loc) {
          throw Object.assign(new Error("Redirect missing Location header"), {
            statusCode: CapStatus.HOST_ERROR,
          });
        }
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === "POST")) {
          currentMethod = "GET";
          currentBody = undefined;
          delete currentHeaders["content-length"];
          delete currentHeaders["Content-Length"];
          delete currentHeaders["content-type"];
          delete currentHeaders["Content-Type"];
        }
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      return res;
    }

    throw Object.assign(new Error("Too many redirects"), { statusCode: CapStatus.HOST_ERROR });
  }

  async handleCapCallBytes(bytes: Uint8Array): Promise<Uint8Array | null> {
    const msg = decodeControlMessage(bytes);
    if (msg.type === ControlMsgType.CAP_CANCEL) {
      this.audioMeterSubscriptions.delete(msg.reqId);
      this.remoteVideoSubscriptions.delete(msg.reqId);
      this.voiceSessionSubscriptions.delete(msg.reqId);
      return null;
    }
    if (msg.type !== ControlMsgType.CAP_CALL) return null;

    let payload: Record<string, unknown> = {};
    try {
      payload = msg.payload ? (JSON.parse(msg.payload) as Record<string, unknown>) : {};
    } catch {
      return encodeControlMessage({
        type: ControlMsgType.CAP_RESULT,
        reqId: msg.reqId,
        status: CapStatus.INVALID_ARGS,
        payload: JSON.stringify({ error: "Invalid JSON payload" }),
      });
    }

    try {
      let result: unknown = null;
      switch (msg.capId) {
        case CapId.KV: {
          if (msg.methodId === 1) result = this.kv.get(String(payload.key ?? ""));
          else if (msg.methodId === 2) {
            this.kv.set(String(payload.key ?? ""), String(payload.value ?? ""));
            result = true;
          } else if (msg.methodId === 3) {
            this.kv.delete(String(payload.key ?? ""));
            result = true;
          } else if (msg.methodId === 4) {
            result = this.kv.listKeys(
              typeof payload.prefix === "string" ? payload.prefix : undefined
            );
          } else if (msg.methodId === 5) {
            result = this.kv.usageBytes();
          }
          break;
        }
        case CapId.AUTH: {
          if (this.opts.manifest.capabilities.auth_audiences.length === 0) {
            throw Object.assign(new Error("auth_audiences is empty in manifest"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (msg.methodId === 2) {
            const forceRefresh = Boolean(payload.forceRefresh);
            if (this.opts.getHostSession) {
              const raw = await this.opts.getHostSession({ forceRefresh });
              result =
                typeof raw === "string"
                  ? buildHostSessionAssertion(raw, { id: this.opts.userId })
                  : raw;
              break;
            }
            if (this.opts.hostSessionAppToken) {
              const authDate = String(Math.floor(Date.now() / 1000));
              const queryId = crypto.randomBytes(8).toString("hex");
              const userJson = JSON.stringify({
                id: this.opts.userId,
                username: this.opts.userId,
                avatar_url: "",
                display_name: this.opts.userId,
              });
              const sigKey = crypto
                .createHmac("sha256", this.opts.hostSessionAppToken)
                .update("WebAppSignature")
                .digest();
              const sigHex = crypto.createHmac("sha256", sigKey).update(authDate).digest("hex");
              const sig = Buffer.from(sigHex, "utf8").toString("base64");
              const strWebAppData = [
                `query_id=${queryId}`,
                `user=${encodeURIComponent(userJson).replace(/%20/g, "+")}`,
                `auth_date=${authDate}`,
                `signature=${encodeURIComponent(sig).replace(/%20/g, "+")}`,
              ].join("&");
              const dataKey = crypto
                .createHmac("sha256", this.opts.hostSessionAppToken)
                .update("WebAppData")
                .digest();
              const hash = crypto.createHmac("sha256", dataKey).update(strWebAppData).digest("hex");
              result = buildHostSessionAssertion(`${strWebAppData}&hash=${hash}`, {
                id: this.opts.userId,
              });
              break;
            }
            throw Object.assign(new Error("Host session auth delegate unavailable"), {
              statusCode: CapStatus.HOST_ERROR,
            });
          }
          result = this.mintAuthJwt(String(payload.audience ?? ""));
          break;
        }
        case CapId.NET: {
          result = await this.safeFetch(
            String(payload.url ?? ""),
            (payload.init as Record<string, any>) ?? {}
          );
          break;
        }
        case CapId.CHAT: {
          if (msg.methodId === 1) {
            result = this.opts.manifest.capabilities.chat_card_post;
            break;
          }
          if (msg.methodId === 4) {
            if (!this.gestures.consume(msg.userGestureToken)) {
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
            let safeTarget = false;
            if (target && target.length <= 2048 && !/[\x00-\x20\x7f\\]/.test(target)) {
              const hasInstallRoute = (rawPath: string): boolean => {
                const p = rawPath.replace(/^\/+/, "").toLowerCase();
                const m = (r: string) => p === r || p.startsWith(`${r}/`) || p.startsWith(`${r}?`) || p.startsWith(`${r}#`);
                return m("capp/install") || m("app/install");
              };
              if (target.startsWith("https://")) {
                try {
                  const u = new URL(target);
                  const host = stripIpv6ZoneAndBrackets(u.hostname);
                  const blocked =
                    host === "localhost" ||
                    host.endsWith(".localhost") ||
                    host.endsWith(".local") ||
                    host.endsWith(".internal") ||
                    (net.isIP(host) !== 0 && isBlockedIpAddress(host));
                  safeTarget = u.protocol === "https:" && !u.username && !u.password && !blocked && !hasInstallRoute(u.pathname);
                } catch {
                  safeTarget = false;
                }
              } else if (target.startsWith("mezon://") || target.startsWith("mezon.ai://")) {
                const rest = target.startsWith("mezon://") ? target.slice(8) : target.slice(11);
                safeTarget = Boolean(rest) && !rest.includes("@") && !hasInstallRoute(rest);
              }
            }
            if (!safeTarget) {
              throw Object.assign(new Error("Invalid or disallowed deep link target"), {
                statusCode: CapStatus.INVALID_ARGS,
              });
            }
            this.opts.onOpenDeepLink?.(target);
            result = { ok: true, target };
            break;
          }
          if (!this.opts.manifest.capabilities.chat_card_post) {
            throw Object.assign(new Error("chat_card_post disabled in manifest"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (msg.methodId === 2 || msg.methodId === 3) {
            if (!this.gestures.consume(msg.userGestureToken)) {
              throw Object.assign(new Error("Valid user_gesture_token required for chat action"), {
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
            if (msg.methodId === 2) {
              this.opts.onPostCard?.((payload.card as Record<string, unknown>) ?? payload);
            } else {
              const replyCb = this.opts.onReplyInteraction ?? this.opts.onPostCard;
              replyCb?.((payload.payload as Record<string, unknown>) ?? payload);
            }
            result = { ok: true };
            break;
          }
          throw Object.assign(new Error(`Unsupported CHAT method ${msg.methodId}`), {
            statusCode: CapStatus.INVALID_ARGS,
          });
        }
        case CapId.LOG: {
          this.opts.onLog?.(payload);
          return null;
        }
        case CapId.MEDIA: {
          if (msg.methodId === 1) {
            if (!this.opts.manifest.capabilities.sfu_audio_meter) {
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
            if (!this.gestures.consume(msg.userGestureToken)) {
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
            result = this.opts.onPickMedia
              ? await this.opts.onPickMedia(payload)
              : {
                  assetToken: `media_${crypto.randomUUID()}`,
                  mimeType: "image/png",
                  width: 512,
                  height: 512,
                  byteSize: 1024,
                };
            break;
          }
          if (msg.methodId === 3) {
            if (!this.opts.manifest.capabilities.sfu_remote_video && !this.opts.manifest.capabilities.sfu_voice_room) {
              throw Object.assign(new Error("sfu_remote_video disabled in manifest"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            result = this.remoteVideoSnapshot;
            break;
          }
          if (msg.methodId === 4) {
            if (!this.opts.manifest.capabilities.sfu_remote_video && !this.opts.manifest.capabilities.sfu_voice_room) {
              throw Object.assign(new Error("sfu_remote_video disabled in manifest"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            if (this.opts.onControlMessage) {
              const chunk = encodeControlMessage({
                type: ControlMsgType.CAP_STREAM_CHUNK,
                reqId: msg.reqId,
                seq: 1,
                isFinal: false,
                payload: JSON.stringify(this.remoteVideoSnapshot),
              });
              this.remoteVideoSubscriptions.set(msg.reqId, 2);
              this.opts.onControlMessage(chunk);
            } else {
              this.remoteVideoSubscriptions.set(msg.reqId, 1);
            }
            result = { subscribed: true, snapshot: this.remoteVideoSnapshot };
            break;
          }
          if (msg.methodId >= 5 && msg.methodId <= 11) {
            if (!this.opts.manifest.capabilities.sfu_voice_room) {
              throw Object.assign(new Error("sfu_voice_room disabled in manifest"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            if (msg.methodId === 5) {
              if (!this.gestures.consume(msg.userGestureToken)) {
                throw Object.assign(new Error("Valid user_gesture_token required for voice room"), {
                  statusCode: CapStatus.GESTURE_REQUIRED,
                });
              }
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
              const failClosed = Boolean(this.opts.voiceRoom);
              if (audio) {
                await this.ensureMediaPermission("audio", "Join voice room with microphone audio", failClosed);
              }
              if (video) {
                await this.ensureMediaPermission("camera", "Join voice room with camera video", failClosed);
              }
              const next = this.opts.voiceRoom
                ? await this.opts.voiceRoom.join({ roomKey, audio, video })
                : {
                    state: "connected" as const,
                    roomKey,
                    localMicEnabled: audio,
                    localCameraEnabled: video,
                    localScreenEnabled: false,
                    participants: this.voiceSessionSnapshot.participants,
                  };
              this.voiceSessionSnapshot = {
                ...next,
                participants: next.participants.map((p) => ({ ...p })),
              };
              this.emitVoiceSessionToSubscribers();
              result = this.getVoiceSession();
              break;
            }
            if (msg.methodId === 6) {
              const next = this.opts.voiceRoom
                ? await this.opts.voiceRoom.leave()
                : { ...EMPTY_VOICE_SESSION_SNAPSHOT, participants: [] };
              this.voiceSessionSnapshot = {
                ...next,
                participants: next.participants.map((p) => ({ ...p })),
              };
              this.emitVoiceSessionToSubscribers();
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
              if (enabled && !this.gestures.consume(msg.userGestureToken)) {
                throw Object.assign(new Error("Valid user_gesture_token required to enable media"), {
                  statusCode: CapStatus.GESTURE_REQUIRED,
                });
              }
              if (enabled && this.voiceSessionSnapshot.state !== "connected") {
                throw Object.assign(new Error("Must join private voice room first"), {
                  statusCode: CapStatus.INVALID_ARGS,
                });
              }
              const failClosed = Boolean(this.opts.voiceRoom);
              if (enabled && msg.methodId === 7) {
                await this.ensureMediaPermission("audio", "Enable microphone in voice room", failClosed);
              } else if (enabled && msg.methodId === 8) {
                await this.ensureMediaPermission("camera", "Enable camera in voice room", failClosed);
              }
              let next: VoiceSessionSnapshot;
              if (this.opts.voiceRoom) {
                next =
                  msg.methodId === 7
                    ? await this.opts.voiceRoom.setMicrophoneEnabled(enabled)
                    : msg.methodId === 8
                      ? await this.opts.voiceRoom.setCameraEnabled(enabled)
                      : await this.opts.voiceRoom.setScreenShareEnabled(enabled);
              } else {
                next = {
                  ...this.voiceSessionSnapshot,
                  localMicEnabled: msg.methodId === 7 ? enabled : this.voiceSessionSnapshot.localMicEnabled,
                  localCameraEnabled: msg.methodId === 8 ? enabled : this.voiceSessionSnapshot.localCameraEnabled,
                  localScreenEnabled: msg.methodId === 9 ? enabled : this.voiceSessionSnapshot.localScreenEnabled,
                };
              }
              this.voiceSessionSnapshot = {
                ...next,
                participants: next.participants.map((p) => ({ ...p })),
              };
              this.emitVoiceSessionToSubscribers();
              result = this.getVoiceSession();
              break;
            }
            if (msg.methodId === 10) {
              const snap = this.getVoiceSession();
              if (this.opts.onControlMessage) {
                const chunk = encodeControlMessage({
                  type: ControlMsgType.CAP_STREAM_CHUNK,
                  reqId: msg.reqId,
                  seq: 1,
                  isFinal: false,
                  payload: JSON.stringify(snap),
                });
                this.voiceSessionSubscriptions.set(msg.reqId, 2);
                this.opts.onControlMessage(chunk);
              } else {
                this.voiceSessionSubscriptions.set(msg.reqId, 1);
              }
              result = { subscribed: true, snapshot: snap };
              break;
            }
            result = this.getVoiceSession();
            break;
          }
          throw Object.assign(new Error(`Unsupported MEDIA method ${msg.methodId}`), {
            statusCode: CapStatus.INVALID_ARGS,
          });
        }
        case CapId.PAYMENTS: {
          if (msg.methodId === 1) {
            result = this.opts.manifest.capabilities.payments;
            break;
          }
          if (!this.opts.manifest.capabilities.payments) {
            throw Object.assign(new Error("payments disabled in manifest"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (msg.methodId !== 2) {
            throw Object.assign(new Error(`Unsupported PAYMENTS method ${msg.methodId}`), {
              statusCode: CapStatus.INVALID_ARGS,
            });
          }
          if (!this.gestures.consume(msg.userGestureToken)) {
            throw Object.assign(new Error("Valid user_gesture_token required for payment"), {
              statusCode: CapStatus.GESTURE_REQUIRED,
            });
          }
          const productId = String(payload.productId ?? "");
          const amountMinor = Number(payload.amountMinor ?? 0);
          const currency = String(payload.currency ?? "USD");
          const kind = String(payload.kind ?? "digital_good");
          const idempotencyKey = String(payload.idempotencyKey ?? "");
          if (!productId || !Number.isInteger(amountMinor) || amountMinor <= 0 || !idempotencyKey) {
            throw Object.assign(new Error("Invalid purchase request parameters"), {
              statusCode: CapStatus.INVALID_ARGS,
            });
          }
          const platform = this.opts.platform ?? "web";
          const requiredProvider =
            platform === "ios"
              ? "apple_iap"
              : platform === "android"
                ? "google_play_billing"
                : "mezon_web_checkout";
          const requestedProvider =
            typeof payload.provider === "string" ? payload.provider : requiredProvider;
          const fingerprint = `${productId}|${amountMinor}|${currency}|${kind}|${requestedProvider}`;
          const existing = this.paymentReceipts.get(idempotencyKey);
          if (existing) {
            if (existing.fingerprint !== fingerprint) {
              throw Object.assign(new Error("Idempotency key reused with mismatched payment parameters"), {
                statusCode: CapStatus.INVALID_ARGS,
              });
            }
            result = existing.receipt;
            break;
          }
          const pending = this.inFlightPayments.get(idempotencyKey);
          if (pending) {
            if (pending.fingerprint !== fingerprint) {
              throw Object.assign(new Error("Idempotency key reused concurrently with mismatched parameters"), {
                statusCode: CapStatus.INVALID_ARGS,
              });
            }
            result = await pending.promise;
            break;
          }

          if (
            (platform === "ios" || platform === "android") &&
            (kind === "digital_good" || kind === "subscription") &&
            requestedProvider !== requiredProvider
          ) {
            throw Object.assign(
              new Error(`Platform '${platform}' requires '${requiredProvider}' for ${kind}`),
              { statusCode: CapStatus.PERMISSION_DENIED }
            );
          }

          if (!this.opts.onConfirmPayment) {
            throw Object.assign(new Error("Host payment confirmation UI is required"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          const confirmPromise = (async (): Promise<Record<string, unknown>> => {
            const confirm = await this.opts.onConfirmPayment!({
              provider: requestedProvider,
              productId,
              amountMinor,
              currency,
              kind,
              idempotencyKey,
              description: typeof payload.description === "string" ? payload.description : undefined,
            });
            if (!confirm.approved) {
              throw Object.assign(new Error("User cancelled payment confirmation"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            const receipt = {
              transactionId: confirm.transactionId ?? `tx_${crypto.randomUUID()}`,
              provider: requestedProvider,
              productId,
              amountMinor,
              currency,
              verified: true,
            };
            this.paymentReceipts.set(idempotencyKey, { fingerprint, receipt });
            return receipt;
          })();
          this.inFlightPayments.set(idempotencyKey, { fingerprint, promise: confirmPromise });
          try {
            result = await confirmPromise;
          } finally {
            if (this.inFlightPayments.get(idempotencyKey)?.promise === confirmPromise) {
              this.inFlightPayments.delete(idempotencyKey);
            }
          }
          break;
        }
        case CapId.COMPUTE: {
          if (!this.opts.manifest.integrity?.wasm_compute || !this.opts.wasmRunner) {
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
          const inputBytes = Buffer.from(inputB64, "base64");
          const outBytes = await this.opts.wasmRunner.invoke(fnName, inputBytes);
          result = { outputBase64: Buffer.from(outBytes).toString("base64") };
          break;
        }
        case CapId.PERMISSIONS: {
          if (msg.methodId === 1) {
            const rawScopes = Array.isArray(payload.scopes)
              ? payload.scopes.map(String)
              : ["camera", "audio", "wallet.send_token"];
            const grants: Record<string, PermissionStatus> = {};
            for (const s of rawScopes) {
              if (!VALID_PERMISSION_SCOPES.has(s as PermissionScope)) {
                throw Object.assign(new Error(`Unknown permission scope: ${s}`), {
                  statusCode: CapStatus.INVALID_ARGS,
                });
              }
              grants[s] = this.getPermissionStatus(s as PermissionScope);
            }
            result = { grants };
            break;
          }
          if (msg.methodId === 2) {
            const scope = String(payload.scope ?? "") as PermissionScope;
            if (!VALID_PERMISSION_SCOPES.has(scope)) {
              throw Object.assign(new Error(`Unknown permission scope: ${scope}`), {
                statusCode: CapStatus.INVALID_ARGS,
              });
            }
            if (!this.isPermissionDeclared(scope)) {
              throw Object.assign(new Error(`Permission scope '${scope}' is not declared in manifest`), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            if (!this.gestures.consume(msg.userGestureToken)) {
              throw Object.assign(new Error("Valid user_gesture_token required to request permission"), {
                statusCode: CapStatus.GESTURE_REQUIRED,
              });
            }
            const existing = this.permissionGrants.get(scope);
            if (existing?.status === "granted") {
              result = { scope, status: "granted", mode: existing.mode };
              break;
            }
            if (!this.opts.onRequestPermission) {
              throw Object.assign(new Error("Host permission prompt UI is required"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            const reason = typeof payload.reason === "string" ? payload.reason.slice(0, 256) : undefined;
            const decision = await this.opts.onRequestPermission({ scope, reason });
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
            const scope = String(payload.scope ?? "") as PermissionScope;
            if (!VALID_PERMISSION_SCOPES.has(scope)) {
              throw Object.assign(new Error(`Unknown permission scope: ${scope}`), {
                statusCode: CapStatus.INVALID_ARGS,
              });
            }
            if (!this.isPermissionDeclared(scope)) {
              throw Object.assign(new Error(`Permission scope '${scope}' is not declared in manifest`), {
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
          if (msg.methodId === 1) {
            const sendToken = Boolean(this.opts.manifest.capabilities.wallet_send_token);
            result = {
              enabled: sendToken,
              sendToken,
              permission: this.getPermissionStatus("wallet.send_token"),
            };
            break;
          }
          if (msg.methodId !== 2) {
            throw Object.assign(new Error(`Unsupported WALLET method ${msg.methodId}`), {
              statusCode: CapStatus.INVALID_ARGS,
            });
          }
          if (!this.opts.manifest.capabilities.wallet_send_token) {
            throw Object.assign(new Error("wallet_send_token disabled in manifest"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (!this.gestures.consume(msg.userGestureToken)) {
            throw Object.assign(new Error("Valid user_gesture_token required for wallet transfer"), {
              statusCode: CapStatus.GESTURE_REQUIRED,
            });
          }
          const recipientId = String(payload.recipientId ?? "").trim();
          const rawAmount =
            typeof payload.amount === "number" && Number.isSafeInteger(payload.amount) && payload.amount > 0
              ? String(payload.amount)
              : typeof payload.amount === "string"
                ? payload.amount.trim()
                : "";
          const token = String(payload.token ?? "MEZON").trim().toUpperCase();
          const purpose = String(payload.purpose ?? "p2p").trim() as WalletTransferPurpose;
          const memo = typeof payload.memo === "string" && payload.memo.length > 0 ? payload.memo : undefined;
          const idempotencyKey = String(payload.idempotencyKey ?? "").trim();

          if (!recipientId || recipientId.length > 128 || /[\x00-\x1f\x7f]/.test(recipientId)) {
            throw Object.assign(new Error("Invalid wallet recipientId"), { statusCode: CapStatus.INVALID_ARGS });
          }
          if (!WALLET_AMOUNT_RE.test(rawAmount)) {
            throw Object.assign(new Error("amount must be a positive base-10 integer string"), {
              statusCode: CapStatus.INVALID_ARGS,
            });
          }
          if (!WALLET_TOKEN_RE.test(token)) {
            throw Object.assign(new Error("Invalid token symbol"), { statusCode: CapStatus.INVALID_ARGS });
          }
          if (!VALID_WALLET_PURPOSES.has(purpose)) {
            throw Object.assign(new Error(`Invalid wallet transfer purpose: ${purpose}`), {
              statusCode: CapStatus.INVALID_ARGS,
            });
          }
          if (memo !== undefined && memo.length > 256) {
            throw Object.assign(new Error("Wallet memo exceeds 256 characters"), {
              statusCode: CapStatus.INVALID_ARGS,
            });
          }
          if (!idempotencyKey || idempotencyKey.length > 128) {
            throw Object.assign(new Error("Invalid wallet idempotencyKey"), {
              statusCode: CapStatus.INVALID_ARGS,
            });
          }

          const platform = this.opts.platform ?? "web";
          if ((platform === "ios" || platform === "android") && purpose === "digital_good") {
            throw Object.assign(
              new Error(`Platform '${platform}' requires store billing for digital_good purchases`),
              { statusCode: CapStatus.PERMISSION_DENIED }
            );
          }

          const fingerprint = `${recipientId}|${rawAmount}|${token}|${purpose}|${memo ?? ""}`;
          const existing = this.walletReceipts.get(idempotencyKey);
          if (existing) {
            if (existing.fingerprint !== fingerprint) {
              throw Object.assign(new Error("Idempotency key reused with mismatched wallet transfer parameters"), {
                statusCode: CapStatus.INVALID_ARGS,
              });
            }
            result = existing.receipt;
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

          const permStatus = this.getPermissionStatus("wallet.send_token");
          if (permStatus === "denied") {
            throw Object.assign(new Error("wallet.send_token permission denied by user"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          if (permStatus === "prompt") {
            if (!this.opts.onRequestPermission) {
              throw Object.assign(new Error("wallet.send_token permission not granted"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            const decision = await this.opts.onRequestPermission({
              scope: "wallet.send_token",
              reason: `Send ${rawAmount} ${token} to ${recipientId}`,
            });
            if (!decision.granted) {
              this.setPermissionGrant("wallet.send_token", "denied");
              throw Object.assign(new Error("wallet.send_token permission denied by user"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            this.setPermissionGrant("wallet.send_token", "granted", decision.mode ?? "once");
          }

          if (!this.opts.onConfirmWalletTransfer) {
            throw Object.assign(new Error("Host wallet confirmation UI is required for every transfer"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }

          const req: WalletSendTokenRequest = {
            recipientId,
            amount: rawAmount,
            token,
            purpose,
            ...(memo !== undefined ? { memo } : {}),
            idempotencyKey,
          };
          const transferPromise = (async (): Promise<WalletTransferReceipt> => {
            const confirm = await this.opts.onConfirmWalletTransfer!(req);
            if (!confirm.approved) {
              throw Object.assign(new Error("User cancelled wallet transfer confirmation"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            const txId = confirm.transactionId ?? `tx_${crypto.randomUUID()}`;
            const txHash =
              confirm.txHash ?? `0x${crypto.createHash("sha256").update(`${txId}|${fingerprint}`).digest("hex")}`;
            const receipt: WalletTransferReceipt = {
              transactionId: txId,
              txHash,
              status: "confirmed",
              recipientId,
              amount: rawAmount,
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

      return encodeControlMessage({
        type: ControlMsgType.CAP_RESULT,
        reqId: msg.reqId,
        status: CapStatus.OK,
        payload: JSON.stringify(result ?? null),
      });
    } catch (err: any) {
      const status =
        typeof err?.statusCode === "number"
          ? err.statusCode
          : String(err?.message ?? "").includes("quota")
            ? CapStatus.QUOTA_EXCEEDED
            : CapStatus.PERMISSION_DENIED;
      return encodeControlMessage({
        type: ControlMsgType.CAP_RESULT,
        reqId: msg.reqId,
        status,
        payload: JSON.stringify({ error: String(err?.message ?? err) }),
      });
    }
  }

  pushAudioMeterSample(sample: {
    levelRms: number;
    peakDb: number;
    timestampMs: number;
    speaking: boolean;
  }): Uint8Array[] {
    const packets: Uint8Array[] = [];
    for (const [reqId, seq] of this.audioMeterSubscriptions.entries()) {
      packets.push(
        encodeControlMessage({
          type: ControlMsgType.CAP_STREAM_CHUNK,
          reqId,
          seq,
          isFinal: false,
          payload: JSON.stringify(sample),
        })
      );
      this.audioMeterSubscriptions.set(reqId, seq + 1);
    }
    return packets;
  }

  getRemoteVideoTracks(): RemoteVideoTracksSnapshot {
    return {
      callActive: this.remoteVideoSnapshot.callActive,
      tracks: this.remoteVideoSnapshot.tracks.map((t) => ({ ...t })),
    };
  }

  isRemoteVideoTrackAuthorized(trackId: string): boolean {
    return isRemoteVideoTrackAuthorized(
      this.remoteVideoSnapshot,
      trackId,
      Boolean(this.opts.manifest.capabilities.sfu_remote_video || this.opts.manifest.capabilities.sfu_voice_room)
    );
  }

  private emitVoiceSessionToSubscribers(): void {
    const packets = this.setVoiceSession(this.voiceSessionSnapshot);
    if (this.opts.onControlMessage) {
      for (const pkt of packets) {
        this.opts.onControlMessage(pkt);
      }
    }
  }

  getVoiceSession(): VoiceSessionSnapshot {
    return {
      ...this.voiceSessionSnapshot,
      participants: this.voiceSessionSnapshot.participants.map((p) => ({ ...p })),
    };
  }

  setVoiceSession(snapshot: VoiceSessionSnapshot): Uint8Array[] {
    this.voiceSessionSnapshot = {
      ...snapshot,
      participants: snapshot.participants.map((p) => ({ ...p })),
    };
    const payload = JSON.stringify(this.voiceSessionSnapshot);
    const packets: Uint8Array[] = [];
    for (const [reqId, seq] of this.voiceSessionSubscriptions.entries()) {
      packets.push(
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
    return packets;
  }

  setRemoteVideoTracks(snapshot: RemoteVideoTracksSnapshot): Uint8Array[] {
    this.remoteVideoSnapshot = {
      callActive: snapshot.callActive,
      tracks: snapshot.tracks.map((t) => ({ ...t })),
    };
    const payload = JSON.stringify(this.remoteVideoSnapshot);
    const packets: Uint8Array[] = [];
    for (const [reqId, seq] of this.remoteVideoSubscriptions.entries()) {
      packets.push(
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
    return packets;
  }
}
