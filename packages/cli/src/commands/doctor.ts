import fs from "node:fs";
import path from "node:path";
import { clampHostBudgets, openMza, validateManifest } from "@mezon/capp-bundle";

export interface DoctorFinding {
  severity: "error" | "warn";
  code: string;
  message: string;
  file?: string;
}

export interface DoctorReport {
  ok: boolean;
  findings: DoctorFinding[];
}

const BANNED_GLOBALS = [
  { name: "window", re: /\bwindow\b/ },
  { name: "document", re: /\bdocument\b/ },
  { name: "globalFetch", re: /(?<!\.)\bfetch\s*\(/ },
  { name: "eval", re: /\beval\s*\(/ },
  { name: "Function", re: /\bnew\s+Function\b/ },
  { name: "XMLHttpRequest", re: /\bXMLHttpRequest\b/ },
  { name: "WebSocket", re: /\bnew\s+WebSocket\b/ },
  { name: "RTCPeerConnection", re: /\b(?:RTCPeerConnection|webkitRTCPeerConnection)\b/ },
  { name: "getUserMedia", re: /\bgetUserMedia\b/ },
];

const AMBIENT_CAPS_IMPORT_RE = /import\s*\{[^}]*\bcaps\b[^}]*\}\s*from\s*["']@mezon\/capp-sdk["']/;
const HEX_COLOR_RE = /["']#[0-9a-fA-F]{3,8}["']/;
const VIDEO_TILE_RE = /<videoTile\b/;

function scanFiles(dir: string, exts: string[], out: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanFiles(full, exts, out);
    } else if (exts.some((e) => entry.name.endsWith(e))) {
      out.push(full);
    }
  }
}

export function runDoctor(projectDir: string): DoctorReport {
  const findings: DoctorFinding[] = [];
  const manifestPath = path.join(projectDir, "mezon.app.json");

  let manifest: ReturnType<typeof validateManifest> | undefined;
  if (!fs.existsSync(manifestPath)) {
    findings.push({
      severity: "error",
      code: "MISSING_MANIFEST",
      message: "mezon.app.json not found",
      file: "mezon.app.json",
    });
  } else {
    try {
      const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
      if (!raw.min_host_version) {
        findings.push({
          severity: "error",
          code: "MISSING_MIN_HOST_VERSION",
          message: "mezon.app.json is missing min_host_version",
          file: "mezon.app.json",
        });
      }
      manifest = validateManifest(raw);
    } catch (err) {
      findings.push({
        severity: "error",
        code: "INVALID_MANIFEST",
        message: String(err),
        file: "mezon.app.json",
      });
    }
  }

  const allowDomForWebView = manifest?.ui_mode === "webview";

  const srcFiles: string[] = [];
  scanFiles(path.join(projectDir, "src"), [".ts", ".tsx"], srcFiles);
  let usesVideoTile = false;

  for (const file of srcFiles) {
    const rel = path.relative(projectDir, file);
    const code = fs.readFileSync(file, "utf8");
    if (VIDEO_TILE_RE.test(code)) {
      usesVideoTile = true;
    }

    if (AMBIENT_CAPS_IMPORT_RE.test(code)) {
      findings.push({
        severity: "error",
        code: "AMBIENT_CAPS_IMPORT",
        message: "Do not import global caps; use ctx.caps inside setup(ctx)",
        file: rel,
      });
    }

    if (!allowDomForWebView) {
      for (const bg of BANNED_GLOBALS) {
        if (bg.re.test(code)) {
          findings.push({
            severity: "error",
            code: `BANNED_GLOBAL_${bg.name.toUpperCase()}`,
            message: `Banned global '${bg.name}' referenced in sandbox source`,
            file: rel,
          });
        }
      }
    }

    if (HEX_COLOR_RE.test(code)) {
      findings.push({
        severity: "warn",
        code: "HARDCODED_COLOR",
        message: "Prefer semantic design tokens (surface, tone, border) instead of hardcoded hex colors",
        file: rel,
      });
    }

    if (code.includes("<For") && !code.includes("key=")) {
      findings.push({
        severity: "warn",
        code: "MISSING_KEY_IN_FOR",
        message: "Elements rendered inside <For> should declare stable key={...} props",
        file: rel,
      });
    }
  }

  if (manifest) {
    if (usesVideoTile && !manifest.capabilities.sfu_remote_video && !manifest.capabilities.sfu_voice_room) {
      findings.push({
        severity: "error",
        code: "MISSING_SFU_REMOTE_VIDEO_CAP",
        message: "<videoTile> requires capabilities.sfu_remote_video or capabilities.sfu_voice_room: true in mezon.app.json",
        file: "mezon.app.json",
      });
    }

    if (manifest.integrity?.wasm_compute) {
      const wasmPath = path.join(projectDir, manifest.integrity.wasm_compute);
      if (!fs.existsSync(wasmPath)) {
        findings.push({
          severity: "error",
          code: "MISSING_WASM_COMPUTE",
          message: `Declared wasm_compute file not found: ${manifest.integrity.wasm_compute}`,
          file: manifest.integrity.wasm_compute,
        });
      } else {
        const bytes = new Uint8Array(fs.readFileSync(wasmPath));
        if (bytes.byteLength < 8 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
          findings.push({
            severity: "error",
            code: "INVALID_WASM_MAGIC",
            message: `Invalid Core Wasm magic bytes in ${manifest.integrity.wasm_compute}`,
            file: manifest.integrity.wasm_compute,
          });
        }
      }
    }

    const mzaPath = path.join(projectDir, "dist", `${manifest.id}.mza`);
    if (fs.existsSync(mzaPath)) {
      try {
        const bytes = new Uint8Array(fs.readFileSync(mzaPath));
        const reader = openMza(bytes, { requireDeveloperSig: false, requireRegistrySig: false });
        const budgets = clampHostBudgets(reader.manifest);
        const js = reader.readText(reader.manifest.entry);
        if (js.length > budgets.maxAssetBytes) {
          findings.push({
            severity: "error",
            code: "OVERSIZED_BUNDLE",
            message: `Bundle entry exceeds ${budgets.maxAssetBytes} bytes`,
            file: reader.manifest.entry,
          });
        }
      } catch (err) {
        findings.push({
          severity: "error",
          code: "INVALID_MZA_BUNDLE",
          message: String(err),
          file: path.relative(projectDir, mzaPath),
        });
      }
    }
  }

  return {
    ok: !findings.some((f) => f.severity === "error"),
    findings,
  };
}
