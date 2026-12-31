import crypto from "node:crypto";
import {
  parseMezonWebAppData,
  type HostSessionUser,
  type ParsedMezonWebAppData,
} from "@mezon/capp-wire";

export interface VerifiedMezonWebAppData {
  queryId: string;
  user: HostSessionUser;
  authDate: number;
  signature: string;
  hash: string;
}

export interface VerifyMezonWebAppDataOptions {
  /** Maximum age of auth_date in seconds (default 300). Set <= 0 to disable age checks. */
  maxAgeSec?: number;
  /** Override current unix timestamp in seconds (primarily for deterministic tests). */
  nowSec?: number;
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function constantTimeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length || bufA.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Generates Mezon Channel App `web_app_data` matching `mezon-api/server/api_channel_app.go`.
 */
export function generateMezonWebAppData(params: {
  user: { id: string | number; username: string; display_name?: string; avatar_url?: string };
  appToken: string;
  authDate?: number;
  queryId?: string;
}): string {
  if (!params.appToken) {
    throw new Error("appToken is required");
  }
  const authDate = String(params.authDate ?? Math.floor(Date.now() / 1000));
  const queryId = params.queryId ?? crypto.randomBytes(8).toString("hex");
  const userJson = JSON.stringify({
    id: params.user.id,
    username: params.user.username,
    avatar_url: params.user.avatar_url ?? "",
    display_name: params.user.display_name ?? params.user.username,
  });

  const sigKey = hmacSha256(params.appToken, "WebAppSignature");
  const sigHex = hmacSha256(sigKey, authDate).toString("hex");
  const signature = Buffer.from(sigHex, "utf8").toString("base64");

  const encodeGoQuery = (v: string): string =>
    encodeURIComponent(v).replace(/%20/g, "+");

  const strWebAppData = [
    `query_id=${encodeGoQuery(queryId)}`,
    `user=${encodeGoQuery(userJson)}`,
    `auth_date=${authDate}`,
    `signature=${encodeGoQuery(signature)}`,
  ].join("&");

  const dataKey = hmacSha256(params.appToken, "WebAppData");
  const hash = hmacSha256(dataKey, strWebAppData).toString("hex");
  return `${strWebAppData}&hash=${hash}`;
}

/**
 * Verifies Mezon `web_app_data` produced by `/mezon.api.Mezon/GenerateHashChannelApps`.
 */
export function verifyMezonWebAppData(
  webAppData: string,
  appToken: string,
  options: VerifyMezonWebAppDataOptions = {}
): VerifiedMezonWebAppData {
  if (!appToken) {
    throw new Error("appToken is required to verify web_app_data");
  }
  const parsed: ParsedMezonWebAppData = parseMezonWebAppData(webAppData);
  if (!parsed.dataCheckString || !parsed.hash || !parsed.signature || !parsed.authDate) {
    throw new Error("Malformed web_app_data: missing required signed fields");
  }
  if (!parsed.user.id) {
    throw new Error("Malformed web_app_data: missing user.id");
  }

  const dataKey = hmacSha256(appToken, "WebAppData");
  const expectedHash = hmacSha256(dataKey, parsed.dataCheckString).toString("hex");
  if (!constantTimeEqualUtf8(parsed.hash, expectedHash)) {
    throw new Error("Invalid web_app_data hash");
  }

  const sigKey = hmacSha256(appToken, "WebAppSignature");
  const expectedSigHex = hmacSha256(sigKey, String(parsed.authDate)).toString("hex");
  const expectedSignature = Buffer.from(expectedSigHex, "utf8").toString("base64");
  if (!constantTimeEqualUtf8(parsed.signature, expectedSignature)) {
    throw new Error("Invalid web_app_data signature");
  }

  const maxAgeSec = options.maxAgeSec ?? 300;
  if (maxAgeSec > 0) {
    const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
    if (parsed.authDate > nowSec + 60) {
      throw new Error("web_app_data auth_date is too far in the future");
    }
    if (nowSec - parsed.authDate > maxAgeSec) {
      throw new Error("web_app_data expired");
    }
  }

  return {
    queryId: parsed.queryId,
    user: parsed.user,
    authDate: parsed.authDate,
    signature: parsed.signature,
    hash: parsed.hash,
  };
}
