// notifications/notificationStore.ts — the notifications center's record (Dec 21 2026), in sessions.db.
//
// One row per moment that asked for the person (src/types/notification.ts): open while it stands, then closed with how
// it ended. Kept NOTIFICATION_KEEP_DAYS days and at most NOTIFICATION_KEEP_ROWS rows; open rows are never pruned.
// Rows hold titles and short details only (a tool name, "needs your answer", a central's alert text), never prompt
// or answer text.

import type Database from 'better-sqlite3';
import type { NotificationEnd, NotificationKind, NotificationRecord } from '../../src/types/notification.js';

export const NOTIFICATION_KEEP_DAYS = 30;
export const NOTIFICATION_KEEP_ROWS = 2000;
export const NOTIFICATION_HISTORY_MAX = 200;

export interface HistoryQuery {
  /** Rows that ended before this point (time, then id for rows that ended in the same millisecond); newest first. */
  before?: { at: number; id?: string };
  limit: number;
  kind?: NotificationKind;
  /** A paired computer's id, or `local` for this Mac. */
  computerId?: string;
}

export interface NotificationStore {
  insert(rec: NotificationRecord): void;
  update(id: string, patch: Partial<Omit<NotificationRecord, 'id'>>): NotificationRecord | null;
  get(id: string): NotificationRecord | null;
  /** Every open row, newest first. */
  open(): NotificationRecord[];
  /** Ended rows, newest end first. */
  history(q: HistoryQuery): NotificationRecord[];
  prune(now: number): number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const copy = (r: NotificationRecord): NotificationRecord => ({ ...r });

function matches(r: NotificationRecord, q: HistoryQuery): boolean {
  if (r.endedAt === null) return false;
  if (q.before !== undefined) {
    const { at, id } = q.before;
    if (r.endedAt > at || (r.endedAt === at && (id === undefined || r.id >= id))) return false;
  }
  if (q.kind && r.kind !== q.kind) return false;
  if (q.computerId === 'local' && r.computerId !== null) return false;
  if (q.computerId && q.computerId !== 'local' && r.computerId !== q.computerId) return false;
  return true;
}

export function memoryNotificationStore(): NotificationStore {
  let rows: NotificationRecord[] = [];
  const byEnd = (a: NotificationRecord, b: NotificationRecord) => (b.endedAt ?? 0) - (a.endedAt ?? 0) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  return {
    insert: (rec) => { rows = [...rows, copy(rec)]; },
    update: (id, patch) => {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) return null;
      const next = { ...rows[i], ...patch };
      rows = rows.map((r, j) => (j === i ? next : r));
      return copy(next);
    },
    get: (id) => { const r = rows.find((x) => x.id === id); return r ? copy(r) : null; },
    open: () => rows.filter((r) => r.endedAt === null).sort((a, b) => b.raisedAt - a.raisedAt).map(copy),
    history: (q) => rows.filter((r) => matches(r, q)).sort(byEnd).slice(0, Math.min(Math.max(1, q.limit), NOTIFICATION_HISTORY_MAX + 1)).map(copy),
    prune: (now) => {
      const ended = rows.filter((r) => r.endedAt !== null).sort(byEnd);
      const keep = new Set(ended.filter((r) => (r.endedAt ?? 0) >= now - NOTIFICATION_KEEP_DAYS * DAY_MS).slice(0, NOTIFICATION_KEEP_ROWS).map((r) => r.id));
      const before = rows.length;
      rows = rows.filter((r) => r.endedAt === null || keep.has(r.id));
      return before - rows.length;
    },
  };
}

interface Row {
  id: string; key: string; kind: string; session_id: string; computer_id: string | null; computer: string | null;
  title: string; detail: string; raised_at: number; ended_at: number | null; end_reason: string | null;
  ended_by: string | null; dismissed_at: number | null; dismissed_by: string | null; alert_id: string | null;
}

const COLUMNS: ReadonlyArray<[keyof NotificationRecord, keyof Row]> = [
  ['id', 'id'], ['key', 'key'], ['kind', 'kind'], ['sessionId', 'session_id'], ['computerId', 'computer_id'],
  ['computer', 'computer'], ['title', 'title'], ['detail', 'detail'], ['raisedAt', 'raised_at'], ['endedAt', 'ended_at'],
  ['end', 'end_reason'], ['endedBy', 'ended_by'], ['dismissedAt', 'dismissed_at'], ['dismissedBy', 'dismissed_by'],
  ['alertId', 'alert_id'],
];

function fromRow(r: Row): NotificationRecord {
  return {
    id: r.id, key: r.key, kind: r.kind as NotificationKind, sessionId: r.session_id, computerId: r.computer_id,
    computer: r.computer, title: r.title, detail: r.detail, raisedAt: r.raised_at, endedAt: r.ended_at,
    end: r.end_reason as NotificationEnd | null, endedBy: r.ended_by, dismissedAt: r.dismissed_at,
    dismissedBy: r.dismissed_by, alertId: r.alert_id,
  };
}

export function sqliteNotificationStore(db: Database.Database): NotificationStore {
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL,
    kind TEXT NOT NULL,
    session_id TEXT NOT NULL,
    computer_id TEXT,
    computer TEXT,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    raised_at INTEGER NOT NULL,
    ended_at INTEGER,
    end_reason TEXT,
    ended_by TEXT,
    dismissed_at INTEGER,
    dismissed_by TEXT,
    alert_id TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_ended ON notifications (ended_at);`);
  const insert = db.prepare(`INSERT INTO notifications (${COLUMNS.map(([, c]) => c).join(', ')})
    VALUES (${COLUMNS.map(([k]) => `@${k}`).join(', ')})`);
  const get = db.prepare('SELECT * FROM notifications WHERE id = ?');
  const open = db.prepare('SELECT * FROM notifications WHERE ended_at IS NULL ORDER BY raised_at DESC');
  const pruneOld = db.prepare('DELETE FROM notifications WHERE ended_at IS NOT NULL AND ended_at < ?');
  const pruneMany = db.prepare(`DELETE FROM notifications WHERE ended_at IS NOT NULL AND id NOT IN
    (SELECT id FROM notifications WHERE ended_at IS NOT NULL ORDER BY ended_at DESC, id DESC LIMIT ?)`);
  return {
    insert: (rec) => { insert.run(rec); },
    update: (id, patch) => {
      const sets = COLUMNS.filter(([k]) => k !== 'id' && k in patch);
      if (sets.length > 0) {
        db.prepare(`UPDATE notifications SET ${sets.map(([k, c]) => `${c} = @${k}`).join(', ')} WHERE id = @id`).run({ ...patch, id });
      }
      const row = get.get(id) as Row | undefined;
      return row ? fromRow(row) : null;
    },
    get: (id) => { const row = get.get(id) as Row | undefined; return row ? fromRow(row) : null; },
    open: () => (open.all() as Row[]).map(fromRow),
    history: (q) => {
      const where = ['ended_at IS NOT NULL'];
      const args: Array<string | number> = [];
      if (q.before !== undefined) {
        if (q.before.id === undefined) { where.push('ended_at < ?'); args.push(q.before.at); }
        else { where.push('(ended_at < ? OR (ended_at = ? AND id < ?))'); args.push(q.before.at, q.before.at, q.before.id); }
      }
      if (q.kind) { where.push('kind = ?'); args.push(q.kind); }
      if (q.computerId === 'local') where.push('computer_id IS NULL');
      else if (q.computerId) { where.push('computer_id = ?'); args.push(q.computerId); }
      // One past the most a page shows, so a caller can tell there is more.
      args.push(Math.min(Math.max(1, q.limit), NOTIFICATION_HISTORY_MAX + 1));
      const rows = db.prepare(`SELECT * FROM notifications WHERE ${where.join(' AND ')} ORDER BY ended_at DESC, id DESC LIMIT ?`).all(...args) as Row[];
      return rows.map(fromRow);
    },
    prune: (now) => pruneOld.run(now - NOTIFICATION_KEEP_DAYS * DAY_MS).changes + pruneMany.run(NOTIFICATION_KEEP_ROWS).changes,
  };
}
