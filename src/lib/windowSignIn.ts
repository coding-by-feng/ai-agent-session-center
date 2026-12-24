/**
 * The desktop app's own window signs itself in (Dec 24 2026): on the computer running AASC, the app never asks for
 * the dashboard password. The window sends this launch's window key (from the preload; server/windowSignIn.ts) and
 * gets an ordinary session cookie. A browser tab has no key and keeps the login screen, and so does any process
 * other than the app (curl, scripts, agent CLIs, other accounts).
 *
 * Returns the session's lifetime in seconds (0 when no password is set, so nothing was issued), or null when this
 * window can't sign itself in.
 */
/** Can this window sign itself in at all (the desktop app's own pages, whose preload hands out the key)? */
export function canWindowSignIn(): boolean {
  return typeof window !== 'undefined' && typeof window.electronAPI?.remotes?.windowKey === 'function';
}

/** At most this many sign-ins per minute: a socket that keeps answering 4001 must not mint a token per reconnect. */
const MAX_PER_MINUTE = 3;
const MINUTE_MS = 60_000;
let recent: number[] = [];
let inFlight: Promise<number | null> | null = null;

export function windowSignIn(): Promise<number | null> {
  if (!canWindowSignIn()) return Promise.resolve(null);
  // One request at a time, shared by every caller (several useAuth instances hear the same 4001).
  if (inFlight) return inFlight;
  const now = Date.now();
  recent = recent.filter((t) => now - t < MINUTE_MS);
  if (recent.length >= MAX_PER_MINUTE) return Promise.resolve(null);
  recent = [...recent, now];
  inFlight = signInOnce().finally(() => { inFlight = null; });
  return inFlight;
}

async function signInOnce(): Promise<number | null> {
  const ask = window.electronAPI!.remotes!.windowKey!;
  try {
    const key = await ask();
    if (typeof key !== 'string' || !key) return null;
    const res = await fetch('/api/auth/window', {
      method: 'POST',
      headers: { 'X-AASC-Window': key, 'Content-Type': 'application/json' },
      body: '{}',
      credentials: 'same-origin',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { success?: unknown; expiresIn?: unknown };
    if (data.success !== true) return null;
    return typeof data.expiresIn === 'number' && Number.isInteger(data.expiresIn) && data.expiresIn > 0 ? data.expiresIn : 0;
  } catch {
    return null;
  }
}
