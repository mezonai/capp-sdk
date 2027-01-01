export const SANDBOX_CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' blob:; connect-src 'none'; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none';";

export function buildSandboxCsp(opts: { enableWasm?: boolean; allowWebViewMedia?: boolean } = {}): string {
  const enableWasm = opts.enableWasm ?? true;
  const scriptSrc = enableWasm ? "'self' 'wasm-unsafe-eval' blob:" : "'self' blob:";
  const imgSrc = opts.allowWebViewMedia ? "asset: blob: data:" : "'none'";
  const styleSrc = opts.allowWebViewMedia ? "'self' 'unsafe-inline'" : "'none'";
  return `default-src 'none'; script-src ${scriptSrc}; connect-src 'none'; img-src ${imgSrc}; style-src ${styleSrc}; base-uri 'none'; form-action 'none';`;
}

export const SANDBOX_IFRAME_ATTRS = {
  sandbox: "allow-scripts",
} as const;

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function buildSandboxIframeHtml(scriptSrc = "/sandbox.js"): string {
  return `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Mezon Sandbox</title></head>
  <body><script src="${escapeHtmlAttr(scriptSrc)}"></script></body>
</html>`;
}

export class SandboxWatchdog {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastPongAt = Date.now();

  constructor(
    private readonly timeoutMs: number,
    private readonly ping: () => void,
    private readonly onTimeout: () => void
  ) {}

  start(): void {
    if (this.timer) return;
    this.lastPongAt = Date.now();
    const interval = Math.max(10, Math.floor(this.timeoutMs / 2));
    this.timer = setInterval(() => {
      if (Date.now() - this.lastPongAt > this.timeoutMs) {
        this.stop();
        this.onTimeout();
        return;
      }
      this.ping();
    }, interval);
  }

  pong(): void {
    this.lastPongAt = Date.now();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
