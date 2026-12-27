import crypto from "node:crypto";

// Ed25519 ASN.1 DER prefixes for interoperability with Rust ed25519-dalek raw 32-byte keys.
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export interface Ed25519KeyPairHex {
  keyIdHex: string;
  publicKeyHex: string;
  privateKeyHex: string;
}

export interface IntermediateRegistryKey {
  key_id_hex: string;
  public_key_hex: string;
}

export interface IntermediateKeyManifestBody {
  version: number;
  issued_at: number;
  expires_at: number;
  keys: IntermediateRegistryKey[];
}

export interface SignedIntermediateKeyManifest {
  body: IntermediateKeyManifestBody;
  root_signature_hex: string;
}

export interface RevocationEntry {
  app_id: string;
  max_revoked_version_code?: number;
  exact_version_code?: number;
  reason: string;
}

export interface RevocationListBody {
  version: number;
  issued_at: number;
  entries: RevocationEntry[];
}

export interface SignedRevocationList {
  body: RevocationListBody;
  signer_key_id_hex: string;
  signature_hex: string;
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
  return new Uint8Array(crypto.createHash("sha256").update(data).digest());
}

export function sha256Hex(data: Uint8Array): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function keyIdFromPublicKeyHex(publicKeyHex: string): Uint8Array {
  const pub = Buffer.from(publicKeyHex, "hex");
  if (pub.length !== 32) {
    throw new Error(`Ed25519 public key must be 32 bytes, got ${pub.length}`);
  }
  return sha256Bytes(pub).subarray(0, 16);
}

export function generateEd25519KeyPair(): Ed25519KeyPairHex {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spki = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const pkcs8 = privateKey.export({ type: "pkcs8", format: "der" }) as Buffer;
  const rawPub = spki.subarray(-32);
  const rawPriv = pkcs8.subarray(-32);
  const publicKeyHex = rawPub.toString("hex");
  const privateKeyHex = rawPriv.toString("hex");
  const keyIdHex = Buffer.from(keyIdFromPublicKeyHex(publicKeyHex)).toString("hex");
  return { keyIdHex, publicKeyHex, privateKeyHex };
}

export function signEd25519(message: Uint8Array, privateKeyHex: string): Uint8Array {
  const rawPriv = Buffer.from(privateKeyHex, "hex");
  if (rawPriv.length !== 32) {
    throw new Error(`Ed25519 private seed must be 32 bytes, got ${rawPriv.length}`);
  }
  const der = Buffer.concat([ED25519_PKCS8_PREFIX, rawPriv]);
  const keyObj = crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  return new Uint8Array(crypto.sign(null, message, keyObj));
}

export function verifyEd25519(
  message: Uint8Array,
  signature: Uint8Array,
  publicKeyHex: string
): boolean {
  if (signature.byteLength !== 64) return false;
  const rawPub = Buffer.from(publicKeyHex, "hex");
  if (rawPub.length !== 32) return false;
  const der = Buffer.concat([ED25519_SPKI_PREFIX, rawPub]);
  const keyObj = crypto.createPublicKey({ key: der, format: "der", type: "spki" });
  return crypto.verify(null, message, keyObj, signature);
}

export function canonicalJsonBytes(obj: unknown): Uint8Array {
  const sortDeep = (val: unknown): unknown => {
    if (Array.isArray(val)) return val.map(sortDeep);
    if (val && typeof val === "object") {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(val as Record<string, unknown>).sort()) {
        sorted[k] = sortDeep((val as Record<string, unknown>)[k]);
      }
      return sorted;
    }
    return val;
  };
  return new TextEncoder().encode(JSON.stringify(sortDeep(obj)));
}

export function signIntermediateKeyManifest(
  body: IntermediateKeyManifestBody,
  rootPrivateKeyHex: string
): SignedIntermediateKeyManifest {
  const sig = signEd25519(canonicalJsonBytes(body), rootPrivateKeyHex);
  return {
    body,
    root_signature_hex: Buffer.from(sig).toString("hex"),
  };
}

export function verifyIntermediateKeyManifest(
  manifest: SignedIntermediateKeyManifest,
  pinnedRootPublicKeyHex: string,
  nowUnixSec = Math.floor(Date.now() / 1000)
): Map<string, string> {
  const sig = Buffer.from(manifest.root_signature_hex, "hex");
  if (!verifyEd25519(canonicalJsonBytes(manifest.body), sig, pinnedRootPublicKeyHex)) {
    throw new Error("Invalid root signature on intermediate registry key manifest");
  }
  if (nowUnixSec > manifest.body.expires_at) {
    throw new Error("Intermediate registry key manifest has expired");
  }
  const map = new Map<string, string>();
  for (const k of manifest.body.keys) {
    const derived = Buffer.from(keyIdFromPublicKeyHex(k.public_key_hex)).toString("hex");
    if (derived !== k.key_id_hex) {
      throw new Error(`Key ID mismatch in intermediate key manifest: ${k.key_id_hex}`);
    }
    map.set(k.key_id_hex, k.public_key_hex);
  }
  return map;
}

export function signRevocationList(
  body: RevocationListBody,
  signerKeyIdHex: string,
  signerPrivateKeyHex: string
): SignedRevocationList {
  const sig = signEd25519(canonicalJsonBytes(body), signerPrivateKeyHex);
  return {
    body,
    signer_key_id_hex: signerKeyIdHex,
    signature_hex: Buffer.from(sig).toString("hex"),
  };
}

export function verifyRevocationList(
  list: SignedRevocationList,
  trustedRegistryKeys: Map<string, string>
): RevocationEntry[] {
  const pubHex = trustedRegistryKeys.get(list.signer_key_id_hex);
  if (!pubHex) {
    throw new Error(`Untrusted revocation signer key_id: ${list.signer_key_id_hex}`);
  }
  const sig = Buffer.from(list.signature_hex, "hex");
  if (!verifyEd25519(canonicalJsonBytes(list.body), sig, pubHex)) {
    throw new Error("Invalid signature on revocation list");
  }
  return list.body.entries;
}

export function findRevocationReason(
  entries: RevocationEntry[],
  appId: string,
  versionCode: number
): string | null {
  for (const entry of entries) {
    if (entry.app_id !== appId) continue;
    if (entry.exact_version_code !== undefined && entry.exact_version_code === versionCode) {
      return entry.reason;
    }
    if (
      entry.max_revoked_version_code !== undefined &&
      versionCode <= entry.max_revoked_version_code
    ) {
      return entry.reason;
    }
  }
  return null;
}
