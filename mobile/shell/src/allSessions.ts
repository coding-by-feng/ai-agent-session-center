// allSessions.ts — every paired computer's sessions on the app's own list (Dec 4 2026), so switching to a session on
// another computer is one tap instead of "switch computer, then find the session".
//
// The shell draws this list, never a Mac's page: only the shell holds every computer's key, and a page one Mac serves
// must never see another computer's sessions. Each computer is signed in to on its own (its own key; the token is
// used for the one listing and not kept on the phone, though the Mac's session lives its hour and its Remote access
// log shows the sign-in) and answers only the sessions it shares with this phone (server/sessionVisibility.ts).
// One slow or dead computer never holds up the others: each gives up after SESSIONS_MS and says Offline.
//
// Never a login-limit strike for nothing: proving a key the Mac doesn't know costs one (5 lock the phone out), so the
// background listing skips a key already refused at an address (the unknown-twins list signInAndOpen keeps), lists
// only the computer used last among rows that share an address (they may be one Mac's old and new keys), and
// reports a refusal (`onRefused`, the moment it happens, even after the list stopped waiting) for the caller to add
// to that list, so it is never proved there again.
import { plannedPaths } from './connectionPlan.js';
import { withinMs } from './lanRescan.js';
import type { ShellDeps } from './native.js';
import { openSession } from './pairingClient.js';
import { readMacCredentials, type SavedMac } from './savedMacs.js';
import { listSessions, type SessionLite } from './sessions.js';
import { reach } from './shellFlows.js';

/** How long one computer's listing may take (reach + sign-in + list) before its group says Offline. */
export const SESSIONS_MS = 8_000;

export type MacSessions =
  | { state: 'loading' }
  | { state: 'ok'; sessions: SessionLite[] }
  | { state: 'offline' }
  /** Reached, but it wouldn't list: waiting for approval, signed out (open it to sort that out), or an error. */
  | { state: 'unavailable'; reason: 'pending' | 'signed-out' | 'error'; refusedAt?: string };

/** A dialog (tool approval or a question) is waiting on the user. */
export function needsYou(s: SessionLite): boolean {
  return s.status === 'approval' || s.status === 'input';
}

/** What the list shows: ended sessions dropped; ones waiting on the user first, then the most recently active. */
export function sessionsForList(sessions: readonly SessionLite[]): SessionLite[] {
  return sessions
    .filter((s) => s.status !== 'ended')
    .slice()
    .sort((a, b) => Number(needsYou(b)) - Number(needsYou(a)) || b.lastActivityAt - a.lastActivityAt);
}

/** The key the unknown-twins list holds for `mac` at `origin` (as shellFlows.ts twinKey). */
export const refusalKey = (macId: string, origin: string): string => `${macId} ${origin}`;

/**
 * The saved computers the list may sign in to in the background: active ones, not refused at every address they
 * have, and, where rows share an address, only the one used last (`lastId`); none of them when it isn't among them.
 */
export function listableMacs(macs: readonly SavedMac[], lastId: string | null, refused: readonly string[]): SavedMac[] {
  const origins = (m: SavedMac) => plannedPaths({ ...m, lanAllowed: true }).map((c) => c.origin);
  return macs.filter((m) => {
    if (m.status !== 'active' || m.unconfirmed === true) return false;
    const mine = origins(m);
    if (mine.length === 0 || mine.every((o) => refused.includes(refusalKey(m.id, o)))) return false;
    const shared = macs.some((o) => o.id !== m.id && origins(o).some((x) => mine.includes(x)));
    return !shared || m.id === lastId;
  });
}

type ListDeps = Pick<ShellDeps, 'requester' | 'http' | 'vault'>;

async function load(deps: ListDeps, mac: SavedMac, refused: readonly string[], onRefused: (origin: string) => void): Promise<MacSessions> {
  const reached = await reach(deps, mac);
  if (!reached) return { state: 'offline' };
  if (refused.includes(refusalKey(mac.id, reached.origin))) return { state: 'unavailable', reason: 'signed-out' };
  const creds = await readMacCredentials(deps.vault, mac.id).catch(() => null);
  if (!creds) return { state: 'unavailable', reason: 'signed-out' };
  const session = await openSession(deps.http, reached.origin, creds);
  if (session.status === 'unreachable') return { state: 'offline' };
  if (session.status === 'pending') return { state: 'unavailable', reason: 'pending' };
  if (session.status === 'revoked') {
    // Unverified: this address may be another Mac's now. Never prove the key here again.
    if (!session.verified) onRefused(reached.origin);
    return { state: 'unavailable', reason: 'signed-out', ...(session.verified ? {} : { refusedAt: reached.origin }) };
  }
  if (session.status !== 'ok') return { state: 'unavailable', reason: 'error' };
  const listed = await listSessions(deps.requester, reached.origin, session.token);
  if (listed.status === 'ok') return { state: 'ok', sessions: sessionsForList(listed.sessions) };
  if (listed.status === 'offline') return { state: 'offline' };
  return { state: 'unavailable', reason: listed.status === 'signed-out' ? 'signed-out' : 'error' };
}

/**
 * One computer's sessions, however long that takes (each request has its own timeout). Never rejects. Leaves the
 * saved list alone; `onRefused` runs as soon as the computer refuses the key at an address it doesn't know it at.
 */
export function loadMacSessionsFully(
  deps: ListDeps, mac: SavedMac, refused: readonly string[], onRefused: (origin: string) => void = () => undefined,
): Promise<MacSessions> {
  return load(deps, mac, refused, onRefused).catch((): MacSessions => ({ state: 'unavailable', reason: 'error' }));
}

/** The answer to show: `full`'s, or Offline once `ms` have passed (`full` goes on; a late answer can still be drawn). */
export function withinListTime(full: Promise<MacSessions>, ms: number = SESSIONS_MS): Promise<MacSessions> {
  return withinMs(full, ms, { state: 'offline' } as MacSessions);
}

/** loadMacSessionsFully cut off at `ms` (tests, simple callers). */
export function loadMacSessions(deps: ListDeps, mac: SavedMac, refused: readonly string[] = [], ms: number = SESSIONS_MS): Promise<MacSessions> {
  return withinListTime(loadMacSessionsFully(deps, mac, refused), ms);
}
