// sessionFamily.ts — which session created which (Dec 23 2026), kept in SQLite beside the session's history row. A
// central's worker, a central another one started, a plain session's own `session_create`, a fork or clone, a floating
// AI popup and an agent-team teammate each record one link from the child to its parent. Unlike a worker's ownership
// (sessionLaunch.ts `opened_by`, lifted when the person takes the session over) a link is never cleared: it is how the
// session began. It follows both ends through every re-key and goes with the child's history row.
//
// db.ts installs the store; without one (tests, a database that failed to open) every call is a quiet no-op.

import type { SessionOpenedBy } from '../src/types/session.js';
import log from './logger.js';

export interface SessionFamilyStore {
  get(childId: string): SessionOpenedBy | null;
  /** Records the link unless the child has one: the first creator wins. */
  put(childId: string, link: SessionOpenedBy): void;
  /** A session got another id: its own link and every link that names it as the parent follow. */
  move(from: string, to: string): void;
  remove(childId: string): void;
}

interface FamilyDb {
  exec(sql: string): unknown;
  prepare(sql: string): { run(...args: unknown[]): unknown; get(...args: unknown[]): unknown };
}

interface FamilyRow {
  parent_id: string | null;
  central_id: string | null;
  via: string | null;
  at: number;
}

const DDL = `
  CREATE TABLE IF NOT EXISTS session_family (
    child_id TEXT PRIMARY KEY,
    parent_id TEXT,
    central_id TEXT,
    via TEXT,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_session_family_parent ON session_family(parent_id);
`;

const VIAS = new Set(['worker', 'session', 'central', 'fork', 'popup', 'team']);

export function createSessionFamilyStore(db: FamilyDb): SessionFamilyStore {
  db.exec(DDL);
  const read = db.prepare('SELECT parent_id, central_id, via, at FROM session_family WHERE child_id = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO session_family (child_id, parent_id, central_id, via, at) VALUES (?, ?, ?, ?, ?)');
  const moveChild = db.prepare('UPDATE OR IGNORE session_family SET child_id = ? WHERE child_id = ?');
  const dropChild = db.prepare('DELETE FROM session_family WHERE child_id = ?');
  const moveParent = db.prepare('UPDATE session_family SET parent_id = ? WHERE parent_id = ?');
  const dropSelf = db.prepare('DELETE FROM session_family WHERE child_id = ? AND parent_id = ?');
  return {
    get(childId) {
      const row = read.get(childId) as FamilyRow | undefined;
      if (!row) return null;
      return {
        sessionId: row.parent_id,
        centralId: row.central_id,
        at: row.at,
        ...(row.via && VIAS.has(row.via) ? { via: row.via as NonNullable<SessionOpenedBy['via']> } : {}),
      };
    },
    put(childId, link) {
      if (link.sessionId === childId) return;
      insert.run(childId, link.sessionId, link.centralId, link.via ?? null, link.at);
    },
    move(from, to) {
      if (from === to) return;
      moveChild.run(to, from);
      // The new id had a link of its own already: it stays, and the old id's row goes.
      dropChild.run(from);
      moveParent.run(to, from);
      // A child re-keyed onto its own parent's id would name itself.
      dropSelf.run(to, to);
    },
    remove(childId) {
      dropChild.run(childId);
    },
  };
}

let installed: SessionFamilyStore | null = null;

/**
 * Would linking child → parent make a loop? Walks the parent's own links upward (at most 50 steps) and says yes when
 * it reaches the child. `parentOf` is the caller's view of who created whom (the live cards).
 */
export function familyWouldLoop(childId: string, parentId: string | null, parentOf: (id: string) => string | null | undefined): boolean {
  let cur = parentId;
  for (let i = 0; cur && i < 50; i++) {
    if (cur === childId) return true;
    cur = parentOf(cur) ?? null;
  }
  return false;
}

export function installSessionFamily(store: SessionFamilyStore | null): void {
  installed = store;
}

function quietly<T>(what: string, act: (store: SessionFamilyStore) => T, fallback: T): T {
  if (installed === null) return fallback;
  try {
    return act(installed);
  } catch (err) {
    log.warn('session', `Session family ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
    return fallback;
  }
}

export const recordFamilyLink = (childId: string, link: SessionOpenedBy): void => quietly('record', (s) => s.put(childId, link), undefined);
/** The first link found under any of the card's ids (its own, then its conversation's). */
export const familyLinkOf = (ids: readonly (string | null | undefined)[]): SessionOpenedBy | null =>
  quietly('read', (s) => {
    for (const id of ids) {
      if (!id) continue;
      const link = s.get(id);
      if (link !== null) return link;
    }
    return null;
  }, null);
export const moveFamily = (from: string, to: string): void => quietly('move', (s) => s.move(from, to), undefined);
export const removeFamily = (childId: string): void => quietly('remove', (s) => s.remove(childId), undefined);
