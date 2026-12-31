import {
  buildHostSessionAssertion,
  parseMezonWebAppData,
  type HostSessionAssertion,
  type HostSessionUser,
  type ParsedMezonWebAppData,
} from "@mezon/capp-wire";
import { createSignal } from "./signals.js";
import type {
  AuthCapability,
  AutoSessionClient,
  AutoSessionOptions,
  AutoSessionStatus,
  NetCapability,
  NetRequestInit,
  NetResponse,
} from "./types.js";

export {
  buildHostSessionAssertion,
  parseMezonWebAppData,
  type HostSessionAssertion,
  type HostSessionUser,
  type ParsedMezonWebAppData,
};

function hasHeaderCaseInsensitive(headers: Record<string, string>, targetLower: string): boolean {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === targetLower) return true;
  }
  return false;
}

function withAuthHeader(
  headers: Record<string, string> | undefined,
  headerName: string,
  headerValue: string
): Record<string, string> {
  const next: Record<string, string> = { ...(headers ?? {}) };
  if (!hasHeaderCaseInsensitive(next, headerName.toLowerCase())) {
    next[headerName] = headerValue;
  }
  return next;
}

export function createAutoSessionClient(
  auth: AuthCapability,
  net: NetCapability,
  options: AutoSessionOptions = {}
): AutoSessionClient {
  const [status, setStatus] = createSignal<AutoSessionStatus>("idle");
  const [error, setError] = createSignal<string | null>(null);
  const [hostSession, setHostSession] = createSignal<HostSessionAssertion | null>(null);

  const authHeaderName = options.authHeaderName?.trim() || "Authorization";
  const authScheme = options.authScheme?.trim() || (options.loginUrl ? "Bearer" : "MezonWebApp");
  const requestedBufferMs = Math.max(0, options.refreshBufferMs ?? 30_000);

  let cachedCredential: string | null = null;
  let cachedExpiresAtMs = 0;
  let inFlight: Promise<string> | null = null;
  let sessionEpoch = 0;
  let refreshSeq = 0;

  const isCacheValid = (nowMs = Date.now()): boolean => {
    if (!cachedCredential) return false;
    return nowMs < cachedExpiresAtMs;
  };

  const loginWithHostSession = async (forceRefresh: boolean, opEpoch: number): Promise<string> => {
    setStatus("authenticating");
    setError(null);
    try {
      const assertion = await auth.getHostSession({ forceRefresh });
      if (opEpoch !== sessionEpoch) {
        throw new Error("Session logged out during authentication");
      }
      setHostSession(assertion);

      const nowMs = Date.now();
      if (!options.loginUrl) {
        const ttl = Math.max(10_000, assertion.expiresAtMs - nowMs);
        const effectiveBuffer = Math.min(requestedBufferMs, Math.floor(ttl / 4));
        if (opEpoch !== sessionEpoch) {
          throw new Error("Session logged out during authentication");
        }
        cachedCredential = assertion.webAppData;
        cachedExpiresAtMs = assertion.expiresAtMs - effectiveBuffer;
        refreshSeq += 1;
        setStatus("authenticated");
        return cachedCredential;
      }

      const method = options.method ?? "POST";
      const reqBody = options.buildBody
        ? options.buildBody(assertion)
        : JSON.stringify({ webAppData: assertion.webAppData });
      const res = await net.fetch(options.loginUrl, {
        method,
        headers: { "Content-Type": "application/json" },
        body: reqBody,
      });

      if (opEpoch !== sessionEpoch) {
        throw new Error("Session logged out during authentication");
      }

      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Auto-login rejected with status ${res.status}`);
      }

      let accessToken = "";
      let expiresInSec = 300;
      if (options.parseResponse) {
        const extracted = options.parseResponse(res);
        accessToken = extracted.accessToken;
        if (
          typeof extracted.expiresInSec === "number" &&
          Number.isFinite(extracted.expiresInSec) &&
          extracted.expiresInSec > 0
        ) {
          expiresInSec = extracted.expiresInSec;
        }
      } else {
        const parsed = res.body ? (JSON.parse(res.body) as Record<string, unknown>) : {};
        const rawTok = parsed.accessToken ?? parsed.token ?? parsed.access_token;
        accessToken = typeof rawTok === "string" ? rawTok.trim() : "";
        const rawExp = parsed.expiresInSec ?? parsed.expiresIn ?? parsed.expires_in;
        if (typeof rawExp === "number" && Number.isFinite(rawExp) && rawExp > 0) {
          expiresInSec = rawExp;
        }
      }

      if (!accessToken) {
        throw new Error("Auto-login response missing accessToken");
      }

      if (opEpoch !== sessionEpoch) {
        throw new Error("Session logged out during authentication");
      }

      const ttlMs = expiresInSec * 1000;
      const effectiveBuffer = Math.min(requestedBufferMs, Math.floor(ttlMs / 4));
      cachedCredential = accessToken;
      cachedExpiresAtMs = Date.now() + ttlMs - effectiveBuffer;
      refreshSeq += 1;
      setStatus("authenticated");
      return accessToken;
    } catch (err) {
      if (opEpoch !== sessionEpoch) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      cachedCredential = null;
      cachedExpiresAtMs = 0;
      setError(msg);
      setStatus("error");
      throw err;
    }
  };

  const ensureCredentialInternal = async (
    forceRefresh: boolean,
    failedCredential?: string
  ): Promise<string> => {
    if (!forceRefresh && isCacheValid()) {
      return cachedCredential!;
    }
    if (forceRefresh && failedCredential !== undefined && isCacheValid() && cachedCredential !== failedCredential) {
      return cachedCredential!;
    }
    if (inFlight) {
      const seqBefore = refreshSeq;
      const existing = inFlight;
      if (!forceRefresh) {
        return existing;
      }
      await existing.catch(() => undefined);
      if (
        (failedCredential !== undefined && isCacheValid() && cachedCredential !== failedCredential) ||
        (refreshSeq !== seqBefore && isCacheValid())
      ) {
        return cachedCredential!;
      }
    }
    const opEpoch = sessionEpoch;
    const promise = loginWithHostSession(forceRefresh, opEpoch).finally(() => {
      if (inFlight === promise) {
        inFlight = null;
      }
    });
    inFlight = promise;
    return promise;
  };

  const ensureLoggedIn = async (opts?: { forceRefresh?: boolean }): Promise<string> =>
    ensureCredentialInternal(Boolean(opts?.forceRefresh));

  const authedFetch = async (url: string, init: NetRequestInit = {}): Promise<NetResponse> => {
    const callerSuppliedAuth = hasHeaderCaseInsensitive(
      init.headers ?? {},
      authHeaderName.toLowerCase()
    );
    const token = await ensureCredentialInternal(false);
    const res = await net.fetch(url, {
      ...init,
      headers: withAuthHeader(init.headers, authHeaderName, `${authScheme} ${token}`),
    });

    if (res.status === 401 && !callerSuppliedAuth) {
      const refreshedToken = await ensureCredentialInternal(true, token);
      return net.fetch(url, {
        ...init,
        headers: withAuthHeader(init.headers, authHeaderName, `${authScheme} ${refreshedToken}`),
      });
    }
    return res;
  };

  const logout = (): void => {
    sessionEpoch += 1;
    inFlight = null;
    cachedCredential = null;
    cachedExpiresAtMs = 0;
    setError(null);
    setStatus("idle");
  };

  return {
    status,
    error,
    hostSession,
    ensureLoggedIn,
    fetch: authedFetch,
    logout,
  };
}
