// centralBook.ts — the centrals this server has run, kept across restarts: each one's kind and, for a global one, its
// name. Read when a central is minted again, so it comes back under the name it has whatever an older window's
// snapshot carries, and is never renamed or promoted by a request. Never a token.
//
// db.ts installs it. Without one (a test, a database that cannot be read) a relaunch goes by what it carries.

import { centralNameKey, freeCentralName } from '../src/lib/centralName.js';
import log from './logger.js';
import type { CentralKind } from './mcp/types.js';

export interface KeptCentral {
  kind: CentralKind;
  name: string | null;
}

export interface CentralBook {
  get(centralId: string): KeptCentral | null;
  save(centralId: string, kept: KeptCentral): void;
  /** Every global central that has a name. */
  named(): { centralId: string; name: string }[];
  /** The book was made in this run: centrals from before it are not in it yet. */
  readonly fresh: boolean;
}

interface BookDb {
  exec(sql: string): unknown;
  prepare(sql: string): { run(...args: unknown[]): unknown; get(...args: unknown[]): unknown; all(...args: unknown[]): unknown[] };
}

const KINDS: readonly CentralKind[] = ['global', 'room', 'project', 'agenda'];

export function createCentralBook(db: BookDb): CentralBook {
  const fresh = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mcp_centrals'").get() === undefined;
  db.exec('CREATE TABLE IF NOT EXISTS mcp_centrals (central_id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT)');
  const read = db.prepare('SELECT kind, name FROM mcp_centrals WHERE central_id = ?');
  const write = db.prepare('INSERT OR REPLACE INTO mcp_centrals (central_id, kind, name) VALUES (?, ?, ?)');
  const all = db.prepare("SELECT central_id AS centralId, name FROM mcp_centrals WHERE kind = 'global' AND name IS NOT NULL");
  return {
    fresh,
    get(centralId) {
      const row = read.get(centralId) as { kind: string; name: string | null } | undefined;
      const kind = KINDS.find((k) => k === row?.kind);
      return kind === undefined ? null : { kind, name: row?.name ?? null };
    },
    named: () => all.all() as { centralId: string; name: string }[],
    save(centralId, kept) {
      write.run(centralId, kept.kind, kept.name);
    },
  };
}

/** The centrals a saved workspace names, put in a book made in this run: the ones that ran before there was one. */
export function seedCentralBook(readSnapshot: () => unknown): void {
  if (installed === null || !installed.fresh) return;
  try {
    const { sessions } = readSnapshot() as { sessions?: { central?: { centralId?: unknown; kind?: unknown } }[] };
    for (const { central } of Array.isArray(sessions) ? sessions : []) {
      const kind = KINDS.find((k) => k === central?.kind);
      if (kind === undefined || typeof central?.centralId !== 'string') continue;
      if (installed.get(central.centralId) === null) installed.save(central.centralId, { kind, name: null });
    }
  } catch (err) {
    // No workspace was saved yet, or it cannot be read: nothing to carry over.
    log.debug('mcp', `The centrals' book was not seeded: ${err instanceof Error ? err.message : String(err)}`);
  }
}

let installed: CentralBook | null = null;

export function installCentralBook(book: CentralBook | null): void {
  installed = book;
}

const failed = (what: string, err: unknown): void =>
  log.warn('mcp', `The centrals' book could not be ${what}: ${err instanceof Error ? err.message : String(err)}`);

export function keptCentral(centralId: string): KeptCentral | null {
  try {
    return installed?.get(centralId) ?? null;
  } catch (err) {
    failed('read', err);
    return null;
  }
}

export function keepCentral(centralId: string, kept: KeptCentral): void {
  try {
    installed?.save(centralId, kept);
  } catch (err) {
    failed('written', err);
  }
}

/**
 * A new central took this name: one that has ended and still has it in the book gets a number, for good, so a restart
 * never swaps the two names whichever comes back first.
 */
export function yieldName(name: string, takenBy: string, running: ReadonlySet<string>): void {
  try {
    const all = installed?.named() ?? [];
    const key = centralNameKey(name);
    const taken = new Set([key, ...running, ...all.map((c) => centralNameKey(c.name))]);
    for (const c of all) {
      if (c.centralId === takenBy || centralNameKey(c.name) !== key) continue;
      const next = freeCentralName(c.name, taken);
      taken.add(centralNameKey(next));
      installed?.save(c.centralId, { kind: 'global', name: next });
    }
  } catch (err) {
    failed('written', err);
  }
}

/** May a request on this Mac bring this id back? One the book has, or any while there is no telling. */
export function mayBringBack(centralId: string): boolean {
  if (installed === null || installed.fresh) return true;
  try {
    return installed.get(centralId) !== null;
  } catch (err) {
    failed('read', err);
    return true;
  }
}
