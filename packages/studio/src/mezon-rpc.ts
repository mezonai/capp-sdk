import dns from "node:dns/promises";
import net from "node:net";

export interface AddAppParams {
  appname: string;
  appUrl: string;
  appLogo?: string;
  aboutMe?: string;
  role?: number;
  isShadow?: boolean;
}

export interface MezonAppRecord {
  id: string;
  appname: string;
  creatorId: string;
  applogo: string;
  isShadow: boolean;
  disableTimeSeconds: number;
  createTimeSeconds: number;
  token: string;
  role: number;
  about: string;
  appUrl: string;
}

export interface RegisterAppOnMezonOptions extends AddAppParams {
  apiUrl: string;
  bearerToken: string;
  fetcher?: typeof fetch;
  allowPrivateApiUrl?: boolean;
}

function writeVarint(out: number[], value: number | bigint): void {
  let v = typeof value === "bigint" ? value : BigInt(value >>> 0);
  if (v < 0n) {
    v = BigInt.asUintN(64, v);
  }
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
}

function writeStringField(out: number[], fieldNumber: number, value: string): void {
  if (!value) return;
  const bytes = new TextEncoder().encode(value);
  writeVarint(out, (fieldNumber << 3) | 2);
  writeVarint(out, bytes.length);
  for (const b of bytes) out.push(b);
}

function writeVarintField(out: number[], fieldNumber: number, value: number): void {
  if (!value) return;
  writeVarint(out, (fieldNumber << 3) | 0);
  writeVarint(out, value);
}

/** Encodes `mezon.api.AddAppRequest` matching verified proto field numbers (1,4,5,6,7,8). */
export function encodeAddAppRequest(req: AddAppParams): Uint8Array {
  const out: number[] = [];
  writeStringField(out, 1, req.appname);
  if (req.role) writeVarintField(out, 4, req.role);
  if (req.isShadow) writeVarintField(out, 5, 1);
  writeStringField(out, 6, req.appUrl);
  if (req.appLogo) writeStringField(out, 7, req.appLogo);
  if (req.aboutMe) writeStringField(out, 8, req.aboutMe);
  return new Uint8Array(out);
}

function readVarint(bytes: Uint8Array, pos: number): { value: bigint; nextPos: number } {
  let value = 0n;
  let shift = 0n;
  let cur = pos;
  while (cur < bytes.length) {
    const b = bytes[cur++]!;
    value |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return { value, nextPos: cur };
    }
    shift += 7n;
    if (shift >= 70n) {
      throw new Error("Malformed protobuf varint");
    }
  }
  throw new Error("Truncated protobuf varint");
}

function skipWireValue(bytes: Uint8Array, pos: number, wireType: number): number {
  switch (wireType) {
    case 0:
      return readVarint(bytes, pos).nextPos;
    case 1:
      if (pos + 8 > bytes.length) throw new Error("Truncated 64-bit wire field");
      return pos + 8;
    case 2: {
      const len = readVarint(bytes, pos);
      const next = len.nextPos + Number(len.value);
      if (next > bytes.length) throw new Error("Truncated length-delimited field");
      return next;
    }
    case 5:
      if (pos + 4 > bytes.length) throw new Error("Truncated 32-bit wire field");
      return pos + 4;
    default:
      throw new Error(`Unsupported protobuf wire type: ${wireType}`);
  }
}

/** Decodes `mezon.api.App` matching verified proto field numbers (1..11). */
export function decodeMezonApp(bytes: Uint8Array): MezonAppRecord {
  const rec: MezonAppRecord = {
    id: "0",
    appname: "",
    creatorId: "0",
    applogo: "",
    isShadow: false,
    disableTimeSeconds: 0,
    createTimeSeconds: 0,
    token: "",
    role: 0,
    about: "",
    appUrl: "",
  };

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pos = 0;
  while (pos < bytes.length) {
    const tag = readVarint(bytes, pos);
    pos = tag.nextPos;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);

    if (wireType === 0) {
      const v = readVarint(bytes, pos);
      pos = v.nextPos;
      if (fieldNum === 1) rec.id = BigInt.asIntN(64, v.value).toString();
      else if (fieldNum === 3) rec.creatorId = BigInt.asIntN(64, v.value).toString();
      else if (fieldNum === 5) rec.isShadow = v.value !== 0n;
      else if (fieldNum === 6) rec.disableTimeSeconds = Number(v.value & 0xffffffffn);
      else if (fieldNum === 7) rec.createTimeSeconds = Number(v.value & 0xffffffffn);
      else if (fieldNum === 9) rec.role = Number(BigInt.asIntN(32, v.value));
    } else if (wireType === 2) {
      const len = readVarint(bytes, pos);
      pos = len.nextPos;
      const end = pos + Number(len.value);
      if (end > bytes.length) throw new Error("Truncated protobuf string field");
      const str = decoder.decode(bytes.subarray(pos, end));
      pos = end;
      if (fieldNum === 2) rec.appname = str;
      else if (fieldNum === 4) rec.applogo = str;
      else if (fieldNum === 8) rec.token = str;
      else if (fieldNum === 10) rec.about = str;
      else if (fieldNum === 11) rec.appUrl = str;
    } else {
      pos = skipWireValue(bytes, pos, wireType);
    }
  }

  return rec;
}

function isBlockedRpcIp(rawIp: string): boolean {
  let ip = rawIp.trim().toLowerCase();
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    if (ip === "::" || ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80") || ip.startsWith("fec0") || ip.startsWith("ff")) {
      return true;
    }
    if (ip.startsWith("::ffff:")) {
      const inner = ip.slice("::ffff:".length);
      if (net.isIPv4(inner)) return isBlockedRpcIp(inner);
      return true;
    }
    if (ip.startsWith("64:ff9b:") || ip.startsWith("2002:") || ip.startsWith("2001:0:")) {
      return true;
    }
    return false;
  }
  return true;
}

function assertHttpOrHttpsUrl(raw: string, label: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error(`Invalid ${label}: ${raw}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`${label} must use http:// or https://`);
  }
  return u;
}

export async function registerAppOnMezon(opts: RegisterAppOnMezonOptions): Promise<MezonAppRecord> {
  const apiUrl = assertHttpOrHttpsUrl(opts.apiUrl, "Mezon API URL");
  if (!opts.allowPrivateApiUrl) {
    if (apiUrl.protocol !== "https:") {
      throw new Error("Mezon API URL must use https://");
    }
    const bareHost = apiUrl.hostname.replace(/^\[|\]$/g, "").split("%")[0]!;
    if (net.isIP(bareHost)) {
      if (isBlockedRpcIp(bareHost)) {
        throw new Error(`SSRF blocked private/reserved Mezon API host: ${apiUrl.hostname}`);
      }
    } else {
      const ips = await dns.lookup(bareHost, { all: true }).catch(() => []);
      if (ips.length === 0 || ips.some((r) => isBlockedRpcIp(r.address))) {
        throw new Error(`SSRF blocked DNS target for Mezon API URL: ${apiUrl.hostname}`);
      }
    }
  }
  assertHttpOrHttpsUrl(opts.appUrl, "Bundle App URL");
  const token = opts.bearerToken.trim();
  if (!token) {
    throw new Error("Mezon Bearer token is required");
  }
  const appname = opts.appname.trim();
  if (appname.length < 3 || appname.length > 64) {
    throw new Error("appname must be 3..64 characters");
  }

  const endpoint = `${apiUrl.origin}${apiUrl.pathname.replace(/\/$/, "")}/mezon.api.Mezon/AddApp`;
  const reqBytes = encodeAddAppRequest({
    appname,
    appUrl: opts.appUrl,
    appLogo: opts.appLogo,
    aboutMe: opts.aboutMe,
    role: opts.role,
    isShadow: opts.isShadow,
  });

  const doFetch = opts.fetcher ?? fetch;
  const resp = await doFetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/proto",
      accept: "application/proto",
      authorization: `Bearer ${token}`,
    },
    body: new Uint8Array(reqBytes),
  });

  const respBuf = new Uint8Array(await resp.arrayBuffer());
  if (!resp.ok) {
    throw new Error(`Mezon AddApp failed (HTTP ${resp.status})`);
  }

  return decodeMezonApp(respBuf);
}
