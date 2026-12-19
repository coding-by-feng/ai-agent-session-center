/**
 * phoneSessionsCache.ts — the phone's last Sessions list from this Mac, kept on the phone (plan Part C2, Dec 19 2026).
 *
 * A cold switch to a Mac used to show "Connecting to your Mac…" until sign-in and the socket were done. The page now
 * draws the list it saw last, marked "Updated N min ago", and the live list replaces it when the first snapshot
 * arrives. Only what this phone was already shown is kept (the phone's store holds shared sessions only), in this
 * Mac page's own storage, so another Mac's page never reads it: title, project, status and when. Nothing else.
 */
import type { Session } from '@/types';

const KEY = 'aasc.phoneSessionsCache';
export const CACHE_MAX_ROWS = 60;
/** Older than this, the copy is not drawn: it would mislead more than help. */
export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

export interface CachedSessionRow {
  sessionId: string;
  title: string;
  projectName: string;
  status: string;
}

export interface CachedSessions {
  at: number;
  rows: CachedSessionRow[];
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** Pure: the rows worth keeping, most recently active first. */
export function rowsToCache(sessions: Iterable<Session>): CachedSessionRow[] {
  return [...sessions]
    .filter((s) => s.status !== 'ended')
    .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
    .slice(0, CACHE_MAX_ROWS)
    .map((s) => ({
      sessionId: s.sessionId,
      title: text(s.title, 200) || text(s.projectName, 200) || 'Session',
      projectName: text(s.projectName, 200),
      status: s.status,
    }));
}

export function saveSessionsCache(sessions: Iterable<Session>, now: number = Date.now()): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ at: now, rows: rowsToCache(sessions) } satisfies CachedSessions));
  } catch { /* storage full or off: the next cold switch waits for the live list */ }
}

/** The kept copy, or null when there is none, it is too old, or it isn't one (untrusted storage). */
export function readSessionsCache(now: number = Date.now()): CachedSessions | null {
  let data: unknown;
  try {
    data = JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const { at, rows } = data as Record<string, unknown>;
  if (typeof at !== 'number' || !Array.isArray(rows) || now - at > CACHE_MAX_AGE_MS || at > now + 60_000) return null;
  const clean = rows.slice(0, CACHE_MAX_ROWS).flatMap((r): CachedSessionRow[] => {
    if (!r || typeof r !== 'object') return [];
    const o = r as Record<string, unknown>;
    const sessionId = text(o.sessionId, 200);
    if (!sessionId) return [];
    return [{ sessionId, title: text(o.title, 200) || 'Session', projectName: text(o.projectName, 200), status: text(o.status, 40) }];
  });
  return clean.length > 0 ? { at, rows: clean } : null;
}

/** "Updated just now" / "Updated 3 min ago" / "Updated 2 h ago" / "Updated 4 days ago". */
export function updatedAgo(at: number, now: number = Date.now()): string {
  const min = Math.max(0, Math.floor((now - at) / 60_000));
  if (min < 1) return 'Updated just now';
  if (min < 60) return `Updated ${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `Updated ${h} h ago`;
  const d = Math.floor(h / 24);
  return `Updated ${d} ${d === 1 ? 'day' : 'days'} ago`;
}
