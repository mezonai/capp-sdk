import crypto from "node:crypto";
import dns from "node:dns/promises";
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

export interface PaymentConfirmRequest {
  provider: string;
  productId: string;
  amountMinor: number;
  currency: string;
  kind: string;
  idempotencyKey: string;
  description?: string;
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
  onLog?: (entry: Record<string, unknown>) => void;
  onControlMessage?: (msgBytes: Uint8Array) => void;
  onPickMedia?: (req: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
  voiceRoom?: CapabilityBrokerVoiceRoomDelegate;
  onConfirmPayment?: (
    req: PaymentConfirmRequest
  ) => Promise<{ approved: boolean; transactionId?: string }> | { approved: boolean; transactionId?: string };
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
  private readonly paymentReceipts = new Map<string, Record<string, unknown>>();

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
        case CapId.MEDIA: {
          if (msg.methodId === 1) {
            if (!this.opts.manifest.capabilities.sfu_audio_meter) {
              throw Object.assign(new Error("sfu_audio_meter disabled in manifest"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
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
            this.remoteVideoSubscriptions.set(msg.reqId, 1);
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
          const existing = this.paymentReceipts.get(idempotencyKey);
          if (existing) {
            result = existing;
            break;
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
          const confirm = await this.opts.onConfirmPayment({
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
          this.paymentReceipts.set(idempotencyKey, receipt);
          result = receipt;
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
