import {
  CapId,
  type VoiceRoomJoinOptions,
  type VoiceSessionSnapshot,
} from "@mezon/capp-wire";
import { CappRuntime, type HostBridge, type HostSnapshot } from "@mezon/capp-runtime";
import { createAutoSessionClient, type HostSessionAssertion } from "./host-auth.js";
import { RetainedReconciler } from "./reconciler.js";
import type { VNode } from "./jsx-runtime.js";
import type {
  AppContext,
  AudioMeterSample,
  AutoSessionOptions,
  Capabilities,
  ComputeCapability,
  HostInfo,
  HostPlatform,
  MediaPickResult,
  NetRequestInit,
  NetResponse,
  PermissionRequestResult,
  PermissionScope,
  PermissionStatus,
  PurchaseReceipt,
  RemoteVideoTracksSnapshot,
  ScopedChannel,
  ScopedUser,
  WalletEnabledStatus,
  WalletSendTokenRequest,
  WalletTransferReceipt,
} from "./types.js";

export interface AppAuthConfig extends AutoSessionOptions {
  /** Automatically authenticate using the Mezon host session when the app mounts (default `true` when `auth` is provided). */
  autoLogin?: boolean;
}

export interface AppDefinition {
  auth?: AppAuthConfig;
  setup(ctx: AppContext): () => VNode;
}

export interface HostMountConfig {
  instanceId: string;
  platform: HostPlatform;
  hostVersion: string;
  supportedFeatures?: string[];
  user: ScopedUser;
  channel: ScopedChannel;
  initialHost?: Partial<HostSnapshot>;
  bridge: HostBridge;
}

export interface MountedCapp {
  runtime: CappRuntime;
  dispose: () => void;
}

const B64_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1]! : 0;
    const b2 = has2 ? bytes[i + 2]! : 0;
    const trip = (b0 << 16) | (b1 << 8) | b2;
    out += B64_ALPHA[(trip >> 18) & 63]!;
    out += B64_ALPHA[(trip >> 12) & 63]!;
    out += has1 ? B64_ALPHA[(trip >> 6) & 63]! : "=";
    out += has2 ? B64_ALPHA[trip & 63]! : "=";
  }
  return out;
}

function decodeBase64(b64: string): Uint8Array {
  if (typeof b64 !== "string") {
    throw new Error("Invalid base64 input");
  }
  const clean = b64.replace(/=+$/, "");
  const padLen = b64.length - clean.length;
  if (padLen > 2 || clean.length % 4 === 1) {
    throw new Error("Invalid base64 input length");
  }
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let j = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_ALPHA.indexOf(clean[i]!);
    const c1 = B64_ALPHA.indexOf(clean[i + 1]!);
    const c2 = i + 2 < clean.length ? B64_ALPHA.indexOf(clean[i + 2]!) : 0;
    const c3 = i + 3 < clean.length ? B64_ALPHA.indexOf(clean[i + 3]!) : 0;
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new Error("Invalid base64 character");
    }
    const trip = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[j++] = (trip >> 16) & 0xff;
    if (i + 2 < clean.length) out[j++] = (trip >> 8) & 0xff;
    if (i + 3 < clean.length) out[j++] = trip & 0xff;
  }
  return out.subarray(0, j);
}

function createCapabilities(runtime: CappRuntime, features: ReadonlySet<string>): Capabilities {
  let cachedHostSession: HostSessionAssertion | null = null;
  let inFlightHostSession: Promise<HostSessionAssertion> | null = null;
  let hostSessionSeq = 0;

  const net: Capabilities["net"] = {
    fetch: (url: string, init?: NetRequestInit) =>
      runtime.callCapability<NetResponse>(CapId.NET, 1, { url, init }),
  };

  const auth: Capabilities["auth"] = {
    getToken: (options) => runtime.callCapability<string>(CapId.AUTH, 1, options),
    getHostSession: async (options) => {
      const forceRefresh = Boolean(options?.forceRefresh);
      const nowMs = Date.now();
      if (!forceRefresh && cachedHostSession && nowMs < cachedHostSession.expiresAtMs - 15_000) {
        return cachedHostSession;
      }
      if (inFlightHostSession) {
        const seqBefore = hostSessionSeq;
        if (!forceRefresh) {
          return inFlightHostSession;
        }
        await inFlightHostSession.catch(() => undefined);
        if (
          hostSessionSeq !== seqBefore &&
          cachedHostSession &&
          Date.now() < cachedHostSession.expiresAtMs - 15_000
        ) {
          return cachedHostSession;
        }
      }
      const pending = runtime
        .callCapability<HostSessionAssertion>(CapId.AUTH, 2, { forceRefresh })
        .then((res) => {
          cachedHostSession = res;
          hostSessionSeq += 1;
          return res;
        })
        .finally(() => {
          if (inFlightHostSession === pending) {
            inFlightHostSession = null;
          }
        });
      inFlightHostSession = pending;
      return pending;
    },
    createAutoSession: (options) => createAutoSessionClient(auth, net, options),
  };

  return {
    kv: {
      get: (key) => runtime.callCapability<string | null>(CapId.KV, 1, { key }),
      set: (key, value) => runtime.callCapability<void>(CapId.KV, 2, { key, value }),
      delete: (key) => runtime.callCapability<void>(CapId.KV, 3, { key }),
      listKeys: (prefix) => runtime.callCapability<string[]>(CapId.KV, 4, { prefix }),
      usageBytes: () => runtime.callCapability<number>(CapId.KV, 5, {}),
    },
    auth,
    net,
    chat: {
      canPostCard: () => features.has("chat_card_post"),
      postCard: (card, options) =>
        runtime.callCapability<void>(CapId.CHAT, 2, { card }, options.gestureToken),
      replyInteraction: (payload, options) =>
        runtime.callCapability<void>(CapId.CHAT, 3, { payload }, options.gestureToken),
      openDeepLink: (target) => runtime.callCapability<void>(CapId.CHAT, 4, { target }),
    },
    media: {
      isAudioMeterEnabled: () => features.has("sfu_audio_meter"),
      subscribeAudioMeter: (onSample) => {
        const sub = runtime.subscribeStream(CapId.MEDIA, 1, {}, (chunk) => {
          try {
            onSample(JSON.parse(chunk) as AudioMeterSample);
          } catch {
            // Ignore malformed stream sample
          }
        });
        return () => sub.cancel();
      },
      pickMedia: (options, opts) =>
        runtime.callCapability<MediaPickResult>(CapId.MEDIA, 2, options, opts.gestureToken),
      isRemoteVideoEnabled: () => features.has("sfu_remote_video") || features.has("sfu_voice_room"),
      getRemoteVideoTracks: () =>
        runtime.callCapability<RemoteVideoTracksSnapshot>(CapId.MEDIA, 3, {}),
      subscribeRemoteVideoTracks: (onUpdate) => {
        const sub = runtime.subscribeStream(CapId.MEDIA, 4, {}, (chunk) => {
          try {
            onUpdate(JSON.parse(chunk) as RemoteVideoTracksSnapshot);
          } catch {
            // Ignore malformed video track snapshot
          }
        });
        return () => sub.cancel();
      },
      isVoiceRoomEnabled: () => features.has("sfu_voice_room"),
      joinVoiceRoom: (options: VoiceRoomJoinOptions, opts: { gestureToken: string }) =>
        runtime.callCapability<VoiceSessionSnapshot>(
          CapId.MEDIA,
          5,
          {
            roomKey: options.roomKey,
            audio: options.audio ?? true,
            video: options.video ?? false,
          },
          opts.gestureToken
        ),
      leaveVoiceRoom: () => runtime.callCapability<VoiceSessionSnapshot>(CapId.MEDIA, 6, {}),
      setMicrophoneEnabled: (enabled: boolean, opts?: { gestureToken?: string }) =>
        runtime.callCapability<VoiceSessionSnapshot>(
          CapId.MEDIA,
          7,
          { enabled: Boolean(enabled) },
          enabled ? opts?.gestureToken : undefined
        ),
      setCameraEnabled: (enabled: boolean, opts?: { gestureToken?: string }) =>
        runtime.callCapability<VoiceSessionSnapshot>(
          CapId.MEDIA,
          8,
          { enabled: Boolean(enabled) },
          enabled ? opts?.gestureToken : undefined
        ),
      setScreenShareEnabled: (enabled: boolean, opts?: { gestureToken?: string }) =>
        runtime.callCapability<VoiceSessionSnapshot>(
          CapId.MEDIA,
          9,
          { enabled: Boolean(enabled) },
          enabled ? opts?.gestureToken : undefined
        ),
      subscribeVoiceSession: (onUpdate) => {
        const sub = runtime.subscribeStream(CapId.MEDIA, 10, {}, (chunk) => {
          try {
            onUpdate(JSON.parse(chunk) as VoiceSessionSnapshot);
          } catch {
            // Ignore malformed voice session snapshot
          }
        });
        return () => sub.cancel();
      },
      getVoiceSession: () => runtime.callCapability<VoiceSessionSnapshot>(CapId.MEDIA, 11, {}),
    },
    payments: {
      isAvailable: () => features.has("payments"),
      requestPurchase: (req, opts) =>
        runtime.callCapability<PurchaseReceipt>(CapId.PAYMENTS, 2, req, opts.gestureToken),
    },
    permissions: {
      query: (scopes) =>
        runtime.callCapability<{ grants: Record<string, PermissionStatus> }>(
          CapId.PERMISSIONS,
          1,
          scopes ? { scopes } : {}
        ),
      request: (scope: PermissionScope, opts: { gestureToken: string; reason?: string }) =>
        runtime.callCapability<PermissionRequestResult>(
          CapId.PERMISSIONS,
          2,
          opts.reason ? { scope, reason: opts.reason } : { scope },
          opts.gestureToken
        ),
      revoke: (scope: PermissionScope) =>
        runtime.callCapability<{ scope: PermissionScope; status: "prompt" }>(
          CapId.PERMISSIONS,
          3,
          { scope }
        ),
    },
    wallet: {
      isAvailable: () => features.has("wallet_send_token"),
      getStatus: () => runtime.callCapability<WalletEnabledStatus>(CapId.WALLET, 1, {}),
      sendToken: (req: WalletSendTokenRequest, opts: { gestureToken: string }) =>
        runtime.callCapability<WalletTransferReceipt>(CapId.WALLET, 2, req, opts.gestureToken),
    },
  };
}

function createComputeCapability(runtime: CappRuntime, features: ReadonlySet<string>): ComputeCapability {
  return {
    isAvailable: () => features.has("wasm_compute"),
    invoke: async (fnName: string, input: Uint8Array): Promise<Uint8Array> => {
      const res = await runtime.callCapability<{ outputBase64: string }>(CapId.COMPUTE, 1, {
        fnName,
        inputBase64: encodeBase64(input),
      });
      return decodeBase64(res.outputBase64);
    },
  };
}

function toHostInfo(
  snap: HostSnapshot,
  platform: HostPlatform,
  hostVersion: string,
  features: ReadonlySet<string>
): HostInfo {
  return {
    platform,
    viewport: snap.viewport,
    widthDp: snap.widthDp,
    heightDp: snap.heightDp,
    safeArea: snap.safeArea,
    theme: snap.theme,
    locale: snap.locale,
    dir: snap.dir,
    hostVersion,
    supports: (feature: string) => features.has(feature),
  };
}

export function mountApp(app: AppDefinition, config: HostMountConfig): MountedCapp {
  const runtime = new CappRuntime(config.bridge, config.initialHost);
  const features = new Set(config.supportedFeatures ?? []);
  const caps = createCapabilities(runtime, features);
  const autoAuth = app.auth ? caps.auth.createAutoSession(app.auth) : undefined;
  const compute = createComputeCapability(runtime, features);

  let hostInfo = toHostInfo(runtime.host, config.platform, config.hostVersion, features);

  const ctx: AppContext = {
    instanceId: config.instanceId,
    user: Object.freeze({ ...config.user }),
    channel: Object.freeze({ ...config.channel }),
    get host() {
      return hostInfo;
    },
    caps,
    ...(autoAuth ? { auth: autoAuth } : {}),
    compute,
    log: {
      debug: (m, meta) => runtime.log("debug", m, meta),
      info: (m, meta) => runtime.log("info", m, meta),
      warn: (m, meta) => runtime.log("warn", m, meta),
      error: (m, meta) => runtime.log("error", m, meta),
    },
    onMount: (cb) => runtime.onMount(cb),
    onHostUpdate: (cb) => {
      runtime.onHostUpdate((snap) => {
        hostInfo = toHostInfo(snap, config.platform, config.hostVersion, features);
        cb(hostInfo);
      });
    },
    onSuspend: (cb) => runtime.onSuspend(cb),
    onResume: (cb) => runtime.onResume(cb),
    onUnmount: (cb) => runtime.onUnmount(cb),
  };

  runtime.onHostUpdate((snap) => {
    hostInfo = toHostInfo(snap, config.platform, config.hostVersion, features);
  });

  if (autoAuth && app.auth?.autoLogin !== false) {
    runtime.onMount(() => {
      void autoAuth.ensureLoggedIn().catch(() => undefined);
    });
  }

  const renderFn = app.setup(ctx);
  const reconciler = new RetainedReconciler(runtime);
  const dispose = reconciler.mount(renderFn);

  // Register global sandbox mount entrypoint for QuickJS-ng / sandbox iframe harnesses
  return { runtime, dispose };
}

export function defineApp(app: AppDefinition): AppDefinition {
  // Attach auto-bootstrapping hook when bundled as an IIFE into a sandbox runtime
  const g = globalThis as Record<string, unknown>;
  g.__MEZON_APP_DEF__ = app;
  g.__MEZON_MOUNT__ = (config: HostMountConfig) => mountApp(app, config);
  return app;
}
