import { useState, useEffect, useCallback, useRef } from 'react';
import { isNativeMobileApp } from '@/lib/platform';
import { clearLists, signedOut } from '@/lib/phoneListCache';
import { markPasswordSignIn, signInWithPasskey } from '@/lib/passkeyClient';
import { canWindowSignIn, windowSignIn } from '@/lib/windowSignIn';
import { useWsStore } from '@/stores/wsStore';

const TOKEN_KEY = 'auth_token';

// Refresh token 5 minutes before expiry
const REFRESH_BUFFER_MS = 5 * 60 * 1000;

/**
 * A session this window got without the login screen (Nov 27 2026: setting the dashboard password
 * in the devices panel signs the window in). `detail.expiresIn` is in seconds; useAuth schedules
 * its refresh, or the cookie would lapse after an hour and the login screen would appear.
 */
export const AUTH_SESSION_EVENT = 'aasc-auth-session';

interface AuthState {
  token: string | null;
  loading: boolean;
  needsLogin: boolean;
  hosted?: boolean;
  /** Seconds left of this address's login block when the status was read; absent when not blocked. */
  lockedFor?: number;
  /** This address has a passkey to offer (server/passkeys.ts); absent otherwise. */
  passkeys?: boolean;
}

export interface LoginResult {
  success: boolean;
  error?: string;
  /** Wrong passwords left before the block (a 401). */
  attemptsLeft?: number;
  /** Seconds until this address may try again (a 429). */
  retryAfter?: number;
  /** The fingerprint / face prompt was closed: say nothing. */
  cancelled?: boolean;
}

interface UseAuthReturn extends AuthState {
  login: (password: string) => Promise<LoginResult>;
  /** Sign in with this device's fingerprint / face (a passkey). */
  passkeyLogin: () => Promise<LoginResult>;
  logout: () => void;
}

/** A whole number of seconds or tries from the server, or undefined. */
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function storeToken(token: string): void {
  // The phone app keeps its credentials in the Keychain/Keystore, never in
  // WebView storage; its session is the HttpOnly cookie (AASC-17).
  if (isNativeMobileApp()) return;
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Ignore storage errors
  }
}

function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function authFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const token = getStoredToken();
  if (token) {
    const headers = new Headers(init?.headers);
    if (!headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return fetch(input, { ...init, headers });
  }
  return fetch(input, init);
}

export function getAuthToken(): string | null {
  return getStoredToken();
}

/**
 * Silently refresh the auth session. Returns remaining lifetime, or null on refusal.
 *
 * ## Why this is cookie-driven
 *
 * This used to require a localStorage token twice over — it returned early on
 * `if (!token) return null`, and then only counted the refresh as successful
 * if the response carried `data.token`. Neither condition can ever hold:
 * `/api/auth/login` sets the token ONLY as an HttpOnly cookie and responds
 * `{ success, expiresIn }` with no `token` field, so nothing ever reaches
 * localStorage. The refresh therefore bailed before even sending the request,
 * the caller read that as "refresh failed", and forced a re-login — roughly
 * every 55 minutes (TOKEN_TTL_MS 1h, minus the 5-minute buffer). That was the
 * periodic password prompt.
 *
 * The fix is to authenticate the way the rest of the app already does: the
 * HttpOnly cookie is sent automatically on this same-origin request, and the
 * server reads it first (`extractToken` prefers the cookie over the
 * Authorization header). Requiring a JS-readable copy would have meant
 * returning the token in the response body, which defeats the point of
 * HttpOnly — the cookie exists precisely so a token is not reachable from JS.
 *
 * The `Authorization` header is still sent when a token happens to be stored,
 * so a deployment that does return one keeps working; and `data.token` is
 * still honoured if present. Neither is required.
 */
async function doRefreshToken(): Promise<number | null> {
  try {
    const token = getStoredToken();
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      // Explicit, though this is the same-origin default: the whole mechanism
      // depends on the auth_token cookie riding along with this request.
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      if (res.status === 401 || res.status === 403) signedOut();
      return null;
    }
    // Tolerated, not required — see above.
    if (data.token) storeToken(data.token);
    return count(data.expiresIn) ?? 3600;
  } catch {
    return null;
  }
}

export function useAuth(): UseAuthReturn {
  const [state, setState] = useState<AuthState>({
    token: getStoredToken(),
    loading: true,
    needsLogin: false,
  });

  const hostedRuntime = useRef(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Schedule a token refresh `expiresIn` seconds from now (minus buffer). */
  const scheduleRefresh = useCallback((expiresIn: number) => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);

    // Refresh 5 minutes before expiry, minimum 30 seconds from now
    const delayMs = Math.max((expiresIn * 1000) - REFRESH_BUFFER_MS, 30_000);

    refreshTimerRef.current = setTimeout(async () => {
      const expiresIn = await doRefreshToken();
      if (expiresIn !== null) {
        // The session is renewed via the rotated HttpOnly cookie. `token` is
        // only updated when the server actually returned one — reading it back
        // from storage keeps state in step without inventing a value.
        setState((prev) => ({ ...prev, token: getStoredToken() }));
        // Server returns expiresIn in seconds (3600 for 1h)
        scheduleRefresh(expiresIn);
      } else {
        // Refresh genuinely rejected. The app window signs itself in again (windowSignIn); anything else re-logs in.
        const again = await windowSignIn();
        if (again !== null) {
          scheduleRefresh(again || 3600);
          return;
        }
        clearToken();
        setState({ token: null, loading: false, needsLogin: true, hosted: hostedRuntime.current });
      }
    }, delayMs);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function checkAuth() {
      const MAX_RETRIES = 8;
      const RETRY_DELAY_MS = 800;

      for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
        if (cancelled) return;
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 3000);
          let res: Response;
          try {
            res = await fetch('/api/auth/status', { signal: controller.signal });
          } finally {
            clearTimeout(timeout);
          }
          const data = await res.json();

          if (cancelled) return;

          hostedRuntime.current = data.hosted === true;
          if (!data.passwordRequired || data.authenticated) {
            setState({ token: getStoredToken(), loading: false, needsLogin: false });
            // NOT gated on getStoredToken(): the session lives in an HttpOnly
            // cookie that JS cannot read, so a stored token never exists and
            // this condition was always false — the refresh was never even
            // SCHEDULED. The token then hit its absolute 1-hour TTL
            // (validateToken compares a fixed createdAt and never slides it),
            // and the next status check returned authenticated:false, which is
            // the password prompt the user saw come back on a cycle.
            if (data.passwordRequired && data.authenticated) {
              scheduleRefresh(count(data.expiresIn) ?? 3600);
            }
          } else {
            // The desktop app's own window never shows the login screen (Dec 24 2026): it signs in with its key.
            const signedIn = canWindowSignIn() ? await windowSignIn() : null;
            if (cancelled) return;
            if (signedIn !== null) {
              setState({ token: getStoredToken(), loading: false, needsLogin: false });
              if (signedIn > 0) scheduleRefresh(signedIn);
              return;
            }
            const lockedFor = count(data.lockedFor);
            setState({ token: null, loading: false, needsLogin: true, hosted: data.hosted === true, ...(lockedFor ? { lockedFor } : {}), ...(data.passkeys === true ? { passkeys: true } : {}) });
          }
          return; // success — stop retrying
        } catch {
          if (cancelled) return;
          if (attempt < MAX_RETRIES - 1) {
            await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
          } else {
            // All retries exhausted — show login screen
            setState({ token: null, loading: false, needsLogin: true, hosted: hostedRuntime.current });
          }
        }
      }
    }

    checkAuth();

    // Listen for WS auth failures
    async function handleAuthFailed() {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      // The app window signs itself in again and reopens the refused socket; anything else goes to the login screen.
      const again = canWindowSignIn() ? await windowSignIn() : null;
      if (cancelled) return;
      if (again !== null) {
        if (again > 0) scheduleRefresh(again);
        useWsStore.getState().client?.connect();
        return;
      }
      // The lists kept on this device go too (not in the phone app, and not when the Mac can't be reached).
      signedOut();
      clearToken();
      setState({ token: null, loading: false, needsLogin: true, hosted: hostedRuntime.current });
    }
    document.addEventListener('ws-auth-failed', handleAuthFailed);

    function handleSessionStarted(event: Event) {
      const expiresIn = count((event as CustomEvent<{ expiresIn?: unknown }>).detail?.expiresIn);
      scheduleRefresh(expiresIn ?? 3600);
    }
    document.addEventListener(AUTH_SESSION_EVENT, handleSessionStarted);

    return () => {
      cancelled = true;
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      document.removeEventListener('ws-auth-failed', handleAuthFailed);
      document.removeEventListener(AUTH_SESSION_EVENT, handleSessionStarted);
    };
  }, [scheduleRefresh]);

  const login = useCallback(
    async (password: string): Promise<LoginResult> => {
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        });
        const data = await res.json();

        if (res.ok && data.success) {
          if (data.token) {
            storeToken(data.token);
          }
          setState({ token: data.token ?? null, loading: false, needsLogin: false });
          // So the dashboard can offer "Use Touch ID next time" once (PasskeyOffer).
          markPasswordSignIn();
          // Schedule refresh based on server-provided TTL
          if (data.expiresIn) {
            scheduleRefresh(data.expiresIn);
          }
          return { success: true };
        }
        const attemptsLeft = count(data.attemptsLeft);
        const retryAfter = count(data.retryAfter);
        return {
          success: false,
          error: data.error || 'Authentication failed',
          ...(attemptsLeft !== undefined ? { attemptsLeft } : {}),
          ...(retryAfter ? { retryAfter } : {}),
        };
      } catch {
        return { success: false, error: 'Connection error -- is the server running?' };
      }
    },
    [scheduleRefresh],
  );

  const passkeyLogin = useCallback(async (): Promise<LoginResult> => {
    const result = await signInWithPasskey();
    if (result.success) {
      setState({ token: null, loading: false, needsLogin: false });
      scheduleRefresh(result.expiresIn ?? 3600);
      return { success: true };
    }
    return {
      success: false,
      ...(result.cancelled ? { cancelled: true } : { error: result.error ?? 'Authentication failed' }),
      ...(result.attemptsLeft !== undefined ? { attemptsLeft: result.attemptsLeft } : {}),
      ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
    };
  }, [scheduleRefresh]);

  const logout = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    clearToken();
    clearLists();
    // Also tell server to clear the cookie
    fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setState({ token: null, loading: false, needsLogin: true, hosted: hostedRuntime.current });
  }, []);

  return { ...state, login, passkeyLogin, logout };
}
