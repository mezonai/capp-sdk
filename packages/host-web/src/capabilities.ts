import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import {
  CapId,
  CapStatus,
  ControlMsgType,
  decodeControlMessage,
  encodeControlMessage,
} from "@mezon/miniapp-wire";
import {
  clampHostBudgets,
  signEd25519,
  verifyEd25519,
  type EffectiveHostBudgets,
  type MiniAppManifest,
} from "@mezon/miniapp-bundle";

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

export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (net.isIPv4(ip)) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (net.isIPv6(ip)) {
    if (ip === "::" || ip === "::1") return true;
    if (ip.startsWith("::ffff:")) {
      const v4 = ip.slice("::ffff:".length);
      if (net.isIPv4(v4)) return isPrivateOrReservedIpv4(v4);
      // Hex mapped IPv4 e.g. ::ffff:7f00:0001
      const hexParts = v4.split(":");
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0]!, 16);
        const lo = parseInt(hexParts[1]!, 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const v4Str = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateOrReservedIpv4(v4Str);
        }
      }
      return true;
    }
    const firstHextet = parseInt(ip.split(":")[0] || "0", 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if (ip.startsWith("ff")) return true; // multicast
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

  private encrypt(plaintext: string): Buffer {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.dek, iv);
    const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, enc]);
  }

  private decrypt(blob: Buffer): string {
    const iv = blob.subarray(0, 12);
    const tag = blob.subarray(12, 28);
    const ct = blob.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", this.dek, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  }

  get(key: string): string | null {
    const blob = this.records.get(key);
    return blob ? this.decrypt(blob) : null;
  }

  set(key: string, value: string): void {
    const nextBlob = this.encrypt(value);
    const prevSize = this.records.get(key)?.byteLength ?? 0;
    const nextTotal = this.totalBytes - prevSize + nextBlob.byteLength;
    if (nextTotal > this.quotaBytes) {
      throw new Error(`KV quota exceeded: ${nextTotal} > ${this.quotaBytes}`);
    }
    this.records.set(key, nextBlob);
    this.totalBytes = nextTotal;
  }

  delete(key: string): void {
    const prev = this.records.get(key);
    if (prev) {
      this.totalBytes -= prev.byteLength;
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

  mint(nowMs = Date.now()): bigint {
    const tok = BigInt.asUintN(64, BigInt("0x" + crypto.randomBytes(8).toString("hex")) || 1n);
    const nonZero = tok === 0n ? 1n : tok;
    this.tokens.set(nonZero, nowMs);
    return nonZero;
  }

  consume(token: bigint, nowMs = Date.now()): boolean {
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
  nowSec = Math.floor(Date.now() / 1000)
): Record<string, unknown> {
  const parts = jwt.split(".");
  if (parts.length !== 3) throw new Error("Invalid JWT format");
  const [h, p, s] = parts as [string, string, string];
  const signingInput = new TextEncoder().encode(`${h}.${p}`);
  const sig = Buffer.from(s, "base64url");
  if (!verifyEd25519(signingInput, sig, publicKeyHex)) {
    throw new Error("Invalid JWT Ed25519 signature");
  }
  const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as Record<string, unknown>;
  if (typeof claims.exp === "number" && nowSec > claims.exp) {
    throw new Error("JWT expired");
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

export interface CapabilityBrokerOptions {
  manifest: MiniAppManifest;
  userId: string;
  channelId: string;
  authPrivateKeyHex: string;
  authPublicKeyHex: string;
  netDeps?: NetProxyDeps;
  onPostCard?: (card: Record<string, unknown>) => void;
  onLog?: (entry: Record<string, unknown>) => void;
}

export class CapabilityBroker {
  public readonly budgets: EffectiveHostBudgets;
  public readonly kv: EncryptedKvStore;
  public readonly gestures = new GestureTokenRegistry();
  private readonly chatTimestamps: number[] = [];

  constructor(private readonly opts: CapabilityBrokerOptions) {
    this.budgets = clampHostBudgets(opts.manifest);
    this.kv = new EncryptedKvStore(this.budgets.effectiveKvQuotaBytes);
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
    init: { method?: string; headers?: Record<string, string>; body?: string } = {}
  ): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const dnsFn =
      this.opts.netDeps?.dnsLookup ??
      (async (hostname: string) => {
        const res = await dns.lookup(hostname, { all: true });
        return res.map((r) => r.address);
      });

    const fetchFn =
      this.opts.netDeps?.fetcher ??
      (async (url: string, fInit: { method: string; headers?: Record<string, string>; body?: string }) => {
        const r = await fetch(url, {
          method: fInit.method,
          headers: fInit.headers,
          body: fInit.body,
          redirect: "manual",
        });
        const headers: Record<string, string> = {};
        r.headers.forEach((v, k) => {
          headers[k.toLowerCase()] = v;
        });
        return { status: r.status, headers, body: await r.text() };
      });

    let currentUrl = rawUrl;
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

      if (net.isIP(u.hostname)) {
        if (isBlockedIpAddress(u.hostname)) {
          throw Object.assign(new Error(`SSRF blocked literal IP: ${u.hostname}`), {
            statusCode: CapStatus.SSRF_BLOCKED,
          });
        }
      } else {
        const ips = await dnsFn(u.hostname);
        if (ips.length === 0 || ips.some(isBlockedIpAddress)) {
          throw Object.assign(new Error(`SSRF blocked DNS resolution for ${u.hostname}: ${ips.join(",")}`), {
            statusCode: CapStatus.SSRF_BLOCKED,
          });
        }
      }

      const res = await fetchFn(currentUrl, {
        method: init.method ?? "GET",
        headers: init.headers,
        body: init.body,
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers["location"];
        if (!loc) {
          throw Object.assign(new Error("Redirect missing Location header"), {
            statusCode: CapStatus.HOST_ERROR,
          });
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
            this.opts.onPostCard?.((payload.card as Record<string, unknown>) ?? payload);
            result = { ok: true };
          }
          break;
        }
        case CapId.LOG: {
          this.opts.onLog?.(payload);
          return null;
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
}
