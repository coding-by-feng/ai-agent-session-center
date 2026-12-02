// agendaTaskChanges.ts — what a write to one agenda task changes (PUT /agenda/:id and the toggle), and the
// `focused_at` and `sessions` columns' migrations. Completing a task always releases Focus, whoever completed it.
//
// Session links (Dec 2 2026) are written one at a time (`linkSession` / `unlinkSession`), never as a whole list, so two
// windows linking at once both keep theirs, and a remote device, which reads only the links it may see
// (`agendaForClient`), could never wipe the others.
import type { Database } from 'better-sqlite3';
import type { AgendaSessionLink, AgendaTask } from '../src/types/agenda.js';

/** The most links one task keeps: the oldest goes first. */
export const MAX_AGENDA_SESSION_LINKS = 20;

export interface AgendaChanges extends Partial<Pick<AgendaTask, 'title' | 'description' | 'priority' | 'tags' | 'completed'>> {
  /** null clears the date. */
  dueDate?: string | null;
  focused?: boolean;
  /** Link this session, or rename its link when it is linked already. */
  linkSession?: { sessionId: string; title: string };
  unlinkSession?: string;
}

function nextSessions(existing: AgendaSessionLink[] | undefined, changes: AgendaChanges, now: string): AgendaSessionLink[] | undefined {
  let list = existing ?? [];
  if (changes.unlinkSession !== undefined) list = list.filter((l) => l.sessionId !== changes.unlinkSession);
  const add = changes.linkSession;
  if (add) {
    list = list.some((l) => l.sessionId === add.sessionId)
      ? list.map((l) => (l.sessionId === add.sessionId ? { ...l, title: add.title } : l))
      : [...list, { sessionId: add.sessionId, title: add.title, linkedAt: now }].slice(-MAX_AGENDA_SESSION_LINKS);
  }
  return list.length > 0 ? list : undefined;
}

export function applyAgendaUpdate(existing: AgendaTask, changes: AgendaChanges, now: string): AgendaTask {
  const { focused, dueDate, linkSession, unlinkSession, ...fields } = changes;
  const completed = fields.completed ?? existing.completed;
  const focusedAt = focused === undefined ? existing.focusedAt : focused ? existing.focusedAt ?? now : undefined;
  const linksChanged = linkSession !== undefined || unlinkSession !== undefined;
  // Focusing or linking a session is not a change to the task: a stale task stays stale, and an open editor does not
  // read it as "changed elsewhere".
  const edited = Object.keys(fields).length > 0 || dueDate !== undefined;
  const { sessions: _old, ...rest } = existing;
  const sessions = linksChanged ? nextSessions(existing.sessions, changes, now) : existing.sessions;
  return {
    ...rest,
    ...fields,
    ...(sessions ? { sessions } : {}),
    dueDate: dueDate === null ? undefined : dueDate ?? existing.dueDate,
    completedAt: !completed ? undefined : existing.completed ? existing.completedAt : now,
    focusedAt: completed ? undefined : focusedAt,
    updatedAt: edited ? now : existing.updatedAt,
  };
}

/** The `sessions` column as stored (JSON), or undefined for none and for anything malformed. */
export function parseAgendaSessions(raw: string | null | undefined): AgendaSessionLink[] | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
  const ok = parsed.every((l: unknown) => {
    const r = l as Record<string, unknown> | null;
    return !!r && typeof r === 'object' && typeof r.sessionId === 'string' && typeof r.title === 'string' && typeof r.linkedAt === 'string';
  });
  return ok ? (parsed as AgendaSessionLink[]).map(({ sessionId, title, linkedAt }) => ({ sessionId, title, linkedAt })) : undefined;
}

/**
 * The tasks as this client may read them: this computer gets every link; a remote device only the links to sessions
 * it may see (`canSee`, session-visibility.md), so a link never names a session that is not shared with it.
 */
export function agendaForClient(tasks: AgendaTask[], isLocal: boolean, canSee: (sessionId: string) => boolean): AgendaTask[] {
  if (isLocal) return tasks;
  return tasks.map((t) => {
    if (!t.sessions) return t;
    const { sessions, ...rest } = t;
    const visible = sessions.filter((l) => canSee(l.sessionId));
    return visible.length > 0 ? { ...rest, sessions: visible } : rest;
  });
}

export function applyAgendaToggle(existing: AgendaTask, now: string): AgendaTask {
  return applyAgendaUpdate(existing, { completed: !existing.completed, focused: false }, now);
}

/** Safe on every boot: an older database gains the column, a newer one is left alone. */
export function addAgendaFocusColumn(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'focused_at')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN focused_at TEXT');
}

/** Safe on every boot, like the Focus column: the links as JSON, NULL for none. */
export function addAgendaSessionsColumn(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'sessions')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN sessions TEXT');
}
