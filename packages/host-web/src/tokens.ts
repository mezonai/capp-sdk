import { TokenId } from "@mezon/capp-wire";

export const SHADOW_STYLESHEET = `
:host {
  display: block;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: var(--mz-text-primary);
  background: transparent;
  box-sizing: border-box;
}
:host *, :host *::before, :host *::after {
  box-sizing: border-box;
}
:host([data-theme="light"]), :host {
  --mz-surface-canvas: #ffffff;
  --mz-surface-card: #f7f8fa;
  --mz-surface-elevated: #ffffff;
  --mz-surface-subtle: #eef0f4;
  --mz-text-primary: #111827;
  --mz-text-secondary: #374151;
  --mz-text-muted: #6b7280;
  --mz-text-on-accent: #ffffff;
  --mz-text-danger: #dc2626;
  --mz-border-subtle: #e5e7eb;
  --mz-border-strong: #9ca3af;
  --mz-border-focus: #2563eb;
  --mz-accent-primary: #2563eb;
  --mz-accent-secondary: #4f46e5;
  --mz-accent-soft: #dbeafe;
  --mz-status-success: #16a34a;
  --mz-status-warning: #d97706;
  --mz-status-danger: #dc2626;
  --mz-status-info: #0284c7;
}
:host([data-theme="dark"]) {
  --mz-surface-canvas: #0f172a;
  --mz-surface-card: #1e293b;
  --mz-surface-elevated: #334155;
  --mz-surface-subtle: #162032;
  --mz-text-primary: #f8fafc;
  --mz-text-secondary: #cbd5e1;
  --mz-text-muted: #94a3b8;
  --mz-text-on-accent: #ffffff;
  --mz-text-danger: #f87171;
  --mz-border-subtle: #334155;
  --mz-border-strong: #64748b;
  --mz-border-focus: #60a5fa;
  --mz-accent-primary: #3b82f6;
  --mz-accent-secondary: #6366f1;
  --mz-accent-soft: #1e3a8a;
  --mz-status-success: #4ade80;
  --mz-status-warning: #fbbf24;
  --mz-status-danger: #f87171;
  --mz-status-info: #38bdf8;
}
:host([data-theme="high-contrast"]) {
  --mz-surface-canvas: #000000;
  --mz-surface-card: #000000;
  --mz-surface-elevated: #111111;
  --mz-surface-subtle: #1a1a1a;
  --mz-text-primary: #ffffff;
  --mz-text-secondary: #ffffff;
  --mz-text-muted: #e5e5e5;
  --mz-text-on-accent: #000000;
  --mz-text-danger: #ff6b6b;
  --mz-border-subtle: #ffffff;
  --mz-border-strong: #ffffff;
  --mz-border-focus: #ffff00;
  --mz-accent-primary: #00e5ff;
  --mz-accent-secondary: #ffff00;
  --mz-accent-soft: #222222;
  --mz-status-success: #00ff88;
  --mz-status-warning: #ffff00;
  --mz-status-danger: #ff6b6b;
  --mz-status-info: #00e5ff;
}
.mz-root { display: flex; flex-direction: column; width: 100%; }
.mz-col { display: flex; flex-direction: column; }
.mz-row { display: flex; flex-direction: row; }
.mz-stack { display: grid; }
.mz-stack > * { grid-area: 1 / 1; }
.mz-divider { height: 1px; width: 100%; background: var(--mz-border-subtle); border: none; margin: 0; }
.mz-button {
  cursor: pointer;
  border-radius: 8px;
  padding: 8px 14px;
  font-weight: 600;
  border: 1px solid var(--mz-border-subtle);
  background: var(--mz-surface-elevated);
  color: var(--mz-text-primary);
}
.mz-button[data-variant="primary"] {
  background: var(--mz-accent-primary);
  color: var(--mz-text-on-accent);
  border-color: transparent;
}
.mz-button[data-variant="secondary"] {
  background: var(--mz-surface-subtle);
  color: var(--mz-text-primary);
}
.mz-button[data-variant="danger"] {
  background: var(--mz-status-danger);
  color: var(--mz-text-on-accent);
  border-color: transparent;
}
.mz-button:disabled { opacity: 0.5; cursor: not-allowed; }
.mz-input {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--mz-border-strong);
  background: var(--mz-surface-canvas);
  color: var(--mz-text-primary);
  font: inherit;
}
.mz-input:focus { outline: 2px solid var(--mz-border-focus); outline-offset: 1px; }
.mz-scroll-list { overflow-y: auto; display: flex; flex-direction: column; }
.mz-surface2d { display: block; width: 100%; height: 200px; }
.mz-video-tile {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--mz-surface-subtle);
  object-fit: cover;
}
.mz-video-tile[data-mirror="true"] { transform: scaleX(-1); }
`;

export function tokenSurfaceColor(tokenId: number): string | undefined {
  switch (tokenId) {
    case TokenId.SURFACE_CANVAS: return "var(--mz-surface-canvas)";
    case TokenId.SURFACE_CARD: return "var(--mz-surface-card)";
    case TokenId.SURFACE_ELEVATED: return "var(--mz-surface-elevated)";
    case TokenId.SURFACE_SUBTLE: return "var(--mz-surface-subtle)";
    default: return undefined;
  }
}

export function tokenTextColor(tokenId: number): string | undefined {
  switch (tokenId) {
    case TokenId.TEXT_PRIMARY: return "var(--mz-text-primary)";
    case TokenId.TEXT_SECONDARY: return "var(--mz-text-secondary)";
    case TokenId.TEXT_MUTED: return "var(--mz-text-muted)";
    case TokenId.TEXT_ON_ACCENT: return "var(--mz-text-on-accent)";
    case TokenId.TEXT_DANGER:
    case TokenId.STATUS_DANGER: return "var(--mz-text-danger)";
    case TokenId.STATUS_SUCCESS: return "var(--mz-status-success)";
    case TokenId.STATUS_WARNING: return "var(--mz-status-warning)";
    case TokenId.STATUS_INFO: return "var(--mz-status-info)";
    default: return undefined;
  }
}

export function tokenBorderColor(tokenId: number): string | undefined {
  switch (tokenId) {
    case TokenId.BORDER_SUBTLE: return "var(--mz-border-subtle)";
    case TokenId.BORDER_STRONG: return "var(--mz-border-strong)";
    case TokenId.BORDER_FOCUS: return "var(--mz-border-focus)";
    default: return undefined;
  }
}
