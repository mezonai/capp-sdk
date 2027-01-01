import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  packMza,
  validateManifest,
  type BundleInputFile,
  type CappManifest,
} from "@mezon/capp-bundle";

export interface BuildResult {
  manifest: CappManifest;
  entryPath: string;
  bundleJsPath: string;
  mzaPath: string;
  mzaBytes: Uint8Array;
}

function findMonorepoRoot(): string | null {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, "sdks/c/mezon_capp.h"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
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

function findCommand(cmd: string): string | null {
  try {
    const out = execFileSync("which", [cmd], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return out ? out.split("\n")[0]! : null;
  } catch {
    return null;
  }
}

function findWasmLinker(): { bin: string; extraArgs: string[] } {
  const wasmLd = findCommand("wasm-ld");
  if (wasmLd) {
    return { bin: wasmLd, extraArgs: [] };
  }
  try {
    const sysroot = execFileSync("rustc", ["--print", "sysroot"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (sysroot) {
      const stack = [sysroot];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
          const full = path.join(cur, ent.name);
          if (ent.isDirectory()) stack.push(full);
          else if (ent.isFile() && ent.name === "rust-lld") {
            return { bin: full, extraArgs: ["-flavor", "wasm"] };
          }
        }
      }
    }
  } catch {
    // rustc unavailable
  }
  throw new Error("No Wasm linker found: install lld (wasm-ld) or Rust toolchain (rust-lld)");
}

function parseCargoCrateName(cargoTomlPath: string): string {
  const text = fs.readFileSync(cargoTomlPath, "utf8");
  const pkgMatch = /\[package\]([\s\S]*?)(?:\n\[|$)/.exec(text);
  const block = pkgMatch ? pkgMatch[1]! : text;
  const nameMatch = /^\s*name\s*=\s*"([^"]+)"/m.exec(block);
  if (!nameMatch) {
    throw new Error(`Could not determine [package] name in ${cargoTomlPath}`);
  }
  return nameMatch[1]!.replace(/-/g, "_");
}

function atomicCopyFile(src: string, dst: string): void {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const tmpOut = `${dst}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    fs.copyFileSync(src, tmpOut);
    fs.renameSync(tmpOut, dst);
  } catch (err) {
    fs.rmSync(tmpOut, { force: true });
    throw err;
  }
}

function buildRustWasm(projectDir: string, outEntryPath: string, repoRoot: string | null): void {
  const absProject = path.resolve(projectDir);
  const cargoTomlPath = path.join(absProject, "Cargo.toml");
  const crateName = parseCargoCrateName(cargoTomlPath);
  const insideRepoRoot = repoRoot !== null && absProject.startsWith(repoRoot + path.sep);
  const targetDir = process.env.CARGO_TARGET_DIR
    ? path.resolve(process.env.CARGO_TARGET_DIR)
    : insideRepoRoot
      ? path.join(repoRoot, "target")
      : path.join(absProject, "target");

  execFileSync(
    "cargo",
    [
      "build",
      "--target",
      "wasm32-unknown-unknown",
      "--release",
      "--manifest-path",
      cargoTomlPath,
    ],
    {
      cwd: absProject,
      env: { ...process.env, CARGO_TARGET_DIR: targetDir },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  const builtWasm = path.join(targetDir, "wasm32-unknown-unknown", "release", `${crateName}.wasm`);
  if (!fs.existsSync(builtWasm)) {
    throw new Error(`Expected Rust Wasm output not found: ${builtWasm}`);
  }
  atomicCopyFile(builtWasm, outEntryPath);
}

function buildCWasm(projectDir: string, srcPath: string, outEntryPath: string, repoRoot: string | null): void {
  const isCpp = srcPath.endsWith(".cpp") || srcPath.endsWith(".cc") || srcPath.endsWith(".cxx");
  const compiler = findCommand(isCpp ? "clang++" : "clang");
  if (!compiler) {
    throw new Error(`Missing ${isCpp ? "clang++" : "clang"} compiler required to build ${srcPath}`);
  }
  const linker = findWasmLinker();
  const includeDirs: string[] = [];
  if (repoRoot && fs.existsSync(path.join(repoRoot, "sdks/c/mezon_capp.h"))) {
    includeDirs.push(path.join(repoRoot, "sdks/c"));
  }
  const localInclude = path.join(projectDir, "include");
  if (fs.existsSync(localInclude)) includeDirs.push(localInclude);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-c-wasm-"));
  try {
    const objPath = path.join(tmpDir, "app.o");
    const compileArgs = [
      "--target=wasm32",
      "-nostdlib",
      "-O2",
      "-mbulk-memory",
      ...(isCpp ? ["-std=c++17", "-fno-exceptions", "-fno-rtti"] : ["-std=c11"]),
      ...includeDirs.flatMap((d) => ["-I", d]),
      "-c",
      srcPath,
      "-o",
      objPath,
    ];
    execFileSync(compiler, compileArgs, {
      cwd: projectDir,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const tmpWasm = path.join(tmpDir, "app.wasm");
    const linkArgs = [
      ...linker.extraArgs,
      "--no-entry",
      "--export-dynamic",
      "--export-memory",
      "--strip-debug",
      "-z",
      "stack-size=262144",
      objPath,
      "-o",
      tmpWasm,
    ];
    execFileSync(linker.bin, linkArgs, {
      cwd: projectDir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    atomicCopyFile(tmpWasm, outEntryPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function assertWasmMagic(bytes: Uint8Array, label: string): void {
  if (
    bytes.byteLength < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d
  ) {
    throw new Error(`Invalid Core Wasm magic bytes in ${label}`);
  }
}

export async function buildProject(projectDir: string, outFile?: string): Promise<BuildResult> {
  const absProjectDir = path.resolve(projectDir);
  const manifestPath = path.join(absProjectDir, "mezon.app.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing mezon.app.json in ${absProjectDir}`);
  }
  const manifest = validateManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
  const repoRoot = findMonorepoRoot();

  const outEntryPath = path.join(absProjectDir, manifest.entry);
  fs.mkdirSync(path.dirname(outEntryPath), { recursive: true });

  const isHtmlWebViewEntry = manifest.ui_mode === "webview" && manifest.entry.endsWith(".html");
  const files: BundleInputFile[] = [];

  if (isHtmlWebViewEntry) {
    const htmlSrc = path.join(absProjectDir, manifest.entry);
    if (!fs.existsSync(htmlSrc)) {
      throw new Error(`Missing webview entry HTML file: ${manifest.entry}`);
    }
    files.push({
      path: manifest.entry,
      data: new Uint8Array(fs.readFileSync(htmlSrc)),
      compress: true,
    });
  } else {
    const cargoTomlPath = path.join(absProjectDir, "Cargo.toml");
    const cSrcCandidates = [
      path.join(absProjectDir, "src/app.c"),
      path.join(absProjectDir, "src/app.cpp"),
      path.join(absProjectDir, "src/app.cc"),
    ];
    const cSrc = cSrcCandidates.find((p) => fs.existsSync(p));

    if (fs.existsSync(cargoTomlPath)) {
      buildRustWasm(absProjectDir, outEntryPath, repoRoot);
    } else if (cSrc) {
      buildCWasm(absProjectDir, cSrc, outEntryPath, repoRoot);
    } else if (!fs.existsSync(outEntryPath)) {
      throw new Error(
        `No Cargo.toml, src/app.{c,cpp}, or prebuilt ${manifest.entry} found in ${absProjectDir}`
      );
    }

    const wasmBytes = new Uint8Array(fs.readFileSync(outEntryPath));
    assertWasmMagic(wasmBytes, manifest.entry);
    files.push({
      path: manifest.entry,
      data: wasmBytes,
      compress: true,
    });
  }

  if (manifest.integrity?.wasm_compute) {
    const wasmPath = path.join(absProjectDir, manifest.integrity.wasm_compute);
    if (!fs.existsSync(wasmPath)) {
      throw new Error(`Missing declared wasm_compute module: ${manifest.integrity.wasm_compute}`);
    }
    const wasmBytes = new Uint8Array(fs.readFileSync(wasmPath));
    assertWasmMagic(wasmBytes, manifest.integrity.wasm_compute);
    files.push({ path: manifest.integrity.wasm_compute, data: wasmBytes, compress: true });
  }

  collectFiles(absProjectDir, path.join(absProjectDir, "assets"), files);

  const mzaBytes = packMza(manifest, files);
  const mzaPath = outFile
    ? path.resolve(absProjectDir, outFile)
    : path.join(absProjectDir, "dist", `${manifest.id}.mza`);
  fs.mkdirSync(path.dirname(mzaPath), { recursive: true });
  fs.writeFileSync(mzaPath, mzaBytes);

  return { manifest, entryPath: outEntryPath, bundleJsPath: outEntryPath, mzaPath, mzaBytes };
}
