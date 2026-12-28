// callRecords.ts — finished voice calls, kept for review (Dec 15 2026). A call used to live only in the window that made
// it, and only until Close, a reload or the next call; a phone's call never reached the desktop at all. Every call that
// ends on this server is now saved here, as callMemory.ts keeps its own table in sessions.db (created on first use):
//
//   voice_calls  id, session_id (null: a Voice-central call), title, device ('mac' | 'remote'), owner_key, started_at,
//                ended_at, end_reason, lines (JSON [{ role, text }]), reviewed_at
//
// Kept: the newest CALLS_MAX, none older than KEEP_DAYS. Lines are capped (LINES_MAX, LINE_MAX) as they are saved.

import type { SqlDatabase } from '../mcp/activity.js';

export const CALLS_MAX = 200;
export const KEEP_DAYS = 90;
export const LINES_MAX = 400;
export const LINE_MAX = 4_000;

export type CallLineRole = 'you' | 'aasc' | 'central';

export interface CallLine {
  role: CallLineRole;
  text: string;
}

export interface CallRecord {
  id: string;
  sessionId: string | null;
  title: string;
  device: 'mac' | 'remote';
  /** The remote caller's sign-in lineage ('' for this Mac): a Voice-central call is shown only to the device that made it. */
  ownerKey: string;
  startedAt: number;
  endedAt: number;
  endReason: string;
  reviewedAt: number | null;
}

export interface CallRecordWithLines extends CallRecord {
  lines: CallLine[];
}

export interface NewCallRecord {
  id: string;
  sessionId: string | null;
  title: string;
  isLocal: boolean;
  ownerKey: string;
  startedAt: number;
  endedAt: number;
  endReason: string;
  lines: readonly CallLine[];
}

export interface CallRecords {
  save(call: NewCallRecord): void;
  /** Newest first; with `sessionId`, that session's calls only (null: the Voice central's). */
  list(filter?: { sessionId?: string | null }): CallRecord[];
  get(id: string): CallRecordWithLines | null;
  markReviewed(id: string): boolean;
  remove(id: string): boolean;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS voice_calls (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    title TEXT NOT NULL,
    device TEXT NOT NULL,
    owner_key TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    end_reason TEXT NOT NULL,
    lines TEXT NOT NULL,
    reviewed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_voice_calls_session ON voice_calls(session_id, started_at);
`;

interface Row {
  id: string;
  session_id: string | null;
  title: string;
  device: string;
  owner_key: string;
  started_at: number;
  ended_at: number;
  end_reason: string;
  lines?: string;
  reviewed_at: number | null;
}

const ROLES: ReadonlySet<string> = new Set(['you', 'aasc', 'central']);

function toRecord(row: Row): CallRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    title: row.title,
    device: row.device === 'remote' ? 'remote' : 'mac',
    ownerKey: row.owner_key ?? '',
    startedAt: row.started_at,
    endedAt: row.ended_at,
    endReason: row.end_reason,
    reviewedAt: row.reviewed_at,
  };
}

function parseLines(raw: string | undefined): CallLine[] {
  try {
    const parsed = JSON.parse(raw ?? '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((l) => {
      const role = (l as { role?: unknown })?.role;
      const text = (l as { text?: unknown })?.text;
      return typeof role === 'string' && ROLES.has(role) && typeof text === 'string' ? [{ role: role as CallLineRole, text }] : [];
    });
  } catch {
    return [];
  }
}

/** A session got a new id: its saved calls go with it, as its notes and prompts do (db.ts migrateSessionId). */
export function moveCallRecords(db: SqlDatabase, oldId: string, newId: string): void {
  db.exec(SCHEMA);
  db.prepare('UPDATE voice_calls SET session_id = ? WHERE session_id = ?').run(newId, oldId);
}

export function createCallRecords(opts: { db: () => SqlDatabase; now?: () => number }): CallRecords {
  const now = opts.now ?? Date.now;
  let db: SqlDatabase | null = null;
  const ready = (): SqlDatabase => {
    if (db !== null) return db;
    const opened = opts.db();
    opened.exec(SCHEMA);
    db = opened;
    return opened;
  };
  const rows = (sql: string, ...params: Array<string | number | null>): Row[] => ready().prepare(sql).all(...params) as Row[];
  const write = (sql: string, ...params: Array<string | number | null>): number => {
    const statement = ready().prepare(sql);
    const result = Reflect.apply(statement.run, statement, params) as { changes?: number } | undefined;
    return result?.changes ?? 0;
  };
  const COLUMNS = 'id, session_id, title, device, owner_key, started_at, ended_at, end_reason, reviewed_at';

  return {
    save(call) {
      const lines = call.lines
        .filter((l) => l.text.trim() !== '')
        .slice(-LINES_MAX)
        .map((l) => ({ role: l.role, text: l.text.slice(0, LINE_MAX) }));
      // A call nobody spoke in is not worth reviewing.
      if (lines.length === 0) return;
      write(
        'INSERT OR REPLACE INTO voice_calls (id, session_id, title, device, owner_key, started_at, ended_at, end_reason, lines, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)',
        call.id, call.sessionId, call.title.slice(0, 200), call.isLocal ? 'mac' : 'remote', call.ownerKey, call.startedAt, call.endedAt,
        call.endReason.slice(0, 60), JSON.stringify(lines),
      );
      write('DELETE FROM voice_calls WHERE started_at < ?', now() - KEEP_DAYS * 86_400_000);
      write(`DELETE FROM voice_calls WHERE id NOT IN (SELECT id FROM voice_calls ORDER BY started_at DESC LIMIT ${CALLS_MAX})`);
    },
    list(filter = {}) {
      if (filter.sessionId === undefined) return rows(`SELECT ${COLUMNS} FROM voice_calls ORDER BY started_at DESC`).map(toRecord);
      if (filter.sessionId === null) return rows(`SELECT ${COLUMNS} FROM voice_calls WHERE session_id IS NULL ORDER BY started_at DESC`).map(toRecord);
      return rows(`SELECT ${COLUMNS} FROM voice_calls WHERE session_id = ? ORDER BY started_at DESC`, filter.sessionId).map(toRecord);
    },
    get(id) {
      const [row] = rows('SELECT * FROM voice_calls WHERE id = ?', id);
      return row ? { ...toRecord(row), lines: parseLines(row.lines) } : null;
    },
    markReviewed: (id) => write('UPDATE voice_calls SET reviewed_at = ? WHERE id = ? AND reviewed_at IS NULL', now(), id) > 0,
    remove: (id) => write('DELETE FROM voice_calls WHERE id = ?', id) > 0,
  };
}

/** A call's transcript and the Voice central's replies, in the order they were said. */
export function callLinesOf(
  transcript: readonly { role: 'user' | 'assistant'; text: string; startMs: number }[],
  replies: readonly { at: number; text: string }[],
  startedAt: number,
): CallLine[] {
  const spoken = transcript.map((l) => ({ at: startedAt + l.startMs, line: { role: l.role === 'user' ? 'you' : 'aasc', text: l.text } as CallLine }));
  const central = replies.map((r) => ({ at: r.at, line: { role: 'central', text: r.text } as CallLine }));
  return [...spoken, ...central].sort((a, b) => a.at - b.at).map((x) => x.line);
}
