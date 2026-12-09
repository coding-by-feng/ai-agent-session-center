/**
 * @module agendaSyncStore
 * Agenda cloud sync's own state (Dec 8 2026), in two tables beside `agenda_tasks` on the same SQLite connection,
 * so the task table itself never changes shape for sync:
 *
 *   agenda_sync_state  one row per task the cloud knows or should know: its cloud `version`, the body the cloud
 *                      last agreed on (`base`, for the field merge), `dirty` with a write counter `gen` (a push
 *                      clears `dirty` only if no write came in meanwhile), a `deleted` tombstone kept until the
 *                      cloud confirms the delete, and `local_only` for a task kept on this Mac but never sent
 *                      ("Use the account's tasks").
 *   agenda_sync_meta   key/value: the turn-on (`config`), the pull `cursor`, `lastSyncAt`, `accountChanged`.
 *
 * Rows exist only while sync is on; turning it off clears both tables.
 */
import type { Database } from 'better-sqlite3';
import { AgendaTaskBodySchema, type AgendaSyncMode, type AgendaTaskBody } from '../../src/types/agendaSync.js';

export interface AgendaSyncRow {
  id: string;
  version: number | null;
  base: AgendaTaskBody | null;
  dirty: boolean;
  gen: number;
  deleted: boolean;
  localOnly: boolean;
}

export interface AgendaSyncConfig {
  account: { backendOrigin: string; accountId: string };
  mode: AgendaSyncMode;
  /** Until the first full pull has run: how this Mac's existing tasks are treated then. */
  initial: AgendaSyncMode | null;
  enabledAt: number;
}

export interface AgendaSyncStore {
  config(): AgendaSyncConfig | null;
  setConfig(config: AgendaSyncConfig | null): void;
  cursor(): string | null;
  setCursor(cursor: string | null): void;
  lastSyncAt(): number | null;
  setLastSyncAt(at: number | null): void;
  accountChanged(): boolean;
  setAccountChanged(changed: boolean): void;
  get(id: string): AgendaSyncRow | null;
  /** Writes the whole row. */
  put(row: AgendaSyncRow): void;
  remove(id: string): void;
  all(): AgendaSyncRow[];
  dirty(): AgendaSyncRow[];
  /** A local write: the row becomes dirty (created with no version when new). */
  markDirty(id: string): void;
  /** A local delete: a tombstone if the cloud has the task, else the row just goes. */
  markDeleted(id: string): void;
  /**
   * The cloud accepted a write made at `gen`: store its version and body, and clear `dirty` only when no local
   * write came in since (else the row stays dirty, now against the new version).
   */
  settle(id: string, gen: number, version: number, base: AgendaTaskBody | null): void;
  /** Removes a confirmed tombstone, unless the task was written again since `gen`. */
  settleDelete(id: string, gen: number): void;
  /** Every row and the cursor; the config and flags stay. */
  clearRows(): void;
  transaction<T>(fn: () => T): T;
}

const DDL = `
  CREATE TABLE IF NOT EXISTS agenda_sync_state (
    id TEXT PRIMARY KEY,
    version INTEGER,
    base TEXT,
    dirty INTEGER NOT NULL DEFAULT 0,
    gen INTEGER NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0,
    local_only INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_agenda_sync_state_dirty ON agenda_sync_state(dirty);
  CREATE TABLE IF NOT EXISTS agenda_sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`;

interface RawRow {
  id: string;
  version: number | null;
  base: string | null;
  dirty: number;
  gen: number;
  deleted: number;
  local_only: number;
}

function parseBase(raw: string | null): AgendaTaskBody | null {
  if (!raw) return null;
  try {
    const parsed = AgendaTaskBodySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const toRow = (r: RawRow): AgendaSyncRow => ({
  id: r.id,
  version: r.version,
  base: parseBase(r.base),
  dirty: r.dirty === 1,
  gen: r.gen,
  deleted: r.deleted === 1,
  localOnly: r.local_only === 1,
});

export function createAgendaSyncStore(db: Database): AgendaSyncStore {
  db.exec(DDL);
  let depth = 0;
  const q = {
    meta: db.prepare('SELECT value FROM agenda_sync_meta WHERE key = ?'),
    setMeta: db.prepare('INSERT INTO agenda_sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    delMeta: db.prepare('DELETE FROM agenda_sync_meta WHERE key = ?'),
    get: db.prepare('SELECT * FROM agenda_sync_state WHERE id = ?'),
    put: db.prepare(`INSERT INTO agenda_sync_state (id, version, base, dirty, gen, deleted, local_only)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET version = excluded.version, base = excluded.base, dirty = excluded.dirty,
        gen = excluded.gen, deleted = excluded.deleted, local_only = excluded.local_only`),
    remove: db.prepare('DELETE FROM agenda_sync_state WHERE id = ?'),
    all: db.prepare('SELECT * FROM agenda_sync_state'),
    dirty: db.prepare('SELECT * FROM agenda_sync_state WHERE dirty = 1'),
    markDirty: db.prepare(`INSERT INTO agenda_sync_state (id, dirty, gen) VALUES (?, 1, 1)
      ON CONFLICT(id) DO UPDATE SET dirty = 1, gen = gen + 1, deleted = 0`),
    tombstone: db.prepare('UPDATE agenda_sync_state SET deleted = 1, dirty = 1, gen = gen + 1 WHERE id = ? AND version IS NOT NULL'),
    dropUnsent: db.prepare('DELETE FROM agenda_sync_state WHERE id = ? AND version IS NULL'),
    settleClean: db.prepare('UPDATE agenda_sync_state SET version = ?, base = ?, dirty = 0, deleted = 0 WHERE id = ? AND gen = ?'),
    settleKeep: db.prepare('UPDATE agenda_sync_state SET version = ?, base = ? WHERE id = ? AND gen <> ?'),
    settleDelete: db.prepare('DELETE FROM agenda_sync_state WHERE id = ? AND gen = ?'),
    clearRows: db.prepare('DELETE FROM agenda_sync_state'),
  };
  const meta = (key: string): string | null => (q.meta.get(key) as { value: string } | undefined)?.value ?? null;
  const setMeta = (key: string, value: string | null): void => {
    if (value === null) q.delMeta.run(key);
    else q.setMeta.run(key, value);
  };
  return {
    config() {
      const raw = meta('config');
      if (!raw) return null;
      try {
        const c = JSON.parse(raw) as AgendaSyncConfig;
        return c && typeof c.account?.backendOrigin === 'string' && typeof c.account?.accountId === 'string' ? c : null;
      } catch {
        return null;
      }
    },
    setConfig: (config) => setMeta('config', config ? JSON.stringify(config) : null),
    cursor: () => meta('cursor'),
    setCursor: (cursor) => setMeta('cursor', cursor),
    lastSyncAt() {
      const raw = Number(meta('lastSyncAt'));
      return Number.isFinite(raw) && raw > 0 ? raw : null;
    },
    setLastSyncAt: (at) => setMeta('lastSyncAt', at === null ? null : String(at)),
    accountChanged: () => meta('accountChanged') === '1',
    setAccountChanged: (changed) => setMeta('accountChanged', changed ? '1' : null),
    get(id) {
      const r = q.get.get(id) as RawRow | undefined;
      return r ? toRow(r) : null;
    },
    put(row) {
      q.put.run(row.id, row.version, row.base ? JSON.stringify(row.base) : null, row.dirty ? 1 : 0, row.gen, row.deleted ? 1 : 0, row.localOnly ? 1 : 0);
    },
    remove: (id) => void q.remove.run(id),
    all: () => (q.all.all() as RawRow[]).map(toRow),
    dirty: () => (q.dirty.all() as RawRow[]).map(toRow),
    markDirty: (id) => void q.markDirty.run(id),
    markDeleted(id) {
      if (q.tombstone.run(id).changes === 0) q.dropUnsent.run(id);
    },
    settle(id, gen, version, base) {
      const json = base ? JSON.stringify(base) : null;
      if (q.settleClean.run(version, json, id, gen).changes === 0) q.settleKeep.run(version, json, id, gen);
    },
    settleDelete: (id, gen) => void q.settleDelete.run(id, gen),
    clearRows() {
      q.clearRows.run();
      setMeta('cursor', null);
    },
    transaction<T>(fn: () => T): T {
      // SAVEPOINTs, not better-sqlite3's db.transaction(): they nest, and node:sqlite (the tests' driver) has them too.
      const name = `agenda_sync_${depth++}`;
      db.exec(`SAVEPOINT ${name}`);
      try {
        const result = fn();
        db.exec(`RELEASE ${name}`);
        return result;
      } catch (err) {
        db.exec(`ROLLBACK TO ${name}`);
        db.exec(`RELEASE ${name}`);
        throw err;
      } finally {
        depth--;
      }
    },
  };
}
