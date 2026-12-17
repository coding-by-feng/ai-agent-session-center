/**
 * passkeyClient — fingerprint / face sign-in in the browser (Dec 18 2026, server/passkeys.ts).
 *
 * WebAuthn passkeys through the device's own unlock: Touch ID, Face ID, Windows Hello or an
 * Android fingerprint. Browsers allow it only in a secure context on a host name, so on
 * `http://<LAN IP>` `passkeysUsable()` is false and nothing here is shown. The phone app has its
 * own Face ID / fingerprint lock and never shows the password form, so it is left out too.
 * The WebAuthn helper loads only when a passkey is used, so the login screen's chunk stays small.
 */
import { isNativeMobileApp } from '@/lib/platform';

export interface PasskeyResult {
  success: boolean;
  error?: string;
  /** The user closed the system prompt: no message needed. */
  cancelled?: boolean;
  attemptsLeft?: number;
  retryAfter?: number;
  expiresIn?: number;
  code?: string;
}

export interface PasskeySummary {
  id: string;
  label: string;
  rpId: string;
  createdAt: number;
  lastUsedAt: number | null;
}

const BASE = '/api/auth/passkey';
const OFFER_KEY = 'aasc-passkey-offer';

/** An IPv4 or bracketed/colon IPv6 host: no passkey (WebAuthn needs a name). */
export function isIpHost(hostname: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':') || hostname.startsWith('[');
}

/** Can this browser, on this address, sign in with the device's unlock? */
export async function passkeysUsable(): Promise<boolean> {
  try {
    if (typeof window === 'undefined' || !window.isSecureContext || isNativeMobileApp()) return false;
    if (isIpHost(window.location.hostname)) return false;
    const pkc = window.PublicKeyCredential;
    if (!pkc || typeof pkc.isUserVerifyingPlatformAuthenticatorAvailable !== 'function') return false;
    return await pkc.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

/** What the device's unlock is called, for the button. */
export function unlockName(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent, touchPoints = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints): string {
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)) return 'Face ID or Touch ID';
  if (/Android/.test(userAgent)) return 'fingerprint';
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'Touch ID';
  if (/Windows/.test(userAgent)) return 'Windows Hello';
  return 'fingerprint or face';
}

/** A short name for the passkey list: "Mac · Touch ID". */
export function deviceLabel(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent, touchPoints = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints): string {
  const device = /iPad/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1) ? 'iPad'
    : /iPhone/.test(userAgent) ? 'iPhone'
      : /Android/.test(userAgent) ? 'Android'
        : /Macintosh|Mac OS X/.test(userAgent) ? 'Mac'
          : /Windows/.test(userAgent) ? 'Windows PC'
            : /Linux/.test(userAgent) ? 'Linux PC' : 'Device';
  return `${device} · ${unlockName(userAgent, touchPoints)}`;
}

function wholeNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

async function post(path: string, body: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok && data.success === true, data };
}

function failure(data: Record<string, unknown>, fallback: string): PasskeyResult {
  const attemptsLeft = wholeNumber(data.attemptsLeft);
  const retryAfter = wholeNumber(data.retryAfter);
  return {
    success: false,
    error: typeof data.error === 'string' ? data.error : fallback,
    ...(typeof data.code === 'string' ? { code: data.code } : {}),
    ...(attemptsLeft !== undefined ? { attemptsLeft } : {}),
    ...(retryAfter ? { retryAfter } : {}),
  };
}

/** The system prompt was closed or timed out: the browser says NotAllowedError / AbortError. */
function wasCancelled(err: unknown): boolean {
  const name = (err as { name?: unknown })?.name;
  return name === 'NotAllowedError' || name === 'AbortError';
}

/** Sign in with this device's passkey. */
export async function signInWithPasskey(): Promise<PasskeyResult> {
  try {
    const options = await post('/login/options', {});
    if (!options.ok) return failure(options.data, 'Couldn’t start the passkey sign-in.');
    let credential: unknown;
    try {
      const { startAuthentication } = await import('@simplewebauthn/browser');
      credential = await startAuthentication({ optionsJSON: options.data.options as never });
    } catch (err) {
      if (wasCancelled(err)) return { success: false, cancelled: true };
      return { success: false, error: 'This device has no passkey for this address. Use the password.' };
    }
    const verify = await post('/login/verify', { credential });
    if (!verify.ok) return failure(verify.data, 'That passkey wasn’t accepted.');
    return { success: true, expiresIn: wholeNumber(verify.data.expiresIn) };
  } catch {
    return { success: false, error: 'Connection error -- is the server running?' };
  }
}

/** Add this device's passkey (right after a password sign-in). */
export async function addThisDevice(label: string = deviceLabel()): Promise<PasskeyResult> {
  try {
    const options = await post('/add/options', {});
    if (!options.ok) return failure(options.data, 'Couldn’t start adding a passkey.');
    let credential: unknown;
    try {
      const { startRegistration } = await import('@simplewebauthn/browser');
      credential = await startRegistration({ optionsJSON: options.data.options as never });
    } catch (err) {
      if (wasCancelled(err)) return { success: false, cancelled: true };
      // InvalidStateError: this device already has one for this address.
      if ((err as { name?: unknown })?.name === 'InvalidStateError') return { success: true };
      return { success: false, error: 'This device couldn’t make a passkey.' };
    }
    const verify = await post('/add/verify', { credential, label });
    return verify.ok ? { success: true } : failure(verify.data, 'The passkey couldn’t be saved.');
  } catch {
    return { success: false, error: 'Connection error -- is the server running?' };
  }
}

/** This computer only: the passkeys added so far. */
export async function listPasskeys(): Promise<PasskeySummary[] | null> {
  try {
    const res = await fetch(BASE, { credentials: 'same-origin' });
    const data = (await res.json()) as { success?: boolean; passkeys?: PasskeySummary[] };
    return res.ok && data.success && Array.isArray(data.passkeys) ? data.passkeys : null;
  } catch {
    return null;
  }
}

/** This computer only: remove one. */
export async function removePasskey(id: string): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' });
    return res.ok;
  } catch {
    return false;
  }
}

// -- The one-time offer after a password sign-in --------------------------------------------

/** Set by a password sign-in in this tab; the offer reads and clears it. */
const JUST_SIGNED_IN_KEY = 'aasc-passkey-just-signed-in';

export function markPasswordSignIn(): void {
  try { sessionStorage.setItem(JUST_SIGNED_IN_KEY, String(Date.now())); } catch { /* storage off */ }
}

/**
 * Was this tab signed in with the password in the last 9 minutes (the server allows adding a passkey for
 * 10)? Kept until the offer is answered: a layout switch remounts the dashboard, and the offer must come back.
 */
export function recentPasswordSignIn(): boolean {
  try {
    const at = Number(sessionStorage.getItem(JUST_SIGNED_IN_KEY));
    return Number.isFinite(at) && at > 0 && Date.now() - at < 9 * 60_000;
  } catch {
    return false;
  }
}

/** The offer was answered (set up, dismissed or closed): don't show it again in this tab. */
export function clearPasswordSignIn(): void {
  try { sessionStorage.removeItem(JUST_SIGNED_IN_KEY); } catch { /* storage off */ }
}

/** "dismissed" or "added" for this address in this browser, else null. */
export function offerState(host: string = typeof window === 'undefined' ? '' : window.location.host): string | null {
  try { return localStorage.getItem(`${OFFER_KEY}:${host}`); } catch { return null; }
}

export function setOfferState(state: 'dismissed' | 'added', host: string = window.location.host): void {
  try { localStorage.setItem(`${OFFER_KEY}:${host}`, state); } catch { /* storage off */ }
}
