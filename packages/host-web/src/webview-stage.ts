import type { CappManifest } from "@mezon/capp-bundle";
import { buildSandboxCsp } from "./sandbox-iframe.js";

export type WebViewStagePlacement = "stage" | "modal";

export class WebViewStageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebViewStageError";
  }
}

export interface WebViewStageSession {
  readonly appId: string;
  readonly instanceId: string;
  readonly placement: WebViewStagePlacement;
  readonly csp: string;
  readonly iframeAttrs: {
    readonly sandbox: "allow-scripts allow-pointer-lock";
    readonly allow: "fullscreen";
  };
  readonly webglEnabled: boolean;
  readonly webgpuEnabled: boolean;
  close(): void;
}

export interface OpenWebViewStageOptions {
  instanceId: string;
  manifest: CappManifest;
  placement?: string;
  replaceExisting?: boolean;
  onClose?: () => void;
}

/**
 * Isolated Stage/Modal host manager for `"ui_mode": "webview"` game & 3D engine capps.
 * Enforces stage/modal-only placement (never inline in chat) and a strict single-active-stage limit.
 */
export class WebViewStageManager {
  private activeSession: (WebViewStageSession & { closed: boolean }) | null = null;

  get current(): WebViewStageSession | null {
    return this.activeSession && !this.activeSession.closed ? this.activeSession : null;
  }

  open(opts: OpenWebViewStageOptions): WebViewStageSession {
    if (opts.manifest.ui_mode !== "webview") {
      throw new WebViewStageError(
        `WebViewStageManager requires ui_mode='webview', got '${opts.manifest.ui_mode}'`
      );
    }

    const placement = opts.placement ?? opts.manifest.webview?.presentation ?? "stage";
    if (placement !== "stage" && placement !== "modal") {
      throw new WebViewStageError(
        `Invalid webview placement '${placement}': inline placement is forbidden; use 'stage' or 'modal'`
      );
    }

    if (this.current) {
      if (!opts.replaceExisting) {
        throw new WebViewStageError(
          `Single-active WebView stage limit reached (${this.current.appId} is active)`
        );
      }
      this.current.close();
    }

    const session: WebViewStageSession & { closed: boolean } = {
      appId: opts.manifest.id,
      instanceId: opts.instanceId,
      placement,
      csp: buildSandboxCsp({ enableWasm: true, allowWebViewMedia: true }),
      iframeAttrs: {
        sandbox: "allow-scripts allow-pointer-lock",
        allow: "fullscreen",
      },
      webglEnabled: opts.manifest.webview?.webgl ?? true,
      webgpuEnabled: opts.manifest.webview?.webgpu ?? false,
      closed: false,
      close: () => {
        if (session.closed) return;
        session.closed = true;
        if (this.activeSession === session) {
          this.activeSession = null;
        }
        opts.onClose?.();
      },
    };

    this.activeSession = session;
    return session;
  }

  closeActive(): void {
    this.current?.close();
  }
}
