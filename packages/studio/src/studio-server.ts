import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  generateEd25519KeyPair,
  keyIdFromPublicKeyHex,
  openMza,
  signEd25519,
  signMza,
  validateManifest,
  verifyEd25519,
  type CappManifest,
  type Ed25519KeyPairHex,
} from "@mezon/capp-bundle";
import { buildProject, runDoctor } from "@mezon/capp-cli";
import { registerAppOnMezon } from "./mezon-rpc.js";
import { renderQrSvg } from "./qr.js";
import { renderStudioHtml } from "./studio-html.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(here, "../../../..");

const SLUG_RE = /^[a-zA-Z0-9._-]+$/;
const APP_ID_DIGITS_RE = /^\d+$/;
const MAX_JSON_BODY_BYTES = 24 * 1024 * 1024;
const MAX_MZA_BYTES = 16 * 1024 * 1024;

export interface PublicKeySummary {
  keyIdHex: string;
  publicKeyHex: string;
}

export interface StudioTemplateInfo {
  name: string;
  displayName: string;
  manifest: CappManifest;
}

export interface SignedBundleMeta {
  slug: string;
  displayName: string;
  manifest: CappManifest;
  sizeBytes: number;
  sha256Hex: string;
  devKeyIdHex: string;
  registryKeyIdHex?: string;
  mezonAppId?: string;
  createdAt: string;
  doctorWarnings: number;
}

export interface StudioServerOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  examplesDir?: string;
  publicUrl?: string;
  mezonFetcher?: typeof fetch;
  allowPrivateApiUrl?: boolean;
}

export interface StudioServerHandle {
  readonly url: string;
  readonly port: number;
  readonly lanUrls: string[];
  listen(port?: number, host?: string): Promise<string>;
  close(): Promise<void>;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_JSON_BODY_BYTES) {
        reject(new Error("Request body exceeds maximum size"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function detectLanIpv4Addresses(): string[] {
  const out: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === "IPv4" && !info.internal && info.address) {
        out.push(info.address);
      }
    }
  }
  return Array.from(new Set(out));
}

function validateKeyPair(raw: unknown): Ed25519KeyPairHex {
  if (!raw || typeof raw !== "object") {
    throw new Error("keyPair must be an object");
  }
  const kp = raw as Record<string, unknown>;
  if (
    typeof kp.keyIdHex !== "string" ||
    !/^[0-9a-f]{32}$/i.test(kp.keyIdHex) ||
    typeof kp.publicKeyHex !== "string" ||
    !/^[0-9a-f]{64}$/i.test(kp.publicKeyHex) ||
    typeof kp.privateKeyHex !== "string" ||
    !/^[0-9a-f]{64}$/i.test(kp.privateKeyHex)
  ) {
    throw new Error("Invalid Ed25519KeyPairHex format (expected hex keyIdHex, publicKeyHex, privateKeyHex)");
  }
  const expectedKeyId = Buffer.from(keyIdFromPublicKeyHex(kp.publicKeyHex)).toString("hex");
  if (kp.keyIdHex.toLowerCase() !== expectedKeyId) {
    throw new Error("Ed25519 keyIdHex does not match publicKeyHex");
  }
  const probe = new TextEncoder().encode("mezon-studio-keypair-verify");
  const sig = signEd25519(probe, kp.privateKeyHex);
  if (!verifyEd25519(probe, sig, kp.publicKeyHex)) {
    throw new Error("Ed25519 privateKeyHex does not correspond to publicKeyHex");
  }
  return {
    keyIdHex: kp.keyIdHex.toLowerCase(),
    publicKeyHex: kp.publicKeyHex.toLowerCase(),
    privateKeyHex: kp.privateKeyHex.toLowerCase(),
  };
}

function copyTemplateWithoutArtifacts(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (
      entry.name === "dist" ||
      entry.name === "node_modules" ||
      entry.name === "target" ||
      entry.name === ".git" ||
      entry.name === "tsconfig.json"
    ) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTemplateWithoutArtifacts(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function replaceOriginInSources(dirPath: string, oldOrigins: string[], newOrigin: string): void {
  if (oldOrigins.length === 0 || !fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      replaceOriginInSources(full, oldOrigins, newOrigin);
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".ts") ||
        entry.name.endsWith(".tsx") ||
        entry.name.endsWith(".rs") ||
        entry.name.endsWith(".c") ||
        entry.name.endsWith(".cpp") ||
        entry.name.endsWith(".h"))
    ) {
      let text = fs.readFileSync(full, "utf8");
      let changed = false;
      for (const oldOrigin of oldOrigins) {
        if (text.includes(oldOrigin)) {
          text = text.replaceAll(oldOrigin, newOrigin);
          changed = true;
        }
      }
      if (changed) {
        fs.writeFileSync(full, text, "utf8");
      }
    }
  }
}

function slugify(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || `capp-${Date.now()}`;
}

function titleFromTemplateName(name: string): string {
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join(" ");
}

function buildDirectQrUrl(mzaUrl: string, meta: SignedBundleMeta): string {
  const p = new URLSearchParams();
  p.set("url", mzaUrl);
  if (meta.displayName) p.set("name", meta.displayName);
  p.set("sha256", meta.sha256Hex);
  return `https://mezon.ai/capp/install?${p.toString()}`;
}

export function createStudioServer(opts: StudioServerOptions = {}): StudioServerHandle {
  const dataDir = path.resolve(opts.dataDir ?? path.join(defaultRepoRoot, ".mezon-dev", "studio"));
  const bundlesDir = path.join(dataDir, "bundles");
  const examplesDir = path.resolve(opts.examplesDir ?? path.join(defaultRepoRoot, "examples"));
  fs.mkdirSync(bundlesDir, { recursive: true });

  const devKeyPath = path.join(dataDir, "dev.key.json");
  const regKeyPath = path.join(dataDir, "registry.key.json");

  let devKey: Ed25519KeyPairHex;
  if (fs.existsSync(devKeyPath)) {
    devKey = validateKeyPair(JSON.parse(fs.readFileSync(devKeyPath, "utf8")));
  } else {
    devKey = generateEd25519KeyPair();
    fs.writeFileSync(devKeyPath, JSON.stringify(devKey, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(devKeyPath, 0o600);
  }

  let registryKey: Ed25519KeyPairHex | null = null;
  if (fs.existsSync(regKeyPath)) {
    registryKey = validateKeyPair(JSON.parse(fs.readFileSync(regKeyPath, "utf8")));
  }

  const ensureRegistryKey = (): Ed25519KeyPairHex => {
    if (!registryKey) {
      registryKey = generateEd25519KeyPair();
      fs.writeFileSync(regKeyPath, JSON.stringify(registryKey, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      fs.chmodSync(regKeyPath, 0o600);
    }
    return registryKey;
  };

  const discoverTemplates = (): StudioTemplateInfo[] => {
    if (!fs.existsSync(examplesDir)) return [];
    const list: StudioTemplateInfo[] = [];
    for (const entry of fs.readdirSync(examplesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(examplesDir, entry.name, "mezon.app.json");
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const manifest = validateManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
        list.push({
          name: entry.name,
          displayName: titleFromTemplateName(entry.name),
          manifest,
        });
      } catch {
        // Ignore invalid template directories
      }
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
  };

  const listBundles = (): SignedBundleMeta[] => {
    if (!fs.existsSync(bundlesDir)) return [];
    const list: SignedBundleMeta[] = [];
    for (const entry of fs.readdirSync(bundlesDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".meta.json")) continue;
      try {
        const meta = JSON.parse(
          fs.readFileSync(path.join(bundlesDir, entry.name), "utf8")
        ) as SignedBundleMeta;
        if (SLUG_RE.test(meta.slug) && fs.existsSync(path.join(bundlesDir, `${meta.slug}.signed.mza`))) {
          list.push(meta);
        }
      } catch {
        // Ignore corrupt metadata file
      }
    }
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  };

  const readBundleMeta = (slug: string): SignedBundleMeta | null => {
    if (!SLUG_RE.test(slug)) return null;
    const metaPath = path.join(bundlesDir, `${slug}.meta.json`);
    const mzaPath = path.join(bundlesDir, `${slug}.signed.mza`);
    if (!fs.existsSync(metaPath) || !fs.existsSync(mzaPath)) return null;
    return JSON.parse(fs.readFileSync(metaPath, "utf8")) as SignedBundleMeta;
  };

  const writeBundle = (
    slug: string,
    signedBytes: Uint8Array,
    meta: SignedBundleMeta
  ): SignedBundleMeta => {
    fs.writeFileSync(path.join(bundlesDir, `${slug}.signed.mza`), signedBytes);
    fs.writeFileSync(path.join(bundlesDir, `${slug}.meta.json`), JSON.stringify(meta, null, 2) + "\n", "utf8");
    return meta;
  };

  const signAndVerifyBytes = (
    rawBytes: Uint8Array,
    includeRegistrySig: boolean
  ): { signedBytes: Uint8Array; verifiedManifest: CappManifest; sha256Hex: string; regKeyUsed?: Ed25519KeyPairHex } => {
    const regKeyUsed = includeRegistrySig ? ensureRegistryKey() : undefined;
    const signedBytes = signMza(rawBytes, {
      developerPrivateKeyHex: devKey.privateKeyHex,
      developerPublicKeyHex: devKey.publicKeyHex,
      ...(regKeyUsed
        ? {
            registryPrivateKeyHex: regKeyUsed.privateKeyHex,
            registryPublicKeyHex: regKeyUsed.publicKeyHex,
          }
        : {}),
    });

    const verified = openMza(signedBytes, {
      trustedDeveloperKeys: new Map([[devKey.keyIdHex, devKey.publicKeyHex]]),
      ...(regKeyUsed ? { trustedRegistryKeys: new Map([[regKeyUsed.keyIdHex, regKeyUsed.publicKeyHex]]) } : {}),
      requireDeveloperSig: true,
      requireRegistrySig: includeRegistrySig,
    });
    const sha256Hex = crypto.createHash("sha256").update(signedBytes).digest("hex");
    return { signedBytes, verifiedManifest: verified.manifest, sha256Hex, regKeyUsed };
  };

  const html = renderStudioHtml();
  let boundUrl = "";
  let boundPort = 0;
  let lanUrls: string[] = [];

  const getCandidateUrls = (reqHostHeader?: string): { candidateBaseUrls: string[]; defaultBaseUrl: string } => {
    const urls: string[] = [];
    if (opts.publicUrl) {
      urls.push(opts.publicUrl.replace(/\/+$/, ""));
    }
    for (const u of lanUrls) urls.push(u);
    if (reqHostHeader) {
      urls.push(`http://${reqHostHeader}`);
    }
    if (boundPort > 0) {
      urls.push(`http://127.0.0.1:${boundPort}`);
    }
    const deduped = Array.from(new Set(urls));
    const defaultBaseUrl =
      opts.publicUrl?.replace(/\/+$/, "") ||
      lanUrls[0] ||
      (reqHostHeader ? `http://${reqHostHeader}` : boundUrl);
    return { candidateBaseUrls: deduped, defaultBaseUrl };
  };

  const isLoopbackAddr = (addr?: string): boolean =>
    addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";

  const isLoopbackHostHeader = (hostHeader?: string): boolean => {
    if (!hostHeader) return false;
    try {
      const parsed = new URL(`http://${hostHeader}`);
      return (
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "[::1]"
      );
    } catch {
      return false;
    }
  };

  const isLoopbackOriginHeader = (originHeader: string): boolean => {
    try {
      const parsed = new URL(originHeader);
      return (
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "[::1]"
      );
    } catch {
      return false;
    }
  };

  const server = http.createServer(async (req, res) => {
    let u: URL;
    try {
      const safeHost = req.headers.host || "127.0.0.1";
      u = new URL(req.url ?? "/", `http://${safeHost}`);
    } catch {
      sendJson(res, 400, { error: "Malformed request URL or Host header" });
      return;
    }
    const pathname = u.pathname;
    const isApiRoute = pathname.startsWith("/api/");
    if (isApiRoute) {
      if (!isLoopbackAddr(req.socket.remoteAddress)) {
        sendJson(res, 403, { error: "Studio APIs are restricted to loopback clients" });
        return;
      }
      if (!isLoopbackHostHeader(req.headers.host)) {
        sendJson(res, 403, { error: "Forbidden non-loopback Host header" });
        return;
      }
      const secFetchSite = req.headers["sec-fetch-site"];
      if (typeof secFetchSite === "string" && secFetchSite !== "same-origin" && secFetchSite !== "none") {
        sendJson(res, 403, { error: "Forbidden cross-site Studio API request" });
        return;
      }
      const originHdr = req.headers.origin;
      if (typeof originHdr === "string" && !isLoopbackOriginHeader(originHdr)) {
        sendJson(res, 403, { error: "Forbidden cross-origin Studio API request" });
        return;
      }
      if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
        const ct = (req.headers["content-type"] ?? "").toLowerCase();
        if (!ct.startsWith("application/json")) {
          sendJson(res, 415, { error: "Expected Content-Type: application/json" });
          return;
        }
      }
    }

    if (req.method === "OPTIONS" && pathname.startsWith("/bundles/")) {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, HEAD, OPTIONS",
        "access-control-allow-headers": "content-type, authorization",
      });
      res.end();
      return;
    }

    if ((pathname === "/" || pathname === "/index.html") && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (pathname === "/health" && req.method === "GET") {
      const { defaultBaseUrl } = getCandidateUrls(req.headers.host);
      sendJson(res, 200, {
        ok: true,
        templates: discoverTemplates().map((t) => t.name),
        lanUrls,
        defaultBaseUrl,
      });
      return;
    }

    if (pathname === "/api/state" && req.method === "GET") {
      const { candidateBaseUrls, defaultBaseUrl } = getCandidateUrls(req.headers.host);
      const devSummary: PublicKeySummary = { keyIdHex: devKey.keyIdHex, publicKeyHex: devKey.publicKeyHex };
      const regSummary: PublicKeySummary | null = registryKey
        ? { keyIdHex: registryKey.keyIdHex, publicKeyHex: registryKey.publicKeyHex }
        : null;
      sendJson(res, 200, {
        templates: discoverTemplates(),
        bundles: listBundles(),
        keys: { dev: devSummary, registry: regSummary },
        candidateBaseUrls,
        defaultBaseUrl,
      });
      return;
    }

    if (pathname === "/api/qr.svg" && req.method === "GET") {
      const data = u.searchParams.get("data") ?? "";
      if (!data) {
        sendJson(res, 400, { error: "Missing 'data' query parameter" });
        return;
      }
      const byteLen = Buffer.byteLength(data, "utf8");
      if (byteLen > 666) {
        sendJson(res, 400, { error: `QR payload exceeds 666-byte Version 20 limit (${byteLen} bytes)` });
        return;
      }
      const sizeRaw = Number(u.searchParams.get("size") ?? 280);
      const size = Number.isFinite(sizeRaw) ? Math.max(120, Math.min(640, Math.floor(sizeRaw))) : 280;
      const svg = renderQrSvg(data, { size, margin: 4 });
      res.writeHead(200, {
        "content-type": "image/svg+xml; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(svg);
      return;
    }

    const bundleDownloadMatch = /^\/bundles\/([a-zA-Z0-9._-]+)\.signed\.mza$/.exec(pathname);
    if (bundleDownloadMatch && (req.method === "GET" || req.method === "HEAD")) {
      const slug = bundleDownloadMatch[1]!;
      const filePath = path.join(bundlesDir, `${slug}.signed.mza`);
      if (!SLUG_RE.test(slug) || !fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end("Bundle not found");
        return;
      }
      const bytes = fs.readFileSync(filePath);
      const headers: Record<string, string | number> = {
        "content-type": "application/vnd.mezon.capp",
        "content-length": bytes.byteLength,
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
      };
      if (u.searchParams.get("download") === "1") {
        headers["content-disposition"] = `attachment; filename="${slug}.signed.mza"`;
      }
      res.writeHead(200, headers);
      if (req.method === "HEAD") res.end();
      else res.end(bytes);
      return;
    }

    if (pathname === "/api/keys/export" && req.method === "GET") {
      const kind = u.searchParams.get("kind") === "registry" ? "registry" : "dev";
      const kp = kind === "registry" ? registryKey : devKey;
      if (!kp) {
        sendJson(res, 404, { error: "Registry key not generated yet" });
        return;
      }
      res.writeHead(200, {
        "content-type": "application/json",
        "content-disposition": `attachment; filename="${kind}.key.json"`,
      });
      res.end(JSON.stringify(kp, null, 2) + "\n");
      return;
    }

    if (pathname === "/api/keys/generate" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const kind = body.kind === "registry" ? "registry" : "dev";
        const kp = generateEd25519KeyPair();
        if (kind === "registry") {
          registryKey = kp;
          fs.writeFileSync(regKeyPath, JSON.stringify(kp, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
          fs.chmodSync(regKeyPath, 0o600);
        } else {
          devKey = kp;
          fs.writeFileSync(devKeyPath, JSON.stringify(kp, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
          fs.chmodSync(devKeyPath, 0o600);
        }
        sendJson(res, 200, { kind, keyIdHex: kp.keyIdHex, publicKeyHex: kp.publicKeyHex });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (pathname === "/api/keys/import" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const kind = body.kind === "registry" ? "registry" : "dev";
        const kp = validateKeyPair(body.keyPair);
        if (kind === "registry") {
          registryKey = kp;
          fs.writeFileSync(regKeyPath, JSON.stringify(kp, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
          fs.chmodSync(regKeyPath, 0o600);
        } else {
          devKey = kp;
          fs.writeFileSync(devKeyPath, JSON.stringify(kp, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
          fs.chmodSync(devKeyPath, 0o600);
        }
        sendJson(res, 200, { kind, keyIdHex: kp.keyIdHex, publicKeyHex: kp.publicKeyHex });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (pathname === "/api/build-and-sign" && req.method === "POST") {
      let tmpDir: string | null = null;
      try {
        const body = await readJsonBody(req);
        const templates = discoverTemplates();
        const tplName = typeof body.template === "string" ? body.template : "";
        const tpl = templates.find((t) => t.name === tplName);
        if (!tpl) {
          sendJson(res, 400, { error: `Unknown template '${tplName}'` });
          return;
        }

        const includeRegistrySig = Boolean(body.includeRegistrySig);
        const displayName =
          typeof body.displayName === "string" && body.displayName.trim()
            ? body.displayName.trim()
            : tpl.displayName;

        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mezon-studio-build-"));
        const projectCopy = path.join(tmpDir, tpl.name);
        copyTemplateWithoutArtifacts(path.join(examplesDir, tpl.name), projectCopy);

        const manifestPath = path.join(projectCopy, "mezon.app.json");
        const rawManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
        const origCaps = (rawManifest.capabilities ?? {}) as Record<string, unknown>;
        const origNet = Array.isArray(origCaps.network_allowlist)
          ? (origCaps.network_allowlist as string[])
          : [];

        if (typeof body.id === "string" && body.id.trim()) {
          rawManifest.id = body.id.trim();
        }
        if (typeof body.version === "string" && body.version.trim()) {
          rawManifest.version = body.version.trim();
        }
        if (body.versionCode !== undefined && body.versionCode !== "") {
          rawManifest.version_code = Number(body.versionCode);
        }

        if (typeof body.apiOrigin === "string" && body.apiOrigin.trim()) {
          let parsedOrigin: URL;
          try {
            parsedOrigin = new URL(body.apiOrigin.trim());
          } catch {
            sendJson(res, 400, { error: `Invalid apiOrigin URL: ${body.apiOrigin}` });
            return;
          }
          if (parsedOrigin.protocol !== "https:") {
            sendJson(res, 400, { error: "apiOrigin must use https:// (required by Capp network_allowlist)" });
            return;
          }
          const nextOrigin = parsedOrigin.origin;
          origCaps.network_allowlist = [nextOrigin];
          origCaps.auth_audiences = [nextOrigin];
          rawManifest.capabilities = origCaps;
          replaceOriginInSources(path.join(projectCopy, "src"), origNet, nextOrigin);
        }

        const validatedInputManifest = validateManifest(rawManifest);
        fs.writeFileSync(manifestPath, JSON.stringify(rawManifest, null, 2) + "\n", "utf8");

        // Rewrite relative mezon-capp-sdk path in copied Cargo.toml so temp builds resolve cleanly.
        const cargoTomlPath = path.join(projectCopy, "Cargo.toml");
        if (fs.existsSync(cargoTomlPath)) {
          const absSdkDir = path.join(defaultRepoRoot, "sdks/rust/mezon-capp-sdk");
          let cargoTxt = fs.readFileSync(cargoTomlPath, "utf8");
          cargoTxt = cargoTxt.replace(
            /(mezon-capp-sdk\s*=\s*\{\s*path\s*=\s*)"[^"]+"/g,
            `$1${JSON.stringify(absSdkDir)}`
          );
          fs.writeFileSync(cargoTomlPath, cargoTxt, "utf8");
        }

        const preDoctor = runDoctor(projectCopy);
        if (!preDoctor.ok) {
          sendJson(res, 400, {
            error: preDoctor.findings.map((f) => `${f.code}: ${f.message}`).join("; "),
            findings: preDoctor.findings,
          });
          return;
        }

        const unsignedOut = path.join(tmpDir, `${validatedInputManifest.id}.mza`);
        const built = await buildProject(projectCopy, unsignedOut);
        const signed = signAndVerifyBytes(built.mzaBytes, includeRegistrySig);

        const baseSlug = slugify(`${validatedInputManifest.id}-${validatedInputManifest.version}`);
        const slug = `${baseSlug}`;
        const meta: SignedBundleMeta = {
          slug,
          displayName,
          manifest: signed.verifiedManifest,
          sizeBytes: signed.signedBytes.byteLength,
          sha256Hex: signed.sha256Hex,
          devKeyIdHex: devKey.keyIdHex,
          ...(signed.regKeyUsed ? { registryKeyIdHex: signed.regKeyUsed.keyIdHex } : {}),
          createdAt: new Date().toISOString(),
          doctorWarnings: preDoctor.findings.filter((f) => f.severity === "warn").length,
        };
        writeBundle(slug, signed.signedBytes, meta);

        const { defaultBaseUrl } = getCandidateUrls(req.headers.host);
        const mzaUrl = `${defaultBaseUrl}/bundles/${encodeURIComponent(slug)}.signed.mza`;
        const qrUrl = buildDirectQrUrl(mzaUrl, meta);
        sendJson(res, 200, {
          bundle: meta,
          mzaUrl,
          qrUrl,
          qrSvg: renderQrSvg(qrUrl),
        });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      } finally {
        if (tmpDir) {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }
      return;
    }

    if (pathname === "/api/upload-and-sign" && req.method === "POST") {
      try {
        const body = await readJsonBody(req);
        const mzaBase64 = typeof body.mzaBase64 === "string" ? body.mzaBase64.trim() : "";
        if (!mzaBase64) {
          sendJson(res, 400, { error: "Missing mzaBase64 payload" });
          return;
        }
        const rawBytes = new Uint8Array(Buffer.from(mzaBase64, "base64"));
        if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_MZA_BYTES) {
          sendJson(res, 400, { error: `Invalid .mza byte size: ${rawBytes.byteLength}` });
          return;
        }

        const parsed = openMza(rawBytes, {
          requireDeveloperSig: false,
          requireRegistrySig: false,
        });
        for (const p of parsed.listPaths()) {
          parsed.readFile(p);
        }
        const includeRegistrySig = Boolean(body.includeRegistrySig);
        const signed = signAndVerifyBytes(rawBytes, includeRegistrySig);
        const filename = typeof body.filename === "string" ? body.filename : parsed.manifest.id;
        const displayName =
          typeof body.displayName === "string" && body.displayName.trim()
            ? body.displayName.trim()
            : filename.replace(/\.mza$/i, "");
        const slug = slugify(`${signed.verifiedManifest.id}-${signed.verifiedManifest.version}`);
        const meta: SignedBundleMeta = {
          slug,
          displayName,
          manifest: signed.verifiedManifest,
          sizeBytes: signed.signedBytes.byteLength,
          sha256Hex: signed.sha256Hex,
          devKeyIdHex: devKey.keyIdHex,
          ...(signed.regKeyUsed ? { registryKeyIdHex: signed.regKeyUsed.keyIdHex } : {}),
          createdAt: new Date().toISOString(),
          doctorWarnings: 0,
        };
        writeBundle(slug, signed.signedBytes, meta);

        const { defaultBaseUrl } = getCandidateUrls(req.headers.host);
        const mzaUrl = `${defaultBaseUrl}/bundles/${encodeURIComponent(slug)}.signed.mza`;
        const qrUrl = buildDirectQrUrl(mzaUrl, meta);
        sendJson(res, 200, {
          bundle: meta,
          mzaUrl,
          qrUrl,
          qrSvg: renderQrSvg(qrUrl),
        });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    const linkAppMatch = /^\/api\/bundles\/([a-zA-Z0-9._-]+)\/link-app$/.exec(pathname);
    if (linkAppMatch && req.method === "POST") {
      try {
        const slug = linkAppMatch[1]!;
        const meta = readBundleMeta(slug);
        if (!meta) {
          sendJson(res, 404, { error: "Bundle not found" });
          return;
        }
        const body = await readJsonBody(req);
        const appId = typeof body.appId === "string" ? body.appId.trim() : "";
        if (!APP_ID_DIGITS_RE.test(appId) || appId === "0") {
          sendJson(res, 400, { error: "Mezon App ID must be a positive numeric ID" });
          return;
        }
        meta.mezonAppId = appId;
        fs.writeFileSync(path.join(bundlesDir, `${slug}.meta.json`), JSON.stringify(meta, null, 2) + "\n", "utf8");
        const installUrl = `https://mezon.ai/app/install/${appId}`;
        sendJson(res, 200, {
          bundle: meta,
          appId,
          installUrl,
          qrSvg: renderQrSvg(installUrl),
        });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    const regMezonMatch = /^\/api\/bundles\/([a-zA-Z0-9._-]+)\/register-mezon$/.exec(pathname);
    if (regMezonMatch && req.method === "POST") {
      try {
        const slug = regMezonMatch[1]!;
        const meta = readBundleMeta(slug);
        if (!meta) {
          sendJson(res, 404, { error: "Bundle not found" });
          return;
        }
        const body = await readJsonBody(req);
        const apiUrl = typeof body.apiUrl === "string" ? body.apiUrl.trim() : "";
        const bearerToken = typeof body.bearerToken === "string" ? body.bearerToken.trim() : "";
        const { defaultBaseUrl } = getCandidateUrls(req.headers.host);
        const chosenBase =
          typeof body.baseUrl === "string" && body.baseUrl.trim()
            ? body.baseUrl.trim().replace(/\/+$/, "")
            : defaultBaseUrl;
        const appUrl = `${chosenBase}/bundles/${encodeURIComponent(slug)}.signed.mza`;
        const appname =
          (typeof body.appname === "string" && body.appname.trim()) ||
          meta.displayName ||
          meta.manifest.id;

        const created = await registerAppOnMezon({
          apiUrl,
          bearerToken,
          appname,
          appUrl,
          aboutMe: `Signed Capp ${meta.manifest.id} v${meta.manifest.version}`,
          fetcher: opts.mezonFetcher,
          allowPrivateApiUrl: opts.allowPrivateApiUrl,
        });

        meta.mezonAppId = created.id;
        fs.writeFileSync(path.join(bundlesDir, `${slug}.meta.json`), JSON.stringify(meta, null, 2) + "\n", "utf8");
        const installUrl = `https://mezon.ai/app/install/${created.id}`;
        sendJson(res, 200, {
          bundle: meta,
          appId: created.id,
          appToken: created.token,
          appUrl: created.appUrl || appUrl,
          installUrl,
          qrSvg: renderQrSvg(installUrl),
        });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    const delMatch = /^\/api\/bundles\/([a-zA-Z0-9._-]+)$/.exec(pathname);
    if (delMatch && req.method === "DELETE") {
      const slug = delMatch[1]!;
      if (!SLUG_RE.test(slug)) {
        sendJson(res, 400, { error: "Invalid slug" });
        return;
      }
      fs.rmSync(path.join(bundlesDir, `${slug}.signed.mza`), { force: true });
      fs.rmSync(path.join(bundlesDir, `${slug}.meta.json`), { force: true });
      sendJson(res, 200, { ok: true, slug });
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  return {
    get url() {
      return boundUrl;
    },
    get port() {
      return boundPort;
    },
    get lanUrls() {
      return [...lanUrls];
    },
    listen: async (port = opts.port ?? 4330, host = opts.host ?? "127.0.0.1") => {
      await new Promise<void>((resolve) => server.listen(port, host, resolve));
      const addr = server.address() as AddressInfo;
      boundPort = addr.port;
      lanUrls = detectLanIpv4Addresses().map((ip) => `http://${ip}:${boundPort}`);
      const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
      boundUrl = `http://${displayHost}:${boundPort}`;
      return boundUrl;
    },
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}
