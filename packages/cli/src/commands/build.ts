import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import {
  packMza,
  validateManifest,
  type BundleInputFile,
  type CappManifest,
} from "@mezon/capp-bundle";

export interface BuildResult {
  manifest: CappManifest;
  bundleJsPath: string;
  mzaPath: string;
  mzaBytes: Uint8Array;
}

function collectFiles(rootDir: string, dirPath: string, out: BundleInputFile[]): void {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectFiles(rootDir, full, out);
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, full).replace(/\\/g, "/");
      out.push({ path: rel, data: new Uint8Array(fs.readFileSync(full)) });
    }
  }
}

export async function buildProject(projectDir: string, outFile?: string): Promise<BuildResult> {
  const manifestPath = path.join(projectDir, "mezon.app.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing mezon.app.json in ${projectDir}`);
  }
  const manifest = validateManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")));

  const outJsPath = path.join(projectDir, manifest.entry);
  fs.mkdirSync(path.dirname(outJsPath), { recursive: true });

  const isHtmlWebViewEntry = manifest.ui_mode === "webview" && manifest.entry.endsWith(".html");
  const files: BundleInputFile[] = [];

  if (isHtmlWebViewEntry) {
    const htmlSrc = path.join(projectDir, manifest.entry);
    if (!fs.existsSync(htmlSrc)) {
      throw new Error(`Missing webview entry HTML file: ${manifest.entry}`);
    }
    files.push({
      path: manifest.entry,
      data: new Uint8Array(fs.readFileSync(htmlSrc)),
      compress: true,
    });
  } else {
    const entrySourceCandidates = [
      path.join(projectDir, "src/app.tsx"),
      path.join(projectDir, "src/app.ts"),
      path.join(projectDir, "src/index.tsx"),
      path.join(projectDir, "src/index.ts"),
    ];
    const entrySrc = entrySourceCandidates.find((p) => fs.existsSync(p));
    if (!entrySrc) {
      throw new Error(`No src/app.tsx or src/index.tsx entry found in ${projectDir}`);
    }

    const here = path.dirname(fileURLToPath(import.meta.url));
    const hoistedParent = path.resolve(here, "../../../../..");
    const candidateNodeModules = [
      path.join(projectDir, "node_modules"),
      path.resolve(here, "../../../node_modules"),
      ...(path.basename(hoistedParent) === "node_modules" ? [hoistedParent] : []),
      path.resolve(here, "../../../../../node_modules"),
    ];
    const nodePaths = Array.from(new Set(candidateNodeModules.filter((p) => fs.existsSync(p))));

    await esbuild.build({
      entryPoints: [entrySrc],
      outfile: outJsPath,
      absWorkingDir: projectDir,
      nodePaths,
      bundle: true,
      format: "iife",
      globalName: "__MEZON_CAPP__",
      platform: "neutral",
      mainFields: ["module", "main"],
      target: "es2022",
      jsx: "automatic",
      jsxImportSource: "@mezon/capp-sdk",
      minify: false,
      sourcemap: false,
      legalComments: "none",
    });

    files.push({
      path: manifest.entry,
      data: new Uint8Array(fs.readFileSync(outJsPath)),
      compress: true,
    });
  }

  if (manifest.integrity?.wasm_compute) {
    const wasmPath = path.join(projectDir, manifest.integrity.wasm_compute);
    if (!fs.existsSync(wasmPath)) {
      throw new Error(`Missing declared wasm_compute module: ${manifest.integrity.wasm_compute}`);
    }
    const wasmBytes = new Uint8Array(fs.readFileSync(wasmPath));
    if (
      wasmBytes.byteLength < 8 ||
      wasmBytes[0] !== 0x00 ||
      wasmBytes[1] !== 0x61 ||
      wasmBytes[2] !== 0x73 ||
      wasmBytes[3] !== 0x6d
    ) {
      throw new Error(`Invalid Core Wasm magic bytes in ${manifest.integrity.wasm_compute}`);
    }
    files.push({ path: manifest.integrity.wasm_compute, data: wasmBytes, compress: true });
  }

  collectFiles(projectDir, path.join(projectDir, "assets"), files);

  const mzaBytes = packMza(manifest, files);
  const mzaPath = outFile
    ? path.resolve(projectDir, outFile)
    : path.join(projectDir, "dist", `${manifest.id}.mza`);
  fs.mkdirSync(path.dirname(mzaPath), { recursive: true });
  fs.writeFileSync(mzaPath, mzaBytes);

  return { manifest, bundleJsPath: outJsPath, mzaPath, mzaBytes };
}
