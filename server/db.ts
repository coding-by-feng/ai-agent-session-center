// db.ts — SQLite persistence layer for all session data
// Stores sessions, prompts, responses, tool calls, events, and notes in data/sessions.db
// so all browsers (localhost, LAN IP, etc.) see the same data.

import Database from 'better-sqlite3';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { databaseDirectory } from './dbPaths.js';
import log from './logger.js';
import { sanitizeModelId, extractModelFromCommand } from './config.js';
import { encodeQueue, decodeQueueRow, nextQueueVersion } from './sessionQueueCodec.js';
import { createCentralBook, installCentralBook } from './centralBook.js';
import { createSessionLaunchStore, installSessionLaunch, moveSessionLaunch, noteSessionLaunch, removeSessionLaunch } from './sessionLaunch.js';
import { createSessionFamilyStore, installSessionFamily, moveFamily, removeFamily } from './sessionFamily.js';
import { migrateMobileDeviceCodeRefs } from './mobile/deviceCodeRefMigration.js';
import { MOBILE_DEVICES_DDL, migrateMobileDevicePlatforms } from './mobile/devicePlatformMigration.js';
import { migrateMobileDeviceOrigin } from './mobile/deviceOriginMigration.js';
import { moveCallRecords } from './voice/callRecords.js';
import { joinQueues } from '../src/lib/queueJoin.js';
import type { SqlDatabase } from './mcp/activity.js';
import type { SessionQueueRecord, SessionQueueRow } from './sessionQueueCodec.js';
import type { ProjectActivity } from './knownProjects.js';
import type { Session } from '../src/types/session.js';
import type {
  DbSessionRow, DbPromptRow, DbResponseRow, DbToolCallRow, DbEventRow, DbNoteRow,
  SessionDetailResponse, SessionSearchResponse, SessionSearchParams,
  FullTextSearchResult, FullTextSearchResponse,
  PromptKind, PromptTraceRow, PromptSearchParams, PromptSearchResponse,
} from '../src/types/api.js';
import type {
  DistinctProject,
} from '../src/types/analytics.js';
import type { AgendaTask } from '../src/types/agenda.js';
import { addAgendaFocusColumn, addAgendaParentColumn, addAgendaProgressColumns, addAgendaReviewColumns, addAgendaRoomColumn, addAgendaSessionsColumn, addAgendaSuperfocusColumn, parseAgendaRoom, parseAgendaSessions } from './agendaTaskChanges.js';
import type { DailyPromptRow } from '../src/lib/dailyReview.js';
import type { StoredDailySummary } from './dailyReview.js';

const DB_DIR = databaseDirectory();
const DB_PATH = join(DB_DIR, 'sessions.db');

mkdirSync(DB_DIR, { recursive: true });

const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');

// ---- Schema ----

db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    project_path TEXT,
    project_name TEXT,
    title TEXT,
    model TEXT,
    status TEXT,
    source TEXT DEFAULT 'hook',
    label TEXT,
    summary TEXT,
    remark TEXT,
    team_id TEXT,
    team_role TEXT,
    character_model TEXT,
    accent_color TEXT,
    started_at INTEGER,
    ended_at INTEGER,
    last_activity_at INTEGER,
    total_prompts INTEGER DEFAULT 0,
    total_tool_calls INTEGER DEFAULT 0,
    archived INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_project_path ON sessions(project_path);
  CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
  CREATE INDEX IF NOT EXISTS idx_sessions_started_at ON sessions(started_at);
  CREATE INDEX IF NOT EXISTS idx_sessions_last_activity_at ON sessions(last_activity_at);

  CREATE TABLE IF NOT EXISTS prompts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    text TEXT,
    timestamp INTEGER,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
  );
  CREATE INDEX IF NOT EXISTS idx_prompts_session_id ON prompts(session_id);
  CREATE INDEX IF NOT EXISTS idx_prompts_timestamp ON prompts(timestamp);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_prompts_dedup ON prompts(session_id, timestamp);

  CREATE TABLE IF NOT EXISTS responses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    text_excerpt TEXT,
    timestamp INTEGER,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
  );
  CREATE INDEX IF NOT EXISTS idx_responses_session_id ON responses(session_id);
  CREATE INDEX IF NOT EXISTS idx_responses_timestamp ON responses(timestamp);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_responses_dedup ON responses(session_id, timestamp);

  CREATE TABLE IF NOT EXISTS tool_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    tool_name TEXT,
    tool_input_summary TEXT,
    timestamp INTEGER,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
  );
  CREATE INDEX IF NOT EXISTS idx_tool_calls_session_id ON tool_calls(session_id);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_timestamp ON tool_calls(timestamp);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_tool_name ON tool_calls(tool_name);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_calls_dedup ON tool_calls(session_id, timestamp, tool_name);

  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    event_type TEXT,
    detail TEXT,
    timestamp INTEGER,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
  );
  CREATE INDEX IF NOT EXISTS idx_events_session_id ON events(session_id);
  CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);

  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    text TEXT,
    created_at INTEGER,
    updated_at INTEGER,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
  );
  CREATE INDEX IF NOT EXISTS idx_notes_session_id ON notes(session_id);

  -- Media embedded in notes. Only metadata lives here; the bytes are files
  -- under <data dir>/note-media/<session_id>/<id>.<ext> so a 40 MB screen
  -- recording never becomes a 40 MB TEXT row that every notes fetch reloads.
  CREATE TABLE IF NOT EXISTS note_media (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    name TEXT,
    mime TEXT NOT NULL,
    ext TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_note_media_session_id ON note_media(session_id);
  CREATE INDEX IF NOT EXISTS idx_note_media_created_at ON note_media(created_at);

  CREATE TABLE IF NOT EXISTS agenda_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    priority TEXT NOT NULL DEFAULT 'medium',
    tags TEXT NOT NULL DEFAULT '[]',
    due_date TEXT,
    completed INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_agenda_tasks_priority ON agenda_tasks(priority);
  CREATE INDEX IF NOT EXISTS idx_agenda_tasks_completed ON agenda_tasks(completed);

  -- Per-session prompt queue, shared across every device.
  --
  -- Until Aug 2026 the queue lived ONLY in each browser's IndexedDB, so a
  -- phone at http://<lan-ip>:<port> and the desktop app kept entirely separate
  -- queues that never synced — the same session showed "QUEUE (0)" on one and
  -- a full list on the other. This table is the shared source of truth.
  --
  -- items and automation are stored as JSON documents rather than normalized
  -- columns ON PURPOSE. The windows decide when an item goes; the server only
  -- sends the one it is asked to and moves it on (server/queueItemSend.ts,
  -- Dec 24 2026), with the client's own type (src/types/queue.ts).
  -- Normalizing would mean mirroring ~18 QueueItem fields here and keeping
  -- them in lockstep with that type forever, where a missed field silently
  -- drops user data. A JSON blob carries new fields for free and cannot
  -- drift. (No backticks in this comment — it sits inside a JS template
  -- literal, where one would terminate the SQL string early.)
  CREATE TABLE IF NOT EXISTS session_queues (
    session_id TEXT PRIMARY KEY,
    items TEXT NOT NULL,
    automation TEXT,
    updated_at INTEGER NOT NULL
  );

  -- Messages a chat sent and the agent hasn't taken yet (server/untakenPrompts.ts).
  CREATE TABLE IF NOT EXISTS sent_messages (
    key TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    text TEXT NOT NULL,
    images TEXT NOT NULL,
    at INTEGER NOT NULL
  );

  -- The PROMPTS Days view's kept summaries (server/dailyReview.ts), one per local day.
  -- fingerprint names the prompts a summary was written from, so a newer prompt marks it stale.
  CREATE TABLE IF NOT EXISTS daily_reviews (
    day TEXT PRIMARY KEY,
    summary TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_count INTEGER NOT NULL,
    session_count INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    generated_at INTEGER NOT NULL
  );
`);

log.info('db', `SQLite database opened: ${DB_PATH}`);

// ---- Schema migration: add columns to a pre-existing sessions table ----
// `CREATE TABLE IF NOT EXISTS` above is a NO-OP on a database that already
// exists, so a column added to that statement never reaches an installed user —
// their table keeps the shape it was first created with and every read of the
// new column throws "no such column". Add them in place instead. Idempotent:
// PRAGMA table_info is the source of truth, so this is safe to run every boot.
try {
  const existing = new Set(
    (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((c) => c.name),
  );
  const ADDED_COLUMNS: Array<{ name: string; ddl: string }> = [
    // User-authored progress note shown under the session title in the detail
    // rail. Nullable with no default — an existing row simply has no remark.
    { name: 'remark', ddl: 'ALTER TABLE sessions ADD COLUMN remark TEXT' },
    // Opt-in for remote (non-loopback) devices. INTEGER 0/1, defaulting to 0 —
    // an existing row is hidden, which is the point: deny by default cannot be
    // retrofitted if the migration back-fills the permissive value.
    { name: 'remote_visible', ddl: 'ALTER TABLE sessions ADD COLUMN remote_visible INTEGER DEFAULT 0' },
    // DEFAULT 1, unlike remote_visible's 0: ALTER TABLE back-fills every
    // existing row with the default, and the AI popup was already on for all
    // of them. A 0 default would silently switch the feature off for every
    // session the user already had.
    { name: 'ai_popup_enabled', ddl: 'ALTER TABLE sessions ADD COLUMN ai_popup_enabled INTEGER DEFAULT 1' },
    // Archive (Dec 17 2026): a kill that keeps the session's room so History can resume it there.
    // `archived_at` marks a deliberate archive (HISTORY's "Archived"); `archive_room` is the room as
    // JSON ({id,name,path}), null when it was in no room. The older `archived` flag is set by every
    // kill, so it can't tell the two apart.
    { name: 'archived_at', ddl: 'ALTER TABLE sessions ADD COLUMN archived_at INTEGER' },
    { name: 'archive_room', ddl: 'ALTER TABLE sessions ADD COLUMN archive_room TEXT' },
  ];
  for (const col of ADDED_COLUMNS) {
    if (existing.has(col.name)) continue;
    db.exec(col.ddl);
    log.info('db', `Schema migration: added sessions.${col.name}`);
  }
} catch (err: unknown) {
  log.warn('db', `Sessions column migration skipped: ${err instanceof Error ? err.message : String(err)}`);
}

// Before `stmts`: the agenda upsert names these columns.
addAgendaFocusColumn(db);
addAgendaSessionsColumn(db);
addAgendaProgressColumns(db);
addAgendaSuperfocusColumn(db);
addAgendaRoomColumn(db);
addAgendaParentColumn(db);
addAgendaReviewColumns(db);

// ---- One-time data cleanup: sanitize contaminated model ids ----
// Older sessions (and the forks/popups that inherited from them) stored a model
// polluted with a stripped ANSI bold escape, e.g. "claude-opus-4-8[1m]". That
// value broke the unquoted `--model` launch flag — zsh treats `[1m]` as a glob
// ("no matches found"), so popup/fork spawning failed. Clean them in place so
// existing sessions launch and display correctly. See sanitizeModelId (config.ts).
// A second contamination shape stored the WHOLE launch command in `model` (the
// old connecting→idle shortcut for hookless CLIs), e.g.
// "/opt/homebrew/…/bin/codex --dangerously-bypass-approvals-and-sandbox". Those
// rows are matched by the space/slash clauses and reduced to the command's real
// `--model` id, or cleared when it pins none — never to the binary name, which
// would come back as an invalid `--model codex` on the next fork/resume.
try {
  const dirty = db
    .prepare(
      `SELECT id, model FROM sessions
       WHERE model LIKE '%[%' OR model LIKE '%' || char(27) || '%' OR model LIKE '%' || char(10) || '%'
          OR model LIKE '% %' OR model LIKE '%/%'`,
    )
    .all() as Array<{ id: string; model: string }>;
  if (dirty.length > 0) {
    const upd = db.prepare('UPDATE sessions SET model = ? WHERE id = ?');
    const clean = (model: string): string =>
      /[\s/]/.test(model) ? extractModelFromCommand(model) : sanitizeModelId(model);
    const fixAll = db.transaction((rows: Array<{ id: string; model: string }>) => {
      for (const row of rows) upd.run(clean(row.model), row.id);
    });
    fixAll(dirty);
    log.info('db', `Sanitized ${dirty.length} contaminated session model id(s)`);
  }
} catch (err: unknown) {
  log.warn('db', `Model sanitize migration skipped: ${err instanceof Error ? err.message : String(err)}`);
}

// ---- Prepared Statements ----

/** A prompt's first and last 2,000 characters (the whole of a shorter one), joined by a newline. */
const PROMPT_ENDS = `CASE WHEN length(text) > 4000 THEN substr(text, 1, 2000) || char(10) || substr(text, -2000) ELSE text END`;

// RESOURCES use counts (Oct 23 2026): prompts that could name a skill, with their time, and
// Claude's Skill calls, each with the latest prompt the USER sent in its session at or before it.
// Harness rows (`<task-notification>`, `<<autonomous-loop-dynamic>>`…) are skipped there
// too: one landing between a typed "/rar" and its Skill call made the call count again.
// The (session_id, timestamp) unique index walks back to the first such prompt. The `…In`
// statements read only the sessions in a JSON list (a phone's shared ones, Oct 24 2026).
const PROMPT_USES_SQL = `SELECT timestamp, ${PROMPT_ENDS} AS text FROM prompts WHERE timestamp >= ? AND text NOT LIKE '<%' AND (instr(text, '/') > 0 OR instr(text, '$') > 0)`;
const SKILL_CALLS_SQL = `
    SELECT t.session_id AS sessionId, t.timestamp AS timestamp, t.tool_input_summary AS input,
      p.timestamp AS promptAt,
      CASE WHEN length(p.text) > 4000 THEN substr(p.text, 1, 2000) || char(10) || substr(p.text, -2000) ELSE p.text END AS prompt
    FROM tool_calls t
    LEFT JOIN prompts p ON p.id = (
      SELECT q.id FROM prompts q
      WHERE q.session_id = t.session_id AND q.timestamp <= t.timestamp AND q.text NOT LIKE '<%'
      ORDER BY q.timestamp DESC LIMIT 1)
    WHERE t.tool_name = 'Skill' AND t.timestamp >= ?`;
const IN_SESSIONS = ' IN (SELECT value FROM json_each(?))';

// How each session ran (sessionLaunch.ts), kept beside its row: a table of its own, so an older AASC ignores it.
installSessionLaunch(createSessionLaunchStore(db));
// Which session created which (sessionFamily.ts): a table of its own too.
installSessionFamily(createSessionFamilyStore(db));
// The centrals that ran here and their names (centralBook.ts).
installCentralBook(createCentralBook(db));

const stmts = {
  upsertSession: db.prepare(`
    INSERT INTO sessions (id, project_path, project_name, title, model, status, source, summary, remark, team_id, team_role, character_model, accent_color, started_at, ended_at, last_activity_at, total_prompts, total_tool_calls, archived)
    VALUES (@id, @project_path, @project_name, @title, @model, @status, @source, @summary, @remark, @team_id, @team_role, @character_model, @accent_color, @started_at, @ended_at, @last_activity_at, @total_prompts, @total_tool_calls, @archived)
    ON CONFLICT(id) DO UPDATE SET
      project_path = @project_path, project_name = @project_name, title = @title,
      model = @model, status = @status, source = @source,
      summary = @summary, remark = @remark, team_id = @team_id, team_role = @team_role,
      character_model = @character_model, accent_color = @accent_color,
      ended_at = @ended_at, last_activity_at = @last_activity_at,
      total_prompts = @total_prompts, total_tool_calls = @total_tool_calls, archived = @archived
  `),

  insertPrompt: db.prepare(`
    INSERT OR IGNORE INTO prompts (session_id, text, timestamp) VALUES (?, ?, ?)
  `),

  insertResponse: db.prepare(`
    INSERT OR IGNORE INTO responses (session_id, text_excerpt, timestamp) VALUES (?, ?, ?)
  `),

  insertToolCall: db.prepare(`
    INSERT OR IGNORE INTO tool_calls (session_id, tool_name, tool_input_summary, timestamp) VALUES (?, ?, ?, ?)
  `),

  insertEvent: db.prepare(`
    INSERT INTO events (session_id, event_type, detail, timestamp) VALUES (?, ?, ?, ?)
  `),

  insertNote: db.prepare(`
    INSERT INTO notes (session_id, text, created_at, updated_at) VALUES (?, ?, ?, ?)
  `),

  // Queries
  getSessionById: db.prepare('SELECT * FROM sessions WHERE id = ?'),
  getAllSessions: db.prepare('SELECT * FROM sessions ORDER BY last_activity_at DESC'),
  getSessionsByProjectPath: db.prepare('SELECT * FROM sessions WHERE project_path = ? ORDER BY last_activity_at DESC'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
  updateSessionArchived: db.prepare('UPDATE sessions SET archived = ? WHERE id = ?'),
  markSessionArchive: db.prepare('UPDATE sessions SET archived_at = ?, archive_room = ? WHERE id = ?'),
  clearSessionArchive: db.prepare('UPDATE sessions SET archived_at = NULL, archive_room = NULL WHERE id = ?'),
  // Dec 19 2026 (plan D12): an archived card leaves memory, so whether it was shared is kept on its row.
  setSessionRowRemoteVisible: db.prepare('UPDATE sessions SET remote_visible = ? WHERE id = ?'),
  archivedSharedRows: db.prepare('SELECT * FROM sessions WHERE archived_at IS NOT NULL AND remote_visible = 1 ORDER BY archived_at DESC LIMIT ?'),
  updateSessionSummary: db.prepare('UPDATE sessions SET summary = ? WHERE id = ?'),
  updateSessionRemark: db.prepare('UPDATE sessions SET remark = ? WHERE id = ?'),
  updateSessionTitle: db.prepare('UPDATE sessions SET title = ? WHERE id = ?'),

  getPromptsBySession: db.prepare('SELECT * FROM prompts WHERE session_id = ? ORDER BY timestamp ASC'),
  // commandUsage.ts: prompts that may name a /command or $skill, harness tags (`<…`) left out.
  // A long prompt is read by its two ends only (where a /command sits), so a pasted log
  // costs 4 KB, not megabytes: the whole 90 days used to be ~30 MB of text (Oct 21 2026).
  getPromptTextsSince: db.prepare(`SELECT ${PROMPT_ENDS} AS text FROM prompts WHERE timestamp >= ? AND text NOT LIKE '<%' AND (instr(text, '/') > 0 OR instr(text, '$') > 0)`),
  getPromptTextsSinceIn: db.prepare(`SELECT ${PROMPT_ENDS} AS text FROM prompts WHERE timestamp >= ? AND text NOT LIKE '<%' AND (instr(text, '/') > 0 OR instr(text, '$') > 0) AND session_id IN (SELECT value FROM json_each(?))`),
  getPromptUsesSince: db.prepare(PROMPT_USES_SQL),
  getPromptUsesSinceIn: db.prepare(`${PROMPT_USES_SQL} AND session_id${IN_SESSIONS}`),
  getSkillCallsSince: db.prepare(SKILL_CALLS_SQL),
  getSkillCallsSinceIn: db.prepare(`${SKILL_CALLS_SQL} AND t.session_id${IN_SESSIONS}`),
  getResponsesBySession: db.prepare('SELECT * FROM responses WHERE session_id = ? ORDER BY timestamp ASC'),
  getToolCallsBySession: db.prepare('SELECT * FROM tool_calls WHERE session_id = ? ORDER BY timestamp ASC'),
  getEventsBySession: db.prepare('SELECT * FROM events WHERE session_id = ? ORDER BY timestamp ASC'),
  getNotesBySession: db.prepare('SELECT * FROM notes WHERE session_id = ? ORDER BY created_at DESC'),
  getNoteById: db.prepare('SELECT * FROM notes WHERE id = ?'),
  updateNoteText: db.prepare('UPDATE notes SET text = ?, updated_at = ? WHERE id = ?'),
  deleteNote: db.prepare('DELETE FROM notes WHERE id = ?'),

  insertNoteMedia: db.prepare(`
    INSERT INTO note_media (id, session_id, name, mime, ext, bytes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `),
  getNoteMediaById: db.prepare('SELECT * FROM note_media WHERE id = ?'),
  getNoteMediaOlderThan: db.prepare('SELECT * FROM note_media WHERE created_at < ?'),
  getNoteMediaBySession: db.prepare('SELECT * FROM note_media WHERE session_id = ?'),
  deleteNoteMediaById: db.prepare('DELETE FROM note_media WHERE id = ?'),

  // ---- Shared per-session prompt queue ----
  getSessionQueue: db.prepare('SELECT * FROM session_queues WHERE session_id = ?'),
  getAllSessionQueues: db.prepare('SELECT * FROM session_queues'),
  getQueuesBeingSent: db.prepare(`SELECT * FROM session_queues WHERE items LIKE '%"state":"sending"%'`),
  moveSentMessages: db.prepare('UPDATE sent_messages SET session_id = ? WHERE session_id = ?'),
  moveSessionQueue: db.prepare('UPDATE OR REPLACE session_queues SET session_id = ? WHERE session_id = ?'),
  upsertSessionQueue: db.prepare(`
    INSERT INTO session_queues (session_id, items, automation, updated_at)
    VALUES (@session_id, @items, @automation, @updated_at)
    ON CONFLICT(session_id) DO UPDATE SET
      items = @items, automation = @automation, updated_at = @updated_at
  `),
  deleteSessionQueue: db.prepare('DELETE FROM session_queues WHERE session_id = ?'),
  // Reference check for the orphan sweep. Deliberately NOT session-scoped: note
  // text can be copy-pasted between sessions, and deleting media still shown
  // somewhere is worse than keeping a few extra bytes.
  countNotesReferencing: db.prepare(
    "SELECT COUNT(*) AS n FROM notes WHERE text LIKE '%' || ? || '%'",
  ),

  // Cascade delete helpers
  deletePromptsBySession: db.prepare('DELETE FROM prompts WHERE session_id = ?'),
  deleteResponsesBySession: db.prepare('DELETE FROM responses WHERE session_id = ?'),
  deleteToolCallsBySession: db.prepare('DELETE FROM tool_calls WHERE session_id = ?'),
  deleteEventsBySession: db.prepare('DELETE FROM events WHERE session_id = ?'),
  deleteNotesBySession: db.prepare('DELETE FROM notes WHERE session_id = ?'),

  // Search
  searchPrompts: db.prepare(`SELECT p.*, s.project_name FROM prompts p JOIN sessions s ON p.session_id = s.id WHERE p.text LIKE ? ORDER BY p.timestamp DESC LIMIT ? OFFSET ?`),
  searchResponses: db.prepare(`SELECT r.*, s.project_name FROM responses r JOIN sessions s ON r.session_id = s.id WHERE r.text_excerpt LIKE ? ORDER BY r.timestamp DESC LIMIT ? OFFSET ?`),
  countSearchPrompts: db.prepare('SELECT COUNT(*) as cnt FROM prompts WHERE text LIKE ?'),
  countSearchResponses: db.prepare('SELECT COUNT(*) as cnt FROM responses WHERE text_excerpt LIKE ?'),

  // Analytics
  distinctProjects: db.prepare(`SELECT DISTINCT project_path, project_name FROM sessions WHERE project_path IS NOT NULL AND project_path != '' ORDER BY project_name`),
  projectActivity: db.prepare(`SELECT project_path, SUM(CASE WHEN started_at >= ? THEN 1 ELSE 0 END) AS recent, MAX(last_activity_at) AS last FROM sessions WHERE project_path IS NOT NULL AND project_path != '' GROUP BY project_path`),

  // Agenda tasks
  upsertAgendaTask: db.prepare(`
    INSERT INTO agenda_tasks (id, title, description, priority, tags, due_date, completed, completed_at, focused_at, superfocused_at, sessions, room, parent_id, started_at, review_at, status_note, note_by, sort_order, created_at, updated_at)
    VALUES (@id, @title, @description, @priority, @tags, @due_date, @completed, @completed_at, @focused_at, @superfocused_at, @sessions, @room, @parent_id, @started_at, @review_at, @status_note, @note_by, @sort_order, @created_at, @updated_at)
    ON CONFLICT(id) DO UPDATE SET
      title = @title, description = @description, priority = @priority, tags = @tags,
      due_date = @due_date, completed = @completed, completed_at = @completed_at, focused_at = @focused_at, superfocused_at = @superfocused_at, sessions = @sessions, room = @room, parent_id = @parent_id, started_at = @started_at, review_at = @review_at, status_note = @status_note, note_by = @note_by, sort_order = @sort_order, updated_at = @updated_at
  `),
  getAllAgendaTasks: db.prepare('SELECT * FROM agenda_tasks ORDER BY created_at DESC'),
  getAgendaTasksByCompleted: db.prepare('SELECT * FROM agenda_tasks WHERE completed = ? ORDER BY created_at DESC'),
  getAgendaTaskById: db.prepare('SELECT * FROM agenda_tasks WHERE id = ?'),
  deleteAgendaTask: db.prepare('DELETE FROM agenda_tasks WHERE id = ?'),
};

// Batch insert transaction for persisting full session state
const persistSessionTx = db.transaction((session: Session) => {
  stmts.upsertSession.run({
    id: session.sessionId,
    project_path: session.projectPath || '',
    project_name: session.projectName || '',
    title: session.title || '',
    model: session.model || '',
    status: session.status || '',
    source: session.source || 'hook',
    summary: session.summary || null,
    // Safe to include in the ON CONFLICT set above BECAUSE this writes the
    // in-memory session's own value — a hook upsert re-writes the same remark
    // rather than blanking it. That holds only while `remark` is preserved on
    // the in-memory session across re-keys (see reKeyResumedSession) — if a
    // code path ever rebuilds a Session without it, this silently erases the
    // user's note on the next hook event.
    remark: session.remark || null,
    team_id: session.teamId || null,
    team_role: session.teamRole || null,
    character_model: session.characterModel || null,
    accent_color: session.accentColor || null,
    started_at: session.startedAt || null,
    ended_at: session.endedAt || null,
    last_activity_at: session.lastActivityAt || null,
    total_prompts: session.promptHistory?.length || 0,
    total_tool_calls: session.totalToolCalls || 0,
    archived: session.archived || 0,
  });

  if (session.promptHistory?.length) {
    for (const p of session.promptHistory) {
      stmts.insertPrompt.run(session.sessionId, p.text, p.timestamp);
    }
  }

  if (session.responseLog?.length) {
    for (const r of session.responseLog) {
      stmts.insertResponse.run(session.sessionId, r.text, r.timestamp);
    }
  }

  if (session.toolLog?.length) {
    for (const t of session.toolLog) {
      stmts.insertToolCall.run(session.sessionId, t.tool, t.input, t.timestamp);
    }
  }

  if (session.events?.length) {
    for (const e of session.events) {
      stmts.insertEvent.run(session.sessionId, e.type, e.detail || '', e.timestamp);
    }
  }
});

// ---- Exports: Session CRUD ----

/** Upsert a full session with all child records (prompts, responses, tools, events). */
export function upsertSession(session: Session): void {
  try {
    persistSessionTx(session);
  } catch (err: unknown) {
    log.warn('db', `Failed to upsert session ${session.sessionId}: ${(err as Error).message}`);
  }
  noteSessionLaunch(session);
}

/** One session's history row alone (no prompts, tools or events), or null. */
export function getSessionRow(id: string): DbSessionRow | null {
  return (stmts.getSessionById.get(id) as DbSessionRow | undefined) ?? null;
}

/** Get a single session by ID with all child records. */
export function getSessionDetail(id: string): SessionDetailResponse | null {
  const session = stmts.getSessionById.get(id) as DbSessionRow | undefined;
  if (!session) return null;
  return {
    session,
    prompts: stmts.getPromptsBySession.all(id) as DbPromptRow[],
    responses: stmts.getResponsesBySession.all(id) as DbResponseRow[],
    tool_calls: stmts.getToolCallsBySession.all(id) as DbToolCallRow[],
    events: stmts.getEventsBySession.all(id) as DbEventRow[],
    notes: stmts.getNotesBySession.all(id) as DbNoteRow[],
  };
}

/**
 * Persist one prompt at full length.
 *
 * The in-memory `promptHistory` is capped and may truncate long prompts
 * (`server/sessionTrim.ts`), and `upsertSession` re-inserts from that capped
 * copy — so this must be called with the ORIGINAL text *before* the trimmed
 * entry is pushed. `insertPrompt` is `INSERT OR IGNORE` against
 * `UNIQUE(session_id, timestamp)`, so the full row written here wins and the
 * later truncated re-insert is ignored. Pass the same timestamp used for the
 * in-memory entry or the dedup key won't match and you'll store both.
 */
export function insertFullPrompt(sessionId: string, text: string, timestamp: number): void {
  try {
    stmts.insertPrompt.run(sessionId, text, timestamp);
  } catch {
    // Non-fatal: the capped copy still reaches the DB via upsertSession.
  }
}

/** Return persisted prompts for a session — used to restore promptHistory after a server clear-all. */
export function getPromptsForSession(id: string): Array<{ text: string; timestamp: number }> {
  return (stmts.getPromptsBySession.all(id) as DbPromptRow[]).map((r) => ({
    text: r.text ?? '',
    timestamp: r.timestamp ?? 0,
  }));
}

/**
 * The text of the prompts since `sinceMs` that may name a /command or $skill
 * (harness tags left out), of `sessionIds` only when given — what
 * `commandUsage.ts` counts to rank the `/` lists by use (Oct 21 2026).
 */
export function getPromptTextsSince(sinceMs: number, sessionIds: string[] | null): string[] {
  const rows = (sessionIds
    ? stmts.getPromptTextsSinceIn.all(sinceMs, JSON.stringify(sessionIds))
    : stmts.getPromptTextsSince.all(sinceMs)) as Array<{ text: string | null }>;
  return rows.map((r) => r.text ?? '');
}

/** Prompts since `sinceMs` that could name a skill or command, with their time (resourceUsage.ts); `sessionIds` limits them. */
export function getPromptUsesSince(sinceMs: number, sessionIds: string[] | null = null): Array<{ timestamp: number; text: string }> {
  const rows = (sessionIds
    ? stmts.getPromptUsesSinceIn.all(sinceMs, JSON.stringify(sessionIds))
    : stmts.getPromptUsesSince.all(sinceMs)) as Array<{ timestamp: number; text: string | null }>;
  return rows.map((r) => ({ timestamp: r.timestamp, text: r.text ?? '' }));
}

/** Claude's Skill tool calls since `sinceMs`, each with the user prompt it answered (or null); `sessionIds` limits them. */
export function getSkillCallsSince(sinceMs: number, sessionIds: string[] | null = null): Array<{
  sessionId: string; timestamp: number; input: string; promptAt: number | null; prompt: string | null;
}> {
  const rows = (sessionIds
    ? stmts.getSkillCallsSinceIn.all(sinceMs, JSON.stringify(sessionIds))
    : stmts.getSkillCallsSince.all(sinceMs)) as Array<{
    sessionId: string; timestamp: number; input: string | null; promptAt: number | null; prompt: string | null;
  }>;
  return rows.map((r) => ({ sessionId: r.sessionId, timestamp: r.timestamp, input: r.input ?? '', promptAt: r.promptAt, prompt: r.prompt }));
}

export function getSessionsByProjectPath(projectPath: string): DbSessionRow[] {
  return stmts.getSessionsByProjectPath.all(projectPath) as DbSessionRow[];
}

export function getAllPersistedSessions(): DbSessionRow[] {
  return stmts.getAllSessions.all() as DbSessionRow[];
}

/** Cascade-delete a session and all child records. */
export const deleteSessionCascade: (id: string) => void = db.transaction((id: string) => {
  stmts.deletePromptsBySession.run(id);
  stmts.deleteResponsesBySession.run(id);
  stmts.deleteToolCallsBySession.run(id);
  stmts.deleteEventsBySession.run(id);
  stmts.deleteNotesBySession.run(id);
  // The shared queue has no FK to sessions (it is written before a session row
  // may exist), so it would otherwise outlive the session forever.
  stmts.deleteSessionQueue.run(id);
  removeSessionLaunch(id);
  removeFamily(id);
  stmts.deleteSession.run(id);
});

/** The room an archived session came from; `path` is its parents' names and its own, for the label. */
export interface ArchiveRoom { id: string; name: string; path: string }

/** Mark a session archived (HISTORY → Archived) with the room it was in, or none. */
export function markSessionArchive(id: string, room: ArchiveRoom | null, at = Date.now()): boolean {
  return stmts.markSessionArchive.run(at, room ? JSON.stringify(room) : null, id).changes > 0;
}

/** Keep on the row whether the session was shared with remote devices (Dec 19 2026, plan D12: set at archive). */
export function setSessionRowRemoteVisible(id: string, shared: boolean): void {
  stmts.setSessionRowRemoteVisible.run(shared ? 1 : 0, id);
}

/** Archived sessions that were shared when archived, newest first: what a remote device's Archived lists. */
export function getArchivedSharedSessions(limit = 200): DbSessionRow[] {
  return stmts.archivedSharedRows.all(Math.max(1, Math.min(500, limit))) as DbSessionRow[];
}

/** An archived row that was shared: a remote device may resume it (the card itself is gone from memory). */
export function isSharedArchivedRow(id: string): boolean {
  const row = getSessionRow(id);
  return !!row && row.archived_at != null && row.remote_visible === 1;
}

/** Take a session out of HISTORY's Archived (it was resumed). */
export function clearSessionArchive(id: string): void {
  stmts.clearSessionArchive.run(id);
}

export function updateSessionArchived(id: string, archived: boolean | number): void {
  stmts.updateSessionArchived.run(archived ? 1 : 0, id);
}

export function updateSessionSummary(id: string, summary: string | null): void {
  stmts.updateSessionSummary.run(summary || null, id);
}

/** Persist the user's progress remark. Empty string clears it (stored NULL). */
export function updateSessionRemark(id: string, remark: string | null): void {
  stmts.updateSessionRemark.run(remark || null, id);
}

export function updateSessionTitle(id: string, title: string): void {
  stmts.updateSessionTitle.run(title || '', id);
}

// ---- Notes ----

export function getNotes(sessionId: string): DbNoteRow[] {
  return stmts.getNotesBySession.all(sessionId) as DbNoteRow[];
}

export function addNote(sessionId: string, text: string): DbNoteRow {
  const now = Date.now();
  const info = stmts.insertNote.run(sessionId, text, now, now);
  return { id: Number(info.lastInsertRowid), session_id: sessionId, text, created_at: now, updated_at: now };
}

/** Update a note's text, bumping `updated_at`. Returns null if the id is unknown. */
export function updateNote(id: number, text: string): DbNoteRow | null {
  const now = Date.now();
  const info = stmts.updateNoteText.run(text, now, id);
  if (info.changes === 0) return null;
  return (stmts.getNoteById.get(id) as DbNoteRow | undefined) ?? null;
}

export function deleteNote(id: number): void {
  stmts.deleteNote.run(id);
}

/** The session a note belongs to, or null for an unknown id. */
export function getNoteSessionId(id: number): string | null {
  const row = stmts.getNoteById.get(id) as DbNoteRow | undefined;
  return row?.session_id ?? null;
}

// ---- Note media (metadata only — bytes live on disk, see noteMedia.ts) ----

export interface DbNoteMediaRow {
  id: string;
  session_id: string;
  name: string | null;
  mime: string;
  ext: string;
  bytes: number;
  created_at: number;
}

export function addNoteMedia(row: DbNoteMediaRow): DbNoteMediaRow {
  stmts.insertNoteMedia.run(
    row.id, row.session_id, row.name, row.mime, row.ext, row.bytes, row.created_at,
  );
  return row;
}

export function getNoteMedia(id: string): DbNoteMediaRow | null {
  return (stmts.getNoteMediaById.get(id) as DbNoteMediaRow | undefined) ?? null;
}

export function getNoteMediaOlderThan(cutoff: number): DbNoteMediaRow[] {
  return stmts.getNoteMediaOlderThan.all(cutoff) as DbNoteMediaRow[];
}

export function getNoteMediaBySession(sessionId: string): DbNoteMediaRow[] {
  return stmts.getNoteMediaBySession.all(sessionId) as DbNoteMediaRow[];
}

export function deleteNoteMediaRow(id: string): void {
  stmts.deleteNoteMediaById.run(id);
}

// ---- Shared per-session prompt queue -------------------------------------
//
// Stored as opaque JSON: nothing in this file looks inside an item — see the
// `session_queues` table comment for why that is deliberate rather than lazy.

export function getSessionQueue(sessionId: string): SessionQueueRecord | null {
  return decodeQueueRow(stmts.getSessionQueue.get(sessionId) as SessionQueueRow | undefined);
}

/** Every stored queue, for a client's one-shot hydration on connect. */
export function getAllSessionQueues(): SessionQueueRecord[] {
  const rows = stmts.getAllSessionQueues.all() as SessionQueueRow[];
  return rows.map(decodeQueueRow).filter((r): r is SessionQueueRecord => r !== null);
}

/** The queues with an item marked as being sent: at startup, the ones a restart cut off (queueItemSend.ts `sweep`). */
export function getQueuesBeingSent(): SessionQueueRecord[] {
  const rows = stmts.getQueuesBeingSent.all() as SessionQueueRow[];
  return rows.map(decodeQueueRow).filter((r): r is SessionQueueRecord => r !== null);
}

export function upsertSessionQueue(
  sessionId: string,
  items: unknown[],
  automation: unknown | null,
): SessionQueueRecord {
  // The stored version, which a save from a window names as its base (PUT /sessions/:id/queue):
  // never reused, so a stale save can't pass as current.
  const previous = stmts.getSessionQueue.get(sessionId) as SessionQueueRow | undefined;
  const updatedAt = nextQueueVersion(previous?.updated_at, Date.now());
  const encoded = encodeQueue(items, automation);
  stmts.upsertSessionQueue.run({
    session_id: sessionId,
    items: encoded.items,
    automation: encoded.automation,
    updated_at: updatedAt,
  });
  return { sessionId, items, automation: automation ?? null, updatedAt };
}

export function deleteSessionQueue(sessionId: string): void {
  stmts.deleteSessionQueue.run(sessionId);
}

/** Save a queue that takes the place of those stored under `from`, and drop them, in one step: see `replaces` in
 *  apiRouter.ts. */
export const replaceSessionQueue: (
  sessionId: string, from: readonly string[], items: unknown[], automation: unknown | null,
) => SessionQueueRecord = db.transaction((sessionId: string, from: readonly string[], items: unknown[], automation: unknown | null) => {
  for (const id of from) if (id !== sessionId) stmts.deleteSessionQueue.run(id);
  return upsertSessionQueue(sessionId, items, automation);
});

/**
 * A session's queue follows it to its new id. One stored there already is joined with it (queueJoin.ts, the rule every
 * window goes by), keeping its own switches, and comes back so the windows can be told: a phone holds the queues of the
 * sessions it can see only. Otherwise the queue moves with its version, so the windows go on saving the list they have
 * (a queued `/clear` changes the id while its item is being sent).
 */
function moveSessionQueue(oldId: string, newId: string): SessionQueueRecord | null {
  const there = getSessionQueue(newId);
  if (!there) {
    stmts.moveSessionQueue.run(newId, oldId);
    return null;
  }
  const moved = getSessionQueue(oldId);
  if (!moved) return there;
  stmts.deleteSessionQueue.run(oldId);
  return upsertSessionQueue(newId, joinQueues(there.items, moved.items), there.automation ?? moved.automation);
}

/** True when any note's text still embeds this media id. */
export function isNoteMediaReferenced(id: string): boolean {
  const row = stmts.countNotesReferencing.get(id) as { n: number } | undefined;
  return (row?.n ?? 0) > 0;
}

// ---- Search ----

export function searchSessions(params: SessionSearchParams = {}): SessionSearchResponse {
  const { query, project, status, dateFrom, dateTo, archived, sortBy = 'started_at', sortDir = 'desc', page = 1, pageSize = 50 } = params;
  const conditions: string[] = [];
  const sqlParams: unknown[] = [];

  if (project) { conditions.push('project_path = ?'); sqlParams.push(project); }
  if (status) { conditions.push('status = ?'); sqlParams.push(status); }
  if (dateFrom) { conditions.push('started_at >= ?'); sqlParams.push(dateFrom); }
  if (dateTo) { conditions.push('started_at <= ?'); sqlParams.push(dateTo); }
  // "Archived" is a deliberate archive (`archived_at`), not the `archived` flag every kill sets: a killed
  // session is an ended one and lists with the rest (Dec 17 2026).
  if (archived === true || archived === 'true' || archived === 1) {
    conditions.push('archived_at IS NOT NULL');
  } else if (archived !== 'all') {
    conditions.push('archived_at IS NULL');
  }

  // Text search in prompts
  if (query) {
    conditions.push(`id IN (SELECT DISTINCT session_id FROM prompts WHERE text LIKE ?)`);
    sqlParams.push(`%${query}%`);
  }

  // The column name is interpolated into ORDER BY, so it must come from this
  // whitelist. total_prompts / total_tool_calls back the HISTORY tab's "Prompts"
  // and "Tools" sorts, which silently fell back to started_at before Oct 2026.
  const allowedSort = ['started_at', 'last_activity_at', 'project_name', 'status', 'total_prompts', 'total_tool_calls'];
  // Interpolate OUR literal, never the request value — safe even if the
  // comparison is ever loosened (a prefix match would otherwise pass
  // `total_prompts, (SELECT …)` straight into the SQL).
  const col = allowedSort.find((c) => c === sortBy) ?? 'started_at';
  const dir = sortDir === 'asc' ? 'ASC' : 'DESC';

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countSql = `SELECT COUNT(*) as cnt FROM sessions ${where}`;
  // `id` breaks ties (many sessions share a prompt/tool count), so LIMIT/OFFSET
  // pages are a total order and never repeat or skip a row.
  const dataSql = `SELECT * FROM sessions ${where} ORDER BY ${col} ${dir}, id ${dir} LIMIT ? OFFSET ?`;

  const offset = ((page || 1) - 1) * (pageSize || 50);
  const total = (db.prepare(countSql).get(...sqlParams) as { cnt: number }).cnt;
  const sessions = db.prepare(dataSql).all(...sqlParams, pageSize || 50, offset) as DbSessionRow[];

  return { sessions, total, page: page || 1, pageSize: pageSize || 50 };
}

export function fullTextSearch(params: { query?: string; type?: string; page?: number; pageSize?: number } = {}): FullTextSearchResponse {
  const { query, type = 'all', page = 1, pageSize = 50 } = params;
  if (!query) return { results: [], total: 0, page, pageSize };
  const pattern = `%${query}%`;
  const offset = (page - 1) * pageSize;
  const results: FullTextSearchResult[] = [];

  if (type === 'all' || type === 'prompts') {
    const rows = stmts.searchPrompts.all(pattern, pageSize, offset) as Array<DbPromptRow & { project_name: string }>;
    for (const r of rows) {
      results.push({ session_id: r.session_id, project_name: r.project_name, type: 'prompt', text: r.text, timestamp: r.timestamp });
    }
  }

  if (type === 'all' || type === 'responses') {
    const rows = stmts.searchResponses.all(pattern, pageSize, offset) as Array<DbResponseRow & { project_name: string }>;
    for (const r of rows) {
      results.push({ session_id: r.session_id, project_name: r.project_name, type: 'response', text: r.text_excerpt, timestamp: r.timestamp });
    }
  }

  results.sort((a, b) => b.timestamp - a.timestamp);

  let total = 0;
  if (type === 'all' || type === 'prompts') total += (stmts.countSearchPrompts.get(pattern) as { cnt: number }).cnt;
  if (type === 'all' || type === 'responses') total += (stmts.countSearchResponses.get(pattern) as { cnt: number }).cnt;

  return { results: results.slice(0, pageSize), total, page, pageSize };
}

// ---- Prompt trace (global record of every prompt sent) ----

/**
 * Harness/agent-injected turns. They arrive through the same `UserPromptSubmit`
 * hook as real prompts (`<task-notification>`, `<observed_from_primary_session>`,
 * `<system-reminder>`, `<agent-message …>`, `<<autonomous-loop-dynamic>>`), and
 * every known form opens with `<` — so one generic predicate covers today's
 * tags and whatever the harness adds next, instead of a list that silently
 * rots. `ltrim` because a leading newline is common.
 */
/**
 * SQLite's bare `ltrim(X)`/`trim(X)` strip SPACES ONLY — a leading newline is
 * left in place, which silently classified `"\n  <observed_from_primary_session>"`
 * as something the user typed. Every trim below passes this charset explicitly.
 */
const WS_CHARS = `' ' || char(9) || char(10) || char(13)`;
const LTRIMMED_TEXT = `ltrim(p.text, ${WS_CHARS})`;

const AGENT_PROMPT_SQL = `${LTRIMMED_TEXT} LIKE '<%'`;
/** Slash commands, plus Codex's `$SkillName` form (see `entryPrefix`). */
const COMMAND_PROMPT_SQL = `(${LTRIMMED_TEXT} LIKE '/%' OR ${LTRIMMED_TEXT} LIKE '$%')`;
/** A blank row is not a prompt; only the unfiltered `all` facet shows them. */
const NON_BLANK_SQL = `trim(coalesce(p.text, ''), ${WS_CHARS}) <> ''`;

/**
 * Escape LIKE wildcards in user input. Without this, searching for `50%` or
 * `foo_bar` silently matches far more than the user asked for.
 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function kindCondition(kind: PromptKind): string | null {
  switch (kind) {
    case 'agent': return AGENT_PROMPT_SQL;
    case 'cmd': return `NOT (${AGENT_PROMPT_SQL}) AND ${COMMAND_PROMPT_SQL} AND ${NON_BLANK_SQL}`;
    case 'all': return null;
    case 'mine':
    default: return `NOT (${AGENT_PROMPT_SQL}) AND ${NON_BLANK_SQL}`;
  }
}

/**
 * Paginated search over every prompt ever recorded, joined to its session.
 *
 * LEFT JOIN, deliberately. better-sqlite3 turns `PRAGMA foreign_keys` ON by
 * default, so today `prompts.session_id` always resolves and an inner join
 * would behave identically — but this is the one view whose job is to never
 * lose a prompt, and an inner join makes "the session row went missing" mean
 * "the prompt never existed". (The older `fullTextSearch` joins inner and would
 * drop them.) Callers must therefore treat the session columns as nullable.
 */
export function searchPrompts(params: PromptSearchParams = {}): PromptSearchResponse {
  const {
    query, project, session, kind = 'mine', dateFrom, dateTo,
    sortDir = 'desc', page = 1, pageSize = 50,
  } = params;

  const conditions: string[] = [];
  const sqlParams: unknown[] = [];

  const kindSql = kindCondition(kind);
  if (kindSql) conditions.push(`(${kindSql})`);

  if (query) {
    conditions.push(`p.text LIKE ? ESCAPE '\\'`);
    sqlParams.push(`%${escapeLike(query)}%`);
  }
  if (project) { conditions.push('s.project_path = ?'); sqlParams.push(project); }
  if (session) { conditions.push('p.session_id = ?'); sqlParams.push(session); }
  if (dateFrom) { conditions.push('p.timestamp >= ?'); sqlParams.push(dateFrom); }
  if (dateTo) { conditions.push('p.timestamp <= ?'); sqlParams.push(dateTo); }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const from = 'FROM prompts p LEFT JOIN sessions s ON p.session_id = s.id';
  const dir = sortDir === 'asc' ? 'ASC' : 'DESC';
  const offset = (page - 1) * pageSize;

  try {
    const total = (db.prepare(`SELECT COUNT(*) AS cnt ${from} ${where}`).get(...sqlParams) as { cnt: number }).cnt;
    const prompts = db.prepare(`
      SELECT p.id, p.session_id, p.text, p.timestamp,
             s.project_name, s.project_path, s.title AS session_title
      ${from} ${where}
      ORDER BY p.timestamp ${dir}, p.id ${dir}
      LIMIT ? OFFSET ?
    `).all(...sqlParams, pageSize, offset) as PromptTraceRow[];
    return { prompts, total, page, pageSize };
  } catch (err: unknown) {
    log.warn('db', `searchPrompts failed: ${(err as Error).message}`);
    return { prompts: [], total: 0, page, pageSize };
  }
}

// ---- Daily review (PROMPTS → Days) ----

/**
 * The prompts typed with `fromMs <= timestamp < toMs`, oldest first, with their session's project and
 * title: the `mine` facet's rule (no harness tags, no blank rows), served by `idx_prompts_timestamp`.
 * LEFT JOIN like `searchPrompts`, so the session columns are nullable. Empty on error.
 */
export function getTypedPromptsInRange(fromMs: number, toMs: number): DailyPromptRow[] {
  try {
    return db.prepare(`
      SELECT p.id, p.session_id, p.text, p.timestamp,
             s.project_name, s.project_path, s.title AS session_title
      FROM prompts p LEFT JOIN sessions s ON p.session_id = s.id
      WHERE p.timestamp >= ? AND p.timestamp < ? AND (${kindCondition('mine')})
      ORDER BY p.timestamp ASC, p.id ASC
    `).all(fromMs, toMs) as DailyPromptRow[];
  } catch (err: unknown) {
    log.warn('db', `getTypedPromptsInRange failed: ${(err as Error).message}`);
    return [];
  }
}

interface DailyReviewDbRow {
  day: string;
  summary: string;
  model: string;
  prompt_count: number;
  session_count: number;
  fingerprint: string;
  generated_at: number;
}

/** The kept summary of a day, or null. */
export function getDailySummary(day: string): StoredDailySummary | null {
  const row = db.prepare('SELECT * FROM daily_reviews WHERE day = ?').get(day) as DailyReviewDbRow | undefined;
  if (!row) return null;
  return {
    day: row.day,
    summary: row.summary,
    model: row.model,
    promptCount: row.prompt_count,
    sessionCount: row.session_count,
    fingerprint: row.fingerprint,
    generatedAt: row.generated_at,
  };
}

/** Keep a day's summary, replacing the one before. */
export function saveDailySummary(s: StoredDailySummary): void {
  db.prepare(`
    INSERT INTO daily_reviews (day, summary, model, prompt_count, session_count, fingerprint, generated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET summary = excluded.summary, model = excluded.model,
      prompt_count = excluded.prompt_count, session_count = excluded.session_count,
      fingerprint = excluded.fingerprint, generated_at = excluded.generated_at
  `).run(s.day, s.summary, s.model, s.promptCount, s.sessionCount, s.fingerprint, s.generatedAt);
}

// ---- Analytics ----

export function getDistinctProjects(): DistinctProject[] {
  return stmts.distinctProjects.all() as DistinctProject[];
}

/** Each folder's sessions started since `sinceMs` and its newest activity (New session's ranking). Empty on error. */
export function getProjectActivity(sinceMs: number): ProjectActivity[] {
  try {
    return stmts.projectActivity.all(sinceMs) as ProjectActivity[];
  } catch (err: unknown) {
    log.warn('db', `getProjectActivity failed: ${(err as Error).message}`);
    return [];
  }
}

// ---- Agenda Tasks ----

interface AgendaTaskRow {
  id: string;
  title: string;
  description: string | null;
  priority: string;
  tags: string;
  due_date: string | null;
  completed: number;
  completed_at: string | null;
  focused_at: string | null;
  /** Dec 15 2026: absent on a row read before the migration ran. */
  superfocused_at?: string | null;
  sessions: string | null;
  /** Dec 18 2026: absent on a row read before the migration ran. */
  room?: string | null;
  /** Dec 19 2026: absent on a row read before the migration ran. */
  parent_id?: string | null;
  /** Dec 8 2026: absent on a row read before the migration ran. */
  started_at?: string | null;
  /** Dec 29 2026: absent on a row read before the migration ran. */
  review_at?: string | null;
  status_note?: string | null;
  note_by?: string | null;
  sort_order?: number | null;
  created_at: string;
  updated_at: string;
}

function rowToAgendaTask(row: AgendaTaskRow): AgendaTask {
  const sessions = parseAgendaSessions(row.sessions);
  const room = parseAgendaRoom(row.room);
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? undefined,
    priority: row.priority as AgendaTask['priority'],
    tags: JSON.parse(row.tags) as string[],
    dueDate: row.due_date ?? undefined,
    completed: row.completed === 1,
    completedAt: row.completed_at ?? undefined,
    focusedAt: row.focused_at ?? undefined,
    ...(row.superfocused_at && row.focused_at && row.completed !== 1 ? { superfocusedAt: row.superfocused_at } : {}),
    ...(sessions ? { sessions } : {}),
    ...(room ? { room } : {}),
    ...(row.parent_id && row.parent_id !== row.id ? { parentId: row.parent_id } : {}),
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.review_at && row.started_at && row.completed !== 1 ? { reviewAt: row.review_at } : {}),
    ...(row.status_note && row.started_at && row.completed !== 1 ? { statusNote: row.status_note, ...(row.note_by ? { noteBy: row.note_by } : {}) } : {}),
    ...(typeof row.sort_order === 'number' && Number.isFinite(row.sort_order) ? { order: row.sort_order } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getAllAgendaTasks(completed?: boolean): AgendaTask[] {
  const rows = completed === undefined
    ? stmts.getAllAgendaTasks.all() as AgendaTaskRow[]
    : stmts.getAgendaTasksByCompleted.all(completed ? 1 : 0) as AgendaTaskRow[];
  return rows.map(rowToAgendaTask);
}

export function getAgendaTaskById(id: string): AgendaTask | null {
  const row = stmts.getAgendaTaskById.get(id) as AgendaTaskRow | undefined;
  return row ? rowToAgendaTask(row) : null;
}

export function upsertAgendaTask(task: AgendaTask): void {
  stmts.upsertAgendaTask.run({
    id: task.id,
    title: task.title,
    description: task.description ?? null,
    priority: task.priority,
    tags: JSON.stringify(task.tags),
    due_date: task.dueDate ?? null,
    completed: task.completed ? 1 : 0,
    completed_at: task.completedAt ?? null,
    focused_at: task.focusedAt ?? null,
    superfocused_at: task.superfocusedAt ?? null,
    sessions: task.sessions && task.sessions.length > 0 ? JSON.stringify(task.sessions) : null,
    room: task.room ? JSON.stringify(task.room) : null,
    parent_id: task.parentId ?? null,
    started_at: task.startedAt ?? null,
    review_at: task.reviewAt ?? null,
    status_note: task.statusNote ?? null,
    note_by: task.noteBy ?? null,
    sort_order: task.order ?? null,
    created_at: task.createdAt,
    updated_at: task.updatedAt,
  });
}

export function deleteAgendaTask(id: string): void {
  stmts.deleteAgendaTask.run(id);
}

// ---- Session ID migration ----

/** Everything kept under a session's old id goes to its new one. Returns the queue the new id already had, with the old
 *  one's prompts joined in (`moveSessionQueue`); null when it had none. */
export const migrateSessionId: (oldId: string, newId: string) => SessionQueueRecord | null = db.transaction((oldId: string, newId: string) => {
  if (oldId === newId) return null;
  db.prepare('UPDATE prompts SET session_id = ? WHERE session_id = ?').run(newId, oldId);
  db.prepare('UPDATE responses SET session_id = ? WHERE session_id = ?').run(newId, oldId);
  db.prepare('UPDATE tool_calls SET session_id = ? WHERE session_id = ?').run(newId, oldId);
  db.prepare('UPDATE events SET session_id = ? WHERE session_id = ?').run(newId, oldId);
  db.prepare('UPDATE notes SET session_id = ? WHERE session_id = ?').run(newId, oldId);
  moveSessionLaunch(oldId, newId);
  moveFamily(oldId, newId);
  const queue = moveSessionQueue(oldId, newId);
  stmts.moveSentMessages.run(newId, oldId);
  moveCallRecords(db as unknown as SqlDatabase, oldId, newId);

  // Resolve the parent `sessions` row too — without this the old row is
  // orphaned in history (stale status, ever-growing duration, 0 prompts/tools
  // because the child records above just moved to newId). If the new row
  // already exists (the upsert-then-migrate path), drop the old one; otherwise
  // rename the old row in place so no session row is ever lost.
  const newExists = db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(newId);
  if (newExists) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(oldId);
  } else {
    db.prepare('UPDATE sessions SET id = ? WHERE id = ?').run(newId, oldId);
  }
  return queue;
});

/**
 * Heal stale "live" session rows left over from a previous run. Any row that is
 * not already ended is from a process that has since died — without this its
 * History status stays frozen (idle/working/…) and its computed duration grows
 * forever (now − started_at). Marks them ended and stamps ended_at from the best
 * available timestamp. Returns the number of rows healed. Idempotent.
 */
export function markStaleSessionsEnded(): number {
  const info = db.prepare(`
    UPDATE sessions
    SET status = 'ended',
        ended_at = COALESCE(ended_at, last_activity_at, started_at)
    WHERE status != 'ended'
  `).run();
  return info.changes;
}

// ---- Shutdown ----

export function closeDb(): void {
  try {
    db.close();
    log.info('db', 'SQLite database closed');
  } catch (err: unknown) {
    log.warn('db', `Failed to close database: ${(err as Error).message}`);
  }
}

// SSH Resource Transfers were retired for the cloud (AASC-51): resource_transfer_state
// is neither created nor dropped here; its rows stay as recovery data, and Project
// Sync imports its saved servers once. Project Sync's own
// tables (project_sync_*) are created by server/projectSync/store.ts.

/** The open handle, for feature stores that keep their own tables (queueSent.ts, promptSnippets.ts). */
export function dbHandle(): Database.Database {
  return db;
}

// Paired phones (AASC-15). Only the SHA-256 of each device token is stored; the
// token itself is shown to the phone once. Rows are kept after revocation (status
// 'revoked') so the desktop can tell a revoked phone from an unknown one.
db.exec(MOBILE_DEVICES_DDL);
try {
  migrateMobileDeviceCodeRefs(db, (message) => log.warn('db', message));
} catch (err: unknown) {
  log.warn('db', `Mobile device codeRef migration skipped: ${err instanceof Error ? err.message : String(err)}`);
}
// Paired computers (Oct 28 2026): the platform CHECK gains 'desktop' (a rebuild, once).
try {
  if (migrateMobileDevicePlatforms(db)) log.info('db', 'mobile_devices now accepts paired computers');
} catch (err: unknown) {
  log.warn('db', `Mobile device platform migration skipped: ${err instanceof Error ? err.message : String(err)}`);
}
// Phones enrolled through the AASC Cloud account (plan 17): origin + account_email, added once.
try {
  if (migrateMobileDeviceOrigin(db)) log.info('db', 'mobile_devices now records how each device was paired');
} catch (err: unknown) {
  log.warn('db', `Mobile device origin migration skipped: ${err instanceof Error ? err.message : String(err)}`);
}
// Account phones the owner removed on purpose (review H1): an explicit Revoke or Unpair of an account row lists
// the phone's backend device id here, and account enroll refuses it (PHONE_REVOKED) even if the backend revoke
// didn't reach the cloud. A phone that signs in with Google again is a new backend device, so it isn't listed.
db.exec(`CREATE TABLE IF NOT EXISTS mobile_account_denied (
  phone_device_id TEXT PRIMARY KEY,
  denied_at INTEGER NOT NULL
)`);
export function denyAccountPhone(phoneDeviceId: string, at: number): void {
  db.prepare('INSERT OR IGNORE INTO mobile_account_denied (phone_device_id, denied_at) VALUES (?, ?)').run(phoneDeviceId, at);
}
export function isAccountPhoneDenied(phoneDeviceId: string): boolean {
  return db.prepare('SELECT 1 FROM mobile_account_denied WHERE phone_device_id = ?').get(phoneDeviceId) !== undefined;
}

// Identity is persisted with the device key so an admin can never reconnect as the owner.
if (!(db.prepare('PRAGMA table_info(mobile_devices)').all() as {name:string}[]).some(c=>c.name==='hosted_identity'))
  db.exec('ALTER TABLE mobile_devices ADD COLUMN hosted_identity TEXT');

export interface MobileDeviceRow {
  hosted_identity?: string | null;
  id: string;
  label: string;
  platform: 'ios' | 'android' | 'desktop';
  token_hash: string;
  status: 'pending' | 'active' | 'revoked';
  confirm_code: string;
  be_code_ref: string | null;
  /** 1 when the Mac bound be_code_ref (AASC-51); 0 for every row from before. */
  be_code_ref_mac_bound: 0 | 1;
  credential_epoch: string | null;
  /** 'code' (QR / typed code, then Allow) or 'account' (enrolled through the AASC Cloud account, plan 17). */
  origin: 'code' | 'account';
  account_email: string | null;
  /** The phone's backend device id an account row enrolled as (review H1); null for code rows. */
  account_phone_id: string | null;
  created_at: number;
  approved_at: number | null;
  last_seen_at: number | null;
  revoked_at: number | null;
}

export function insertMobileDevice(row: MobileDeviceRow): void {
  db.prepare(`INSERT INTO mobile_devices (id, label, platform, token_hash, status, confirm_code, be_code_ref,
    be_code_ref_mac_bound, credential_epoch, origin, account_email, account_phone_id, created_at, approved_at,
    last_seen_at, revoked_at, hosted_identity) VALUES (@id, @label, @platform, @token_hash, @status, @confirm_code, @be_code_ref,
    @be_code_ref_mac_bound, @credential_epoch, @origin, @account_email, @account_phone_id, @created_at, @approved_at,
    @last_seen_at, @revoked_at, @hosted_identity)`).run({ ...row, hosted_identity: row.hosted_identity ?? null });
}
export function getMobileDevice(id: string): MobileDeviceRow | null {
  return (db.prepare('SELECT * FROM mobile_devices WHERE id = ?').get(id) as MobileDeviceRow | undefined) ?? null;
}
export function updateMobileDevice(id: string, patch: Partial<Pick<MobileDeviceRow,
  'label' | 'status' | 'approved_at' | 'last_seen_at' | 'revoked_at' | 'be_code_ref' | 'be_code_ref_mac_bound'>>): void {
  const allowed = new Set(['label', 'status', 'approved_at', 'last_seen_at', 'revoked_at', 'be_code_ref', 'be_code_ref_mac_bound']);
  const keys = (Object.keys(patch) as Array<keyof typeof patch>).filter((k) => allowed.has(k));
  if (keys.length === 0) return;
  const sets = keys.map((k) => `${k} = @${k}`).join(', ');
  db.prepare(`UPDATE mobile_devices SET ${sets} WHERE id = @id`).run({ ...patch, id });
}
export function listMobileDevices(): MobileDeviceRow[] {
  return db.prepare("SELECT * FROM mobile_devices WHERE status != 'revoked' ORDER BY created_at").all() as MobileDeviceRow[];
}
export function deleteMobileDevice(id: string): void {
  db.prepare('DELETE FROM mobile_devices WHERE id = ?').run(id);
}

// Every backend phone code this Mac minted (AASC-52): which phone it went to,
// when, and when it stops being redeemable (expires_at, before the margin the
// reader adds). Never the code itself, only its non-secret ref. Seeded at every
// start from the refs phones already hold (revoked rows too), so a backend device
// made from an earlier code still counts as this Mac's. The seed is idempotent:
// it only adds refs it lacks and fills an expiry still unset.
/** An AASC-51 QR backend code lived 600 s; the QR was made before the phone paired (created_at). */
const LEGACY_QR_CODE_LIFE_MS = 600_000;
/** A code minted over a phone's session before the ledger kept expiries lived 60 s. */
const SESSION_CODE_LIFE_MS = 60_000;
db.exec(`CREATE TABLE IF NOT EXISTS mobile_backend_codes (
  code_ref TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  minted_at INTEGER NOT NULL,
  expires_at INTEGER
)`);
try {
  const columns = new Set(
    (db.prepare('PRAGMA table_info(mobile_backend_codes)').all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!columns.has('expires_at')) db.exec('ALTER TABLE mobile_backend_codes ADD COLUMN expires_at INTEGER');
  db.prepare(`INSERT INTO mobile_backend_codes (code_ref, device_id, minted_at, expires_at)
    SELECT be_code_ref, id, COALESCE(approved_at, created_at), created_at + @life FROM mobile_devices
    WHERE be_code_ref IS NOT NULL AND be_code_ref_mac_bound = 1
    ON CONFLICT(code_ref) DO UPDATE SET expires_at = MAX(excluded.expires_at, mobile_backend_codes.minted_at + @session)
      WHERE mobile_backend_codes.expires_at IS NULL`)
    .run({ life: LEGACY_QR_CODE_LIFE_MS, session: SESSION_CODE_LIFE_MS });
  db.prepare('UPDATE mobile_backend_codes SET expires_at = minted_at + @life WHERE expires_at IS NULL')
    .run({ life: SESSION_CODE_LIFE_MS });
} catch (err: unknown) {
  log.warn('db', `Backend code ledger not seeded: ${err instanceof Error ? err.message : String(err)}`);
}

export interface MobileBackendCodeRow {
  code_ref: string;
  device_id: string;
  minted_at: number;
  expires_at: number | null;
}

export function insertMobileBackendCode(row: MobileBackendCodeRow): void {
  db.prepare(`INSERT OR IGNORE INTO mobile_backend_codes (code_ref, device_id, minted_at, expires_at)
    VALUES (@code_ref, @device_id, @minted_at, @expires_at)`).run(row);
}
export function getMobileBackendCode(codeRef: string): MobileBackendCodeRow | null {
  return (db.prepare('SELECT * FROM mobile_backend_codes WHERE code_ref = ?').get(codeRef) as MobileBackendCodeRow | undefined) ?? null;
}
