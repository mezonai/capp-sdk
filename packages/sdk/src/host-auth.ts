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

  const isCacheValid = (nowMs = Date.now()): boolean => {
    if (!cachedCredential) return false;
    return nowMs < cachedExpiresAtMs;
  };

  const loginWithHostSession = async (forceRefresh: boolean): Promise<string> => {
    setStatus("authenticating");
    setError(null);
    try {
      const assertion = await auth.getHostSession({ forceRefresh });
      setHostSession(assertion);

      const nowMs = Date.now();
      if (!options.loginUrl) {
        const ttl = Math.max(10_000, assertion.expiresAtMs - nowMs);
        const effectiveBuffer = Math.min(requestedBufferMs, Math.floor(ttl / 4));
        cachedCredential = assertion.webAppData;
        cachedExpiresAtMs = assertion.expiresAtMs - effectiveBuffer;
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

      const ttlMs = expiresInSec * 1000;
      const effectiveBuffer = Math.min(requestedBufferMs, Math.floor(ttlMs / 4));
      cachedCredential = accessToken;
      cachedExpiresAtMs = Date.now() + ttlMs - effectiveBuffer;
      setStatus("authenticated");
      return accessToken;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      cachedCredential = null;
      cachedExpiresAtMs = 0;
      setError(msg);
      setStatus("error");
      throw err;
    }
  };

  const ensureLoggedIn = async (opts?: { forceRefresh?: boolean }): Promise<string> => {
    const forceRefresh = Boolean(opts?.forceRefresh);
    if (!forceRefresh && isCacheValid()) {
      return cachedCredential!;
    }
    if (inFlight) {
      if (!forceRefresh) {
        return inFlight;
      }
      await inFlight.catch(() => undefined);
    }
    const promise = loginWithHostSession(forceRefresh).finally(() => {
      if (inFlight === promise) {
        inFlight = null;
      }
    });
    inFlight = promise;
    return promise;
  };

  const authedFetch = async (url: string, init: NetRequestInit = {}): Promise<NetResponse> => {
    const callerSuppliedAuth = hasHeaderCaseInsensitive(
      init.headers ?? {},
      authHeaderName.toLowerCase()
    );
    const token = await ensureLoggedIn();
    const res = await net.fetch(url, {
      ...init,
      headers: withAuthHeader(init.headers, authHeaderName, `${authScheme} ${token}`),
    });

    if (res.status === 401 && !callerSuppliedAuth) {
      const refreshedToken = await ensureLoggedIn({ forceRefresh: true });
      return net.fetch(url, {
        ...init,
        headers: withAuthHeader(init.headers, authHeaderName, `${authScheme} ${refreshedToken}`),
      });
    }
    return res;
  };

  const logout = (): void => {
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
