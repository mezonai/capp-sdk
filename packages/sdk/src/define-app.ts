import { CapId } from "@mezon/miniapp-wire";
import { MiniAppRuntime, type HostBridge, type HostSnapshot } from "@mezon/miniapp-runtime";
import { RetainedReconciler } from "./reconciler.js";
import type { VNode } from "./jsx-runtime.js";
import type {
  AppContext,
  Capabilities,
  HostInfo,
  HostPlatform,
  NetRequestInit,
  NetResponse,
  ScopedChannel,
  ScopedUser,
} from "./types.js";

export interface AppDefinition {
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

export interface MountedMiniApp {
  runtime: MiniAppRuntime;
  dispose: () => void;
}

function createCapabilities(runtime: MiniAppRuntime): Capabilities {
  return {
    kv: {
      get: (key) => runtime.callCapability<string | null>(CapId.KV, 1, { key }),
      set: (key, value) => runtime.callCapability<void>(CapId.KV, 2, { key, value }),
      delete: (key) => runtime.callCapability<void>(CapId.KV, 3, { key }),
      listKeys: (prefix) => runtime.callCapability<string[]>(CapId.KV, 4, { prefix }),
      usageBytes: () => runtime.callCapability<number>(CapId.KV, 5, {}),
    },
    auth: {
      getToken: (options) => runtime.callCapability<string>(CapId.AUTH, 1, options),
    },
    net: {
      fetch: (url: string, init?: NetRequestInit) =>
        runtime.callCapability<NetResponse>(CapId.NET, 1, { url, init }),
    },
    chat: {
      canPostCard: () => true,
      postCard: (card, options) =>
        runtime.callCapability<void>(CapId.CHAT, 2, { card }, options.gestureToken),
      replyInteraction: (payload, options) =>
        runtime.callCapability<void>(CapId.CHAT, 3, { payload }, options.gestureToken),
      openDeepLink: (target) => runtime.callCapability<void>(CapId.CHAT, 4, { target }),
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

export function mountApp(app: AppDefinition, config: HostMountConfig): MountedMiniApp {
  const runtime = new MiniAppRuntime(config.bridge, config.initialHost);
  const features = new Set(config.supportedFeatures ?? []);
  const caps = createCapabilities(runtime);

  let hostInfo = toHostInfo(runtime.host, config.platform, config.hostVersion, features);

  const ctx: AppContext = {
    instanceId: config.instanceId,
    user: Object.freeze({ ...config.user }),
    channel: Object.freeze({ ...config.channel }),
    get host() {
      return hostInfo;
    },
    caps,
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
