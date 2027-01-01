import fs from "node:fs";
import path from "node:path";
import { clampHostBudgets, openMza, validateManifest } from "@mezon/capp-bundle";
import { inspectWasmBinary } from "../wasm-inspect.js";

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

const REQUIRED_WASM_EXPORTS = ["memory", "capp_alloc", "capp_mount", "capp_on_host_message"] as const;
const VIDEO_TILE_SRC_RE = /\b(?:NodeKind::VideoTile|MZA_NODE_VIDEO_TILE|<videoTile\b)/;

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

function inspectEntryWasm(
  bytes: Uint8Array,
  relFile: string,
  maxHeapMb: number,
  maxAssetBytes: number,
  findings: DoctorFinding[]
): void {
  if (bytes.byteLength > maxAssetBytes) {
    findings.push({
      severity: "error",
      code: "OVERSIZED_BUNDLE",
      message: `Bundle entry exceeds ${maxAssetBytes} bytes (${bytes.byteLength} bytes)`,
      file: relFile,
    });
  }
  let info: ReturnType<typeof inspectWasmBinary>;
  try {
    info = inspectWasmBinary(bytes);
  } catch (err) {
    findings.push({
      severity: "error",
      code: "INVALID_WASM_BINARY",
      message: String(err),
      file: relFile,
    });
    return;
  }
  if (!info.validMagic) {
    findings.push({
      severity: "error",
      code: "INVALID_WASM_MAGIC",
      message: `Invalid Core Wasm magic bytes in ${relFile}`,
      file: relFile,
    });
    return;
  }
  for (const imp of info.imports) {
    if (imp.module !== "mezon") {
      findings.push({
        severity: "error",
        code: "BANNED_WASM_IMPORT",
        message: `Forbidden Wasm import '${imp.module}.${imp.name}' (only module 'mezon' is allowed)`,
        file: relFile,
      });
    }
  }
  const exportNames = new Set(info.exports.map((e) => e.name));
  for (const req of REQUIRED_WASM_EXPORTS) {
    if (!exportNames.has(req)) {
      findings.push({
        severity: "error",
        code: "MISSING_WASM_EXPORT",
        message: `Missing required mezon_capp_v1 export '${req}'`,
        file: relFile,
      });
    }
  }
  const maxPages = maxHeapMb * 16; // 1 page = 64 KiB
  if (info.initialMemoryPages > maxPages) {
    findings.push({
      severity: "error",
      code: "OVERSIZED_WASM_MEMORY",
      message: `Initial Wasm memory (${info.initialMemoryPages} pages) exceeds tier ceiling (${maxPages} pages)`,
      file: relFile,
    });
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

  const srcFiles: string[] = [];
  scanFiles(path.join(projectDir, "src"), [".rs", ".c", ".cpp", ".cc", ".h", ".hpp", ".ts", ".tsx"], srcFiles);
  let usesVideoTile = false;
  for (const file of srcFiles) {
    const code = fs.readFileSync(file, "utf8");
    if (VIDEO_TILE_SRC_RE.test(code)) {
      usesVideoTile = true;
    }
  }

  if (manifest) {
    const budgets = clampHostBudgets(manifest);

    if (usesVideoTile && !manifest.capabilities.sfu_remote_video && !manifest.capabilities.sfu_voice_room) {
      findings.push({
        severity: "error",
        code: "MISSING_SFU_REMOTE_VIDEO_CAP",
        message: "VIDEO_TILE requires capabilities.sfu_remote_video or capabilities.sfu_voice_room: true in mezon.app.json",
        file: "mezon.app.json",
      });
    }

    if (manifest.ui_mode === "retained") {
      const entryPath = path.join(projectDir, manifest.entry);
      if (fs.existsSync(entryPath)) {
        const bytes = new Uint8Array(fs.readFileSync(entryPath));
        inspectEntryWasm(bytes, manifest.entry, budgets.maxHeapMb, budgets.maxAssetBytes, findings);
      }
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
        try {
          const info = inspectWasmBinary(bytes);
          if (!info.validMagic) {
            findings.push({
              severity: "error",
              code: "INVALID_WASM_MAGIC",
              message: `Invalid Core Wasm magic bytes in ${manifest.integrity.wasm_compute}`,
              file: manifest.integrity.wasm_compute,
            });
          } else if (info.imports.length > 0) {
            findings.push({
              severity: "error",
              code: "BANNED_COMPUTE_WASM_IMPORT",
              message: `wasm_compute module must have zero imports (found ${info.imports.map((i) => `${i.module}.${i.name}`).join(", ")})`,
              file: manifest.integrity.wasm_compute,
            });
          }
        } catch (err) {
          findings.push({
            severity: "error",
            code: "INVALID_WASM_COMPUTE",
            message: String(err),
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
        const mzaBudgets = clampHostBudgets(reader.manifest);
        const entryBytes = reader.readFile(reader.manifest.entry);
        if (reader.manifest.ui_mode === "retained") {
          inspectEntryWasm(
            entryBytes,
            reader.manifest.entry,
            mzaBudgets.maxHeapMb,
            mzaBudgets.maxAssetBytes,
            findings
          );
        } else if (entryBytes.byteLength > mzaBudgets.maxAssetBytes) {
          findings.push({
            severity: "error",
            code: "OVERSIZED_BUNDLE",
            message: `Bundle entry exceeds ${mzaBudgets.maxAssetBytes} bytes`,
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
