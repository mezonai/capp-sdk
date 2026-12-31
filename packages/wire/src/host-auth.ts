export interface HostSessionUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
}

export interface HostSessionAssertion {
  webAppData: string;
  queryId: string;
  authDate: number;
  expiresAtMs: number;
  user: HostSessionUser;
}

export interface ParsedMezonWebAppData {
  queryId: string;
  user: HostSessionUser;
  authDate: number;
  signature: string;
  hash: string;
  dataCheckString: string;
}

function decodeFormComponent(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, " "));
  } catch {
    return raw;
  }
}

export function parseMezonWebAppData(webAppData: string): ParsedMezonWebAppData {
  if (typeof webAppData !== "string" || !webAppData.trim()) {
    throw new Error("webAppData must be a non-empty string");
  }

  let queryId = "";
  let authDate = 0;
  let signature = "";
  let hash = "";
  let user: HostSessionUser = { id: "", username: "", displayName: "" };
  const withoutHashParts: string[] = [];

  let seenHash = false;
  for (const rawPart of webAppData.split("&")) {
    if (!rawPart) {
      throw new Error("Malformed webAppData: empty query segment");
    }
    const eqIdx = rawPart.indexOf("=");
    const rawKey = eqIdx >= 0 ? rawPart.slice(0, eqIdx) : rawPart;
    const rawVal = eqIdx >= 0 ? rawPart.slice(eqIdx + 1) : "";
    const key = decodeFormComponent(rawKey);
    const val = decodeFormComponent(rawVal);

    if (key === "hash") {
      if (seenHash) {
        throw new Error("Malformed webAppData: duplicate hash parameter");
      }
      seenHash = true;
      hash = val;
      continue;
    }
    withoutHashParts.push(rawPart);

    if (key === "query_id") {
      queryId = val;
    } else if (key === "auth_date") {
      const parsed = Number.parseInt(val, 10);
      authDate = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } else if (key === "signature") {
      signature = val;
    } else if (key === "user") {
      try {
        const obj = JSON.parse(val) as Record<string, unknown>;
        if (obj && typeof obj === "object") {
          const id =
            typeof obj.id === "number" || typeof obj.id === "string" ? String(obj.id) : "";
          const username = typeof obj.username === "string" ? obj.username : "";
          const rawDisplay =
            typeof obj.display_name === "string"
              ? obj.display_name
              : typeof obj.displayName === "string"
                ? obj.displayName
                : "";
          const rawAvatar =
            typeof obj.avatar_url === "string"
              ? obj.avatar_url
              : typeof obj.avatarUrl === "string"
                ? obj.avatarUrl
                : "";
          user = {
            id,
            username,
            displayName: rawDisplay || username || id,
            ...(rawAvatar ? { avatarUrl: rawAvatar } : {}),
          };
        }
      } catch {
        // Ignore malformed user JSON here; server HMAC verification will reject tampered payloads.
      }
    }
  }

  return {
    queryId,
    user,
    authDate,
    signature,
    hash,
    dataCheckString: withoutHashParts.join("&"),
  };
}

export function buildHostSessionAssertion(
  webAppData: string,
  fallbackUser?: { id?: string; username?: string; displayName?: string; avatarUrl?: string },
  ttlMs = 240_000,
  nowMs = Date.now()
): HostSessionAssertion {
  const parsed = parseMezonWebAppData(webAppData);
  const id = parsed.user.id || fallbackUser?.id || "";
  const username = parsed.user.username || fallbackUser?.username || "";
  const displayName =
    parsed.user.displayName || fallbackUser?.displayName || username || id || "Mezon User";
  const avatarUrl = parsed.user.avatarUrl || fallbackUser?.avatarUrl;
  const expiresAtMs = parsed.authDate > 0 ? parsed.authDate * 1000 + ttlMs : nowMs + ttlMs;

  return {
    webAppData,
    queryId: parsed.queryId,
    authDate: parsed.authDate,
    expiresAtMs,
    user: {
      id,
      username,
      displayName,
      ...(avatarUrl ? { avatarUrl } : {}),
    },
  };
}
