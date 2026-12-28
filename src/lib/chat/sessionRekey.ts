/**
 * sessionRekey.ts — which sessions re-keyed between two session maps (AASC-39 /
 * AASC-46). A /clear or a resume gives a session a new id: the server sends the
 * new session with `replacesId` = the old one, and the store drops the old entry.
 * The new id may already be in `prev`: a first re-key can arrive as two updates,
 * the new session alone and then with `replacesId` (seen on a real iPhone). Pure.
 */
import type { Session } from '@/types';

/**
 * Where the session of a saved address is now, when it re-keyed while this page was away (Dec 29 2026: a phone back from
 * a call reloads, and a snapshot names no `replacesId`). A session AASC starts goes by its terminal's id until the CLI
 * names its own (Codex: at its first prompt), so the session on that terminal is the one. Null: still here, or unknown.
 */
export function sessionNowAt(
  sessions: ReadonlyMap<string, Pick<Session, 'sessionId' | 'terminalId' | 'isFloating'>>,
  id: string,
): string | null {
  if (sessions.has(id)) return null;
  for (const s of sessions.values()) if (s.terminalId === id && !s.isFloating) return s.sessionId;
  return null;
}

/** [oldId, newId] for every session that took over another one's id since `prev`. */
export function rekeyedSessions(
  prev: ReadonlyMap<string, Pick<Session, 'sessionId' | 'replacesId'>>,
  next: ReadonlyMap<string, Pick<Session, 'sessionId' | 'replacesId'>>,
): Array<[string, string]> {
  if (prev === next) return [];
  const out: Array<[string, string]> = [];
  for (const [id, s] of next) {
    const old = s.replacesId;
    if (old && old !== id && prev.has(old) && !next.has(old)) out.push([old, id]);
  }
  return out;
}
