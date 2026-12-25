/**
 * useCalledSessions — the sessions this device has a voice call with, live or paused (Dec 25 2026), for the green
 * call mark on the phone's Sessions list. Reads GET /api/voice/active-calls (the caller's own calls only) at once and
 * every CALLS_POLL_MS while the page is visible and `enabled` (the list is on show). A Mac without the route answers 404: never asked again. A failed
 * read keeps the last answer.
 */
import { useEffect, useState } from 'react';

export const CALLS_POLL_MS = 10_000;

const NONE: ReadonlySet<string> = new Set();

/** The called sessions' ids in the route's answer; null when it isn't one. */
function calledIds(body: unknown): string[] | null {
  const calls = (body as { data?: { calls?: unknown } } | null)?.data?.calls;
  if (!Array.isArray(calls)) return null;
  return calls.flatMap((c: { target?: { sessionId?: unknown } | null } | null) =>
    (typeof c?.target?.sessionId === 'string' ? [c.target.sessionId] : []));
}

const same = (a: ReadonlySet<string>, ids: readonly string[]) => a.size === new Set(ids).size && ids.every((id) => a.has(id));

let unsupported = false;

/** Tests only: forget that a Mac had no such route. */
export function resetCalledSessionsForTest(): void {
  unsupported = false;
}

export function useCalledSessions(enabled = true): ReadonlySet<string> {
  const [called, setCalled] = useState<ReadonlySet<string>>(NONE);

  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    const read = async () => {
      if (document.hidden || unsupported) return;
      try {
        const res = await fetch('/api/voice/active-calls');
        if (res.status === 404) {
          unsupported = true;
          return;
        }
        const ids = res.ok ? calledIds(await res.json()) : null;
        if (live && ids) setCalled((prev) => (same(prev, ids) ? prev : new Set(ids)));
      } catch {
        /* offline: the last answer stays, the next poll asks again */
      }
    };
    const timer = window.setInterval(() => void read(), CALLS_POLL_MS);
    const onVisible = () => void read();
    void read();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled]);

  return called;
}
