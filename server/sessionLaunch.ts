// sessionLaunch.ts — how a session ran, kept beside its history row (Dec 2026): what kind of session it was, the
// person's hands-off switch and its permission mode. The `sessions` row has none of these (its `source` is "ssh" for
// every session AASC opened, this Mac's own too), and a central may resume a history session only when it knows them.
//
// For a worker a central opened it also keeps a stable id (`W-…`: the card's own id changes with every restart), whose
// worker it is, and why AASC closed it. Ownership is restored from here only, never from a request: `openedIn` is the
// terminal the owner was given, and a card in any other one (a resume, a reconnect, a restart) is nobody's worker. Only
// what the run before left owned can be restored, each record once: one this run opened is never claimed in it.
//
// db.ts installs the store and saves with every upsert; a session from before has no record.

import { randomInt } from 'node:crypto';
import type { Session } from '../src/types/session.js';
import log from './logger.js';
import { installStableIds } from './stableIds.js';

export type LaunchKind = 'session' | 'central' | 'popup' | 'subagent' | 'ssh';

export interface SessionLaunch {
  kind: LaunchKind;
  handsOff: boolean;
  permissionMode: string | null;
  stableId: string | null;
  openedBy: string | null;
  openedIn: string | null;
  closed: SessionClosed | null;
  /** The terminal the card was in when the record was made. */
  madeIn: string | null;
}

/** Why AASC closed a worker. */
export interface SessionClosed {
  by: string;
  centralId: string;
  why: string;
  at: number;
}

export interface SessionLaunchStore {
  /** Hands-off is only ever set here: a card that never knew of the mark must not lift it. */
  save(session: Session): void;
  /** The person's switch, the one thing that lifts it. */
  setHandsOff(session: Session, on: boolean): void;
  get(id: string): SessionLaunch | null;
  /** A central opened this session: its stable id, made the first time. */
  opened(id: string, centralId: string, terminalId?: string): string;
  byStableId(stableId: string): string | null;
  stableIdOf(card: Pick<Session, 'sessionId' | 'launchResumeId'>): string | null;
  /** A restore brings the session back in this terminal: the central whose worker it was, or null. */
  claimRestored(id: string, terminalId: string): string | null;
  /** Nobody's worker any more, for good (by its terminal). */
  disown(terminalId: string): void;
  /** Did the run before leave this record a central's, not yet brought back in this one? */
  restorable(id: string): boolean;
  closed(id: string, closed: SessionClosed): void;
  /** A card got another id: the stricter of the two records stays. */
  move(from: string, to: string): void;
  remove(id: string): void;
}

/** What the store needs of a database: better-sqlite3's shape, node:sqlite's too. */
interface LaunchDb {
  exec(sql: string): unknown;
  prepare(sql: string): { run(...args: unknown[]): unknown; get(...args: unknown[]): unknown };
}

interface LaunchRow {
  kind: string;
  hands_off: number;
  permission_mode: string | null;
  stable_id: string | null;
  opened_by: string | null;
  opened_in: string | null;
  closed: string | null;
  made_in: string | null;
}

const DDL = `
  CREATE TABLE IF NOT EXISTS session_launch (
    session_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    hands_off INTEGER NOT NULL DEFAULT 0,
    permission_mode TEXT
  );
`;
const ADDED = ['stable_id', 'opened_by', 'opened_in', 'closed', 'made_in'] as const;
const NONE: SessionLaunch = { kind: 'session', handsOff: false, permissionMode: null, stableId: null, openedBy: null, openedIn: null, closed: null, madeIn: null };

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const newStableId = (): string => `W-${Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;
const KINDS: readonly LaunchKind[] = ['session', 'central', 'popup', 'subagent', 'ssh'];

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['', 'localhost', '127.0.0.1', '::1']);
const isLocal = (host: string | undefined): boolean => LOCAL_HOSTS.has(host ?? '');

/** Its own record's id, and its conversation's while a restored card is still filed under its terminal's id. */
const idsOf = (s: Pick<Session, 'sessionId' | 'launchResumeId'>): string[] => (/^(?:term|pty)-/.test(s.sessionId) && s.launchResumeId ? [s.sessionId, s.launchResumeId] : [s.sessionId]);

function kindOf(s: Session): LaunchKind {
  if (s.central) return 'central';
  if (s.isFloating) return 'popup';
  if (s.isSubagent) return 'subagent';
  return isLocal(s.sshHost) && isLocal(s.sshConfig?.host) ? 'session' : 'ssh';
}

/** A kind AASC does not know is none a central resumes. */
const readKind = (kind: string): LaunchKind => KINDS.find((k) => k === kind) ?? 'ssh';

const fromRow = (row: LaunchRow): SessionLaunch => ({
  kind: readKind(row.kind),
  handsOff: row.hands_off !== 0,
  permissionMode: row.permission_mode ?? null,
  stableId: row.stable_id ?? null,
  openedBy: row.opened_by ?? null,
  openedIn: row.opened_in ?? null,
  closed: readClosed(row.closed),
  madeIn: row.made_in ?? null,
});

function readClosed(text: string | null): SessionClosed | null {
  try {
    const c = JSON.parse(text ?? 'null') as SessionClosed | null;
    return c && typeof c.by === 'string' && typeof c.why === 'string' && typeof c.at === 'number' ? c : null;
  } catch {
    return null;
  }
}

export function createSessionLaunchStore(db: LaunchDb): SessionLaunchStore {
  db.exec(DDL);
  for (const column of ADDED) {
    if (db.prepare("SELECT 1 FROM pragma_table_info('session_launch') WHERE name = ?").get(column) === undefined) {
      db.exec(`ALTER TABLE session_launch ADD COLUMN ${column} TEXT`);
    }
  }
  const read = db.prepare('SELECT * FROM session_launch WHERE session_id = ?');
  const readStable = db.prepare('SELECT session_id FROM session_launch WHERE stable_id = ?');
  const write = db.prepare(`
    INSERT OR REPLACE INTO session_launch (session_id, kind, hands_off, permission_mode, stable_id, opened_by, opened_in, closed, made_in)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const clearOwner = db.prepare('UPDATE session_launch SET opened_by = NULL, opened_in = NULL WHERE opened_in = ?');
  const readMade = db.prepare('SELECT session_id FROM session_launch WHERE made_in = ?');
  const ownedAtStart = new Set((db.prepare('SELECT session_id FROM session_launch WHERE opened_by IS NOT NULL') as unknown as { all(): { session_id: string }[] }).all().map((r) => r.session_id));
  // The terminals with an owner on record in this run; a disown that failed stays here and is tried again.
  const owned = new Set<string>();
  const unowned = new Set<string>();
  const drop = db.prepare('DELETE FROM session_launch WHERE session_id = ?');
  const get = (id: string): SessionLaunch | null => {
    const row = read.get(id) as LaunchRow | undefined;
    return row ? fromRow(row) : null;
  };
  const put = (id: string, l: SessionLaunch): void => {
    write.run(id, l.kind, l.handsOff ? 1 : 0, l.permissionMode, l.stableId, l.openedBy, l.openedIn, l.closed ? JSON.stringify(l.closed) : null, l.madeIn);
  };
  function disown(terminalId: string): void {
    if (!owned.has(terminalId) && !unowned.has(terminalId)) return;
    unowned.add(terminalId);
    clearOwner.run(terminalId);
    owned.delete(terminalId);
    unowned.delete(terminalId);
  }
  function saveAs(id: string, s: Session): void {
    const kept = get(id) ?? NONE;
    const kind = kindOf(s);
    const moved = !!s.terminalId && kept.openedIn !== null && s.terminalId !== kept.openedIn;
    put(id, {
      ...kept,
      madeIn: kept.madeIn ?? s.terminalId ?? null,
      // Once anything but a plain session, always that: a relaunch that fell back to a plain one has the same past.
      kind: kind === 'session' ? kept.kind : kind,
      handsOff: s.handsOff === true || kept.handsOff,
      permissionMode: s.permissionMode || kept.permissionMode || null,
      ...(moved ? { openedBy: null, openedIn: null } : {}),
      closed: s.terminalId && s.status !== 'ended' ? null : kept.closed,
    });
  }
  return {
    get,
    restorable: (id) => ownedAtStart.has(id),
    save(s) {
      for (const t of [...unowned]) disown(t);
      for (const id of idsOf(s)) saveAs(id, s);
    },
    setHandsOff(s, on) {
      for (const id of idsOf(s)) {
        saveAs(id, s);
        const kept = get(id);
        if (kept !== null) put(id, { ...kept, handsOff: on, ...(on ? { openedBy: null, openedIn: null } : {}) });
      }
    },
    move(from, to) {
      const old = get(from);
      if (old === null || from === to) return;
      const now = get(to);
      // A re-key's new record was made in the worker's own terminal; any other had a past of its own.
      const sameRun = now === null || (now.madeIn !== null && now.madeIn === (old.openedIn ?? old.madeIn));
      if (ownedAtStart.delete(from)) ownedAtStart.add(to);
      put(to, {
        ...old,
        ...(now?.stableId || !sameRun ? { stableId: now?.stableId ?? null, openedBy: now?.openedBy ?? null, openedIn: now?.openedIn ?? null } : {}),
        closed: now ? now.closed : old.closed,
        madeIn: now?.madeIn ?? old.madeIn,
        kind: now && now.kind !== 'session' ? now.kind : old.kind,
        handsOff: old.handsOff || now?.handsOff === true,
        permissionMode: now?.permissionMode ?? old.permissionMode,
      });
      drop.run(from);
    },
    opened(wanted, centralId, terminalId = wanted) {
      // Its first hook may have moved the record on before the open was answered.
      const made = get(wanted) === null ? (readMade.get(terminalId) as { session_id: string } | undefined) : undefined;
      const id = made?.session_id ?? wanted;
      owned.add(terminalId);
      const kept = get(id) ?? NONE;
      const stableId = kept.stableId ?? newStableId();
      put(id, { ...kept, stableId, openedBy: centralId, openedIn: terminalId, closed: null });
      return stableId;
    },
    byStableId: (stableId) => (readStable.get(stableId) as { session_id: string } | undefined)?.session_id ?? null,
    stableIdOf(card) {
      for (const id of idsOf(card)) {
        const found = get(id)?.stableId ?? null;
        if (found !== null) return found;
      }
      return null;
    },
    claimRestored(id, terminalId) {
      if (!ownedAtStart.delete(id)) return null;
      const kept = get(id);
      if (kept === null || kept.openedBy === null || kept.handsOff || kept.kind !== 'session') return null;
      put(id, { ...kept, openedIn: terminalId, closed: null });
      owned.add(terminalId);
      return kept.openedBy;
    },
    disown,
    closed(id, closed) {
      const kept = get(id);
      if (kept !== null) put(id, { ...kept, closed });
    },
    remove(id) {
      drop.run(id);
    },
  };
}

let installed: SessionLaunchStore | null = null;

export function installSessionLaunch(store: SessionLaunchStore | null): void {
  installed = store;
  installStableIds({ idOf: (card) => readQuietly((s) => s.stableIdOf(card)), sessionOf: (id) => readQuietly((s) => s.byStableId(id)) });
}

function quietly(what: string, act: (store: SessionLaunchStore) => void): void {
  if (installed === null) return;
  try {
    act(installed);
  } catch (err) {
    log.warn('session', `Keeping how a session ran failed (${what}): ${err instanceof Error ? err.message : String(err)}`);
  }
}

export const noteSessionLaunch = (session: Session): void => quietly('save', (s) => s.save(session));
export const noteSessionHandsOff = (session: Session, on: boolean): void => quietly('hands-off', (s) => s.setHandsOff(session, on));
export const moveSessionLaunch = (from: string, to: string): void => quietly('move', (s) => s.move(from, to));
export const removeSessionLaunch = (id: string): void => quietly('remove', (s) => s.remove(id));

/** The record, or null for a session without one. No store, or one that cannot be read, throws: that is not "none". */
export function sessionLaunchOf(id: string): SessionLaunch | null {
  if (installed === null) throw new Error('How sessions ran is not kept yet');
  return installed.get(id);
}

export const noteSessionClosed = (id: string, closed: SessionClosed): void => quietly('closed', (s) => s.closed(id, closed));
export const disownSession = (terminalId: string): void => quietly('owner', (s) => s.disown(terminalId));
export const noteSessionOpened = (terminalId: string, centralId: string): void => quietly('opened', (s) => void s.opened(terminalId, centralId));

/** One read that may fail: null then. For what is only shown or looked up, never for what decides a permission. */
function readQuietly<T>(read: (store: SessionLaunchStore) => T | null): T | null {
  let found: T | null = null;
  quietly('read', (s) => {
    found = read(s);
  });
  return found;
}

export const closedOf = (id: string): SessionClosed | null => readQuietly((s) => s.get(id)?.closed ?? null);
export const restorable = (id: string): boolean => readQuietly((s) => s.restorable(id)) ?? false;
/** `claimRestored`, null when the store cannot be read: then nobody's worker. */
export const claimRestored = (id: string, terminalId: string): string | null => readQuietly((s) => s.claimRestored(id, terminalId));
