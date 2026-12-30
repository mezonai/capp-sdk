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
import {
  WebViewStageError,
  WebViewStageManager,
  type OpenWebViewStageOptions,
  type WebViewStagePlacement,
  type WebViewStageSession,
} from "./webview-stage.js";

export {
  ShadowDomRenderer,
  SHADOW_STYLESHEET,
  SANDBOX_CSP,
  SANDBOX_IFRAME_ATTRS,
  SandboxWatchdog,
  buildSandboxCsp,
  buildSandboxIframeHtml,
  WebViewStageError,
  WebViewStageManager,
  isRemoteVideoTrackAuthorized,
};
export type {
  ShadowRendererOptions,
  OpenWebViewStageOptions,
  WebViewStagePlacement,
  WebViewStageSession,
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

export function canonicalizeBrowserPath(rawPath: string): string {
  if (!rawPath || rawPath.includes("\0") || rawPath.startsWith("/") || rawPath.includes("\\") || rawPath.includes("//")) {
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

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export async function verifyMzaDigestBrowser(bytes: Uint8Array): Promise<boolean> {
  if (bytes.byteLength < MZA_HEADER_SIZE + MZA_TRAILER_SIZE) return false;
  const parsed = parseMzaStructureBrowser(bytes);
  const hashBuf = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new Uint8Array(bytes.subarray(0, parsed.tocEndOffset))
  );
  const actualHex = toHex(new Uint8Array(hashBuf));
  return actualHex === parsed.signedDigestHex;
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
  const entryCount = view.getUint32(pos, true);
  pos += 4;
  const dec = new TextDecoder("utf-8", { fatal: true });
  const entries: BrowserMzaEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < entryCount; i++) {
    const plen = view.getUint16(pos, true);
    pos += 2;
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
    const sha256Hex = toHex(bytes.subarray(pos, pos + 32));
    pos += 32;
    entries.push({ path, chunkOffset, compressedSize, uncompressedSize, codec, sha256Hex });
  }
  const tocEndOffset = pos;
  for (const e of entries) {
    if (e.chunkOffset < tocEndOffset || e.chunkOffset + e.compressedSize > trailerOffset) {
      throw new Error(`Chunk out of bounds for '${e.path}'`);
    }
    if (e.uncompressedSize > 4 * 1024 * 1024) {
      throw new Error(`Asset '${e.path}' exceeds 4 MB limit`);
    }
  }
  const manifest = JSON.parse(dec.decode(bytes.subarray(manifestOffset + 4, tocOffset))) as CappManifest;
  const signedDigestHex = toHex(bytes.subarray(trailerOffset + 164, trailerOffset + 196));
  return { manifest, entries, tocEndOffset, signedDigestHex };
}

export function parseMzaBrowser(
  bytes: Uint8Array,
  zstdDecompress?: (compressed: Uint8Array, maxBytes: number) => Uint8Array
): BrowserMzaBundle {
  const parsed = parseMzaStructureBrowser(bytes);
  const byPath = new Map(parsed.entries.map((e) => [e.path, e]));

  const readFile = (rawPath: string): Uint8Array => {
    const path = canonicalizeBrowserPath(rawPath);
    const entry = byPath.get(path);
    if (!entry) throw new Error(`Missing bundle entry: ${path}`);
    const slice = bytes.subarray(entry.chunkOffset, entry.chunkOffset + entry.compressedSize);
    if (entry.codec === 0) {
      if (slice.byteLength !== entry.uncompressedSize) {
        throw new Error(`Size mismatch for ${path}`);
      }
      return new Uint8Array(slice);
    }
    if (!zstdDecompress) {
      throw new Error(`Compressed entry '${path}' requires a Zstd decompressor in browser runtime`);
    }
    const out = zstdDecompress(slice, entry.uncompressedSize);
    if (out.byteLength !== entry.uncompressedSize) {
      throw new Error(`Zip-bomb / size mismatch for ${path}`);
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

export interface BrowserCapabilityDelegates {
  getAuthToken?: (audience: string) => Promise<string>;
  getHostSession?: (opts: { forceRefresh: boolean }) => Promise<string | HostSessionAssertion>;
  netFetch?: (url: string, init: Record<string, unknown>) => Promise<{ status: number; headers: Record<string, string>; body: string }>;
  postChatCard?: (card: Record<string, unknown>, gestureToken: string) => Promise<void>;
  onPickMedia?: (req: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
  voiceRoom?: BrowserVoiceRoomDelegate;
  resolveRemoteVideoStream?: (trackId: string, quality: VideoQualityName) => unknown | null;
  onAttachRemoteVideo?: (videoEl: HTMLVideoElement, binding: RemoteVideoAttachBinding) => void;
  onLog?: (entry: Record<string, unknown>) => void;
}

export class BrowserCappHost {
  public readonly renderer: ShadowDomRenderer;
  private readonly kvMap = new Map<string, string>();
  private kvBytes = 0;
  private readonly kvQuotaBytes: number;
  private readonly gestures = new Map<bigint, number>();
  private readonly audioMeterSubscriptions = new Map<number, number>();
  private readonly remoteVideoSubscriptions = new Map<number, number>();
  private readonly voiceSessionSubscriptions = new Map<number, number>();
  private remoteVideoSnapshot: RemoteVideoTracksSnapshot = { callActive: false, tracks: [] };
  private voiceSessionSnapshot: VoiceSessionSnapshot = { ...EMPTY_VOICE_SESSION_SNAPSHOT, participants: [] };

  constructor(
    container: HTMLElement,
    private readonly manifest: CappManifest,
    private readonly sendToSandbox: (bytes: Uint8Array) => void,
    private readonly delegates: BrowserCapabilityDelegates = {},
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
        const tok = BigInt(Math.floor(Math.random() * 0x7fffffff) + 1);
        this.gestures.set(tok, Date.now());
        return tok;
      },
      bundleReader,
      imageProxyAllowlist: manifest.capabilities.image_proxy_allowlist,
      limits,
      sfuRemoteVideoEnabled: videoTileCapEnabled,
      resolveRemoteVideoStream: delegates.resolveRemoteVideoStream,
      onAttachRemoteVideo: delegates.onAttachRemoteVideo,
    });
    if (videoTileCapEnabled) {
      this.renderer.setAuthorizedRemoteVideoTracks([]);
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
          if (msg.methodId === 1) result = this.kvMap.get(key) ?? null;
          else if (msg.methodId === 2) {
            const val = String(payload.value ?? "");
            const prevLen = this.kvMap.get(key)?.length ?? 0;
            const nextBytes = this.kvBytes - prevLen + val.length;
            if (nextBytes > this.kvQuotaBytes) {
              throw Object.assign(new Error("KV quota exceeded"), { statusCode: CapStatus.QUOTA_EXCEEDED });
            }
            this.kvMap.set(key, val);
            this.kvBytes = nextBytes;
            result = true;
          } else if (msg.methodId === 3) {
            const prevLen = this.kvMap.get(key)?.length ?? 0;
            if (this.kvMap.delete(key)) this.kvBytes -= prevLen;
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
          if (this.delegates.getHostSession) {
            const raw = await this.delegates.getHostSession({ forceRefresh: false });
            result = typeof raw === "string" ? raw : raw.webAppData;
            break;
          }
          throw Object.assign(new Error("Auth delegate unavailable"), {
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
          if (!this.manifest.capabilities.chat_card_post) {
            throw Object.assign(new Error("chat_card_post disabled"), {
              statusCode: CapStatus.PERMISSION_DENIED,
            });
          }
          const issuedAt = this.gestures.get(msg.userGestureToken);
          this.gestures.delete(msg.userGestureToken);
          if (msg.userGestureToken === 0n || issuedAt === undefined || Date.now() - issuedAt > 5_000) {
            throw Object.assign(new Error("Valid user_gesture_token required"), {
              statusCode: CapStatus.GESTURE_REQUIRED,
            });
          }
          await this.delegates.postChatCard?.(
            (payload.card as Record<string, unknown>) ?? payload,
            `0x${msg.userGestureToken.toString(16)}`
          );
          result = { ok: true };
          break;
        }
        case CapId.MEDIA: {
          if (msg.methodId === 1) {
            if (!this.manifest.capabilities.sfu_audio_meter) {
              throw Object.assign(new Error("sfu_audio_meter disabled in manifest"), {
                statusCode: CapStatus.PERMISSION_DENIED,
              });
            }
            this.audioMeterSubscriptions.set(msg.reqId, 1);
            result = { subscribed: true };
            break;
          }
          if (msg.methodId === 2) {
            const issuedAt = this.gestures.get(msg.userGestureToken);
            this.gestures.delete(msg.userGestureToken);
            if (msg.userGestureToken === 0n || issuedAt === undefined || Date.now() - issuedAt > 5_000) {
              throw Object.assign(new Error("Valid user_gesture_token required for media picker"), {
                statusCode: CapStatus.GESTURE_REQUIRED,
              });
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
              const issuedAt = this.gestures.get(msg.userGestureToken);
              this.gestures.delete(msg.userGestureToken);
              if (msg.userGestureToken === 0n || issuedAt === undefined || Date.now() - issuedAt > 5_000) {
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
        case CapId.LOG:
          this.delegates.onLog?.(payload);
          return;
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
