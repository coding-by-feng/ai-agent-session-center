// agendaTaskChanges.ts — what a write to one agenda task changes (PUT /agenda/:id and the toggle), and the
// `focused_at`, `superfocused_at`, `sessions`, `started_at` and `sort_order` columns' migrations. Completing a task always releases Focus
// and ends In progress, whoever completed it. Entering or leaving Focus drops the dragged place (`order`).
//
// Session links (Dec 2 2026) are written one at a time (`linkSession` / `unlinkSession`), never as a whole list, so two
// windows linking at once both keep theirs, and a remote device, which reads only the links it may see
// (`agendaForClient`), could never wipe the others.
import type { Database } from 'better-sqlite3';
import type { AgendaSessionLink, AgendaTask, AgendaTaskRoom } from '../src/types/agenda.js';
import { wouldCycle } from '../src/lib/agendaTree.js';

/** The most links one task keeps: the oldest goes first. */
export const MAX_AGENDA_SESSION_LINKS = 20;

export interface AgendaChanges extends Partial<Pick<AgendaTask, 'title' | 'description' | 'priority' | 'tags' | 'completed'>> {
  /** null clears the date. */
  dueDate?: string | null;
  focused?: boolean;
  /** Superfocus (Dec 15 2026): true makes it the one task (and puts it in Focus); false lets it go, back to Focus. */
  superfocused?: boolean;
  /** In progress (Dec 8 2026): true starts it (keeping an earlier start), false ends it. */
  started?: boolean;
  /** Reviewing (Dec 29 2026): true hands a started task over to be checked (starting it if needed), false takes it back. */
  reviewing?: boolean;
  /** The line about its step (AgendaTask.statusNote); null or blank clears it. Left out, it goes when the column changes. */
  statusNote?: string | null;
  /** The session that wrote `statusNote`. The route takes it from this computer only. */
  noteBy?: string;
  /** The dragged place (Dec 8 2026); null forgets it. */
  order?: number | null;
  /**
   * Link this session, or rename its link when it is linked already. `computerId` / `computer` (Dec 8 2026): a
   * session on another paired AASC computer, and that computer's name.
   */
  linkSession?: { sessionId: string; title: string; computerId?: string; computer?: string };
  /** A session id on this computer, or `{ sessionId, computerId }` for another computer's. */
  unlinkSession?: string | { sessionId: string; computerId?: string };
  /** The room it is filed under (Dec 18 2026), as a snapshot (src/lib/agendaRooms.ts); null: Ungrouped. */
  room?: AgendaTaskRoom | null;
  /** The task it sits under (Dec 19 2026); null: top level. The route checks it exists and makes no loop. */
  parentId?: string | null;
}

/** Which session a link names: the same id on two computers is two sessions. */
export function agendaLinkKey(link: { sessionId: string; computerId?: string }): string {
  return `${link.computerId ?? ''}\u0000${link.sessionId}`;
}

function nextSessions(existing: AgendaSessionLink[] | undefined, changes: AgendaChanges, now: string): AgendaSessionLink[] | undefined {
  let list = existing ?? [];
  const drop = changes.unlinkSession;
  if (drop !== undefined) {
    const key = agendaLinkKey(typeof drop === 'string' ? { sessionId: drop } : drop);
    list = list.filter((l) => agendaLinkKey(l) !== key);
  }
  const add = changes.linkSession;
  if (add) {
    const key = agendaLinkKey(add);
    const where = add.computerId ? { computerId: add.computerId, ...(add.computer ? { computer: add.computer } : {}) } : {};
    list = list.some((l) => agendaLinkKey(l) === key)
      ? list.map((l) => (agendaLinkKey(l) === key ? { ...l, title: add.title, ...where } : l))
      : [...list, { sessionId: add.sessionId, title: add.title, ...where, linkedAt: now }].slice(-MAX_AGENDA_SESSION_LINKS);
  }
  return list.length > 0 ? list : undefined;
}

/** How many shipped tasks' notes are held for an Undo. */
const MAX_HELD_NOTES = 50;

type HeldNote = Pick<AgendaTask, 'statusNote' | 'noteBy'>;

/**
 * The notes that completing a task cleared (Dec 29 2026), held in memory for its Undo (`keepNote`). The device that
 * undoes it may never have been shown the note, so it cannot send it back itself.
 */
export function createHeldNotes(): { remember: (before: AgendaTask, after: AgendaTask) => void; of: (id: string) => HeldNote } {
  const held = new Map<string, HeldNote>();
  return {
    remember(before, after) {
      if (before.completed || !after.completed) return;
      held.delete(after.id);
      if (!before.statusNote) return;
      held.set(after.id, { statusNote: before.statusNote, ...(before.noteBy ? { noteBy: before.noteBy } : {}) });
      const oldest = held.keys().next().value;
      if (held.size > MAX_HELD_NOTES && oldest !== undefined) held.delete(oldest);
    },
    of: (id) => held.get(id) ?? {},
  };
}

export function applyAgendaUpdate(existing: AgendaTask, changes: AgendaChanges, now: string): AgendaTask {
  const { focused, superfocused, started, reviewing, statusNote, noteBy, order, dueDate, linkSession, unlinkSession, room, parentId, ...fields } = changes;
  const completed = fields.completed ?? existing.completed;
  // Superfocus is a kind of Focus: setting it focuses the task, leaving Focus lets it go.
  const wantsFocus = superfocused === true ? true : focused;
  const focusedAt = wantsFocus === undefined ? existing.focusedAt : wantsFocus ? existing.focusedAt ?? now : undefined;
  const superfocusedAt = focusedAt === undefined ? undefined
    : superfocused === undefined ? existing.superfocusedAt : superfocused ? existing.superfocusedAt ?? now : undefined;
  // Reviewing is a started task handed over; starting it again (▶, or a session taking it back up) returns it to Working.
  const wantsStart = reviewing === true ? true : started;
  const startedAt = wantsStart === undefined ? existing.startedAt : wantsStart ? existing.startedAt ?? now : undefined;
  const wantsReview = reviewing ?? (started === undefined ? undefined : false);
  const reviewAt = completed || !startedAt ? undefined
    : wantsReview === undefined ? existing.reviewAt : wantsReview ? existing.reviewAt ?? now : undefined;
  const sameStep = !!startedAt === !!existing.startedAt && !!reviewAt === !!existing.reviewAt;
  const note = completed || !startedAt ? undefined
    : statusNote === undefined ? (sameStep ? existing.statusNote : undefined) : statusNote?.trim() || undefined;
  const writer = !note ? undefined : statusNote === undefined ? existing.noteBy : noteBy;
  const sectionChanged = !completed && !!focusedAt !== !!existing.focusedAt;
  const place = order === null ? undefined : order ?? (sectionChanged ? undefined : existing.order);
  const linksChanged = linkSession !== undefined || unlinkSession !== undefined;
  // Focusing, starting, moving or linking a session is not a change to the task: a stale task stays stale, and an open editor does not
  // read it as "changed elsewhere".
  const edited = Object.keys(fields).length > 0 || dueDate !== undefined;
  const { sessions: _old, startedAt: _started, reviewAt: _review, statusNote: _note, noteBy: _by, order: _order, superfocusedAt: _super, room: _room, parentId: _parent, ...rest } = existing;
  // Filing it under a room, like linking, is not an edit of the task.
  const filed = room === undefined ? existing.room : room ?? undefined;
  // Moving it under another task, like filing, is not an edit of the task (Dec 19 2026).
  const under = parentId === undefined ? existing.parentId : parentId ?? undefined;
  const sessions = linksChanged ? nextSessions(existing.sessions, changes, now) : existing.sessions;
  return {
    ...rest,
    ...fields,
    ...(sessions ? { sessions } : {}),
    ...(filed ? { room: filed } : {}),
    ...(under ? { parentId: under } : {}),
    dueDate: dueDate === null ? undefined : dueDate ?? existing.dueDate,
    completedAt: !completed ? undefined : existing.completed ? existing.completedAt : now,
    focusedAt: completed ? undefined : focusedAt,
    ...(!completed && superfocusedAt ? { superfocusedAt } : {}),
    ...(!completed && startedAt ? { startedAt } : {}),
    ...(reviewAt ? { reviewAt } : {}),
    ...(note ? { statusNote: note } : {}),
    ...(writer ? { noteBy: writer } : {}),
    ...(place !== undefined ? { order: place } : {}),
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
  if (!ok) return undefined;
  return (parsed as Array<AgendaSessionLink & Record<string, unknown>>).map(({ sessionId, title, linkedAt, computerId, computer }) => ({
    sessionId,
    title,
    ...(typeof computerId === 'string' && computerId ? { computerId } : {}),
    ...(typeof computerId === 'string' && computerId && typeof computer === 'string' && computer ? { computer } : {}),
    linkedAt,
  }));
}

/**
 * The tasks as this client may read them: this computer gets every link; a remote device only the links to sessions
 * it may see (`canSee`, session-visibility.md), so a link never names a session that is not shared with it. A link to
 * another computer's session (`computerId`) is this computer's own note: never sent to a remote device.
 * `statusNote` (Dec 29 2026) is a session's line about its own work: sent only when `canSeeNoteOf` its writer (`noteBy`), so
 * never when the writer is unknown. `canSeeRoom`: the rooms that device may see (omitted: none).
 */
export function agendaForClient(
  tasks: AgendaTask[],
  isLocal: boolean,
  canSee: (sessionId: string) => boolean,
  canSeeRoom: (roomId: string) => boolean = () => false,
  canSeeNoteOf: (sessionId: string) => boolean = canSee,
): AgendaTask[] {
  if (isLocal) return tasks;
  return tasks.map((t) => {
    const { sessions, room, statusNote, noteBy, ...rest } = t;
    const visible = (sessions ?? []).filter((l) => !l.computerId && canSee(l.sessionId));
    const noteShown = !!statusNote && !!noteBy && canSeeNoteOf(noteBy);
    // Dec 18 2026: a room's name reaches a remote device only when GET /rooms would show it that room (roomsViewFor).
    const ups = room?.ancestors?.filter((a) => canSeeRoom(a.id)) ?? [];
    const shownRoom = room && canSeeRoom(room.id) ? { id: room.id, name: room.name, ...(ups.length > 0 ? { ancestors: ups } : {}) } : undefined;
    return { ...rest, ...(noteShown ? { statusNote } : {}), ...(visible.length > 0 ? { sessions: visible } : {}), ...(shownRoom ? { room: shownRoom } : {}) };
  });
}

/**
 * Why a remote device may not make this link change, or null when it may (Dec 19 2026; it was a 403 for every remote
 * device, which broke the phone's Link, ✕ and "Queue in a session…"). It may link or unlink only a session of this
 * computer that it may see (`canSee`); another computer's session is this computer's own note. Anything else is a 404,
 * like every hidden session (session-visibility.md). This computer itself never asks.
 */
export function remoteLinkProblem(
  changes: Pick<AgendaChanges, 'linkSession' | 'unlinkSession'> & Record<string, unknown>,
  canSee: (sessionId: string) => boolean,
  existing: readonly AgendaSessionLink[] = [],
): { status: 404 | 409; error: string } | null {
  const named = [changes.linkSession, changes.unlinkSession]
    .filter((c) => c !== undefined)
    .map((c) => (typeof c === 'string' ? { sessionId: c } : c!));
  const refused = named.some((c) => ('computerId' in c && c.computerId) || !canSee(c.sessionId));
  if (refused) return { status: 404, error: 'There is no session with that id' };
  // A new link on a full task would drop the oldest one, which this device may not see (security review, Dec 19 2026).
  const add = changes.linkSession;
  if (add && existing.length >= MAX_AGENDA_SESSION_LINKS && !existing.some((l) => agendaLinkKey(l) === agendaLinkKey(add))) {
    return { status: 409, error: `This task already has ${MAX_AGENDA_SESSION_LINKS} linked sessions` };
  }
  return null;
}

/**
 * The other tasks that lose Superfocus when `id` takes it (at most one task has it): each stays in Focus. Call after
 * a write that superfocused `id`.
 */
export function supersededSuperfocus(tasks: readonly AgendaTask[], id: string): AgendaTask[] {
  return tasks.filter((t) => t.id !== id && t.superfocusedAt !== undefined).map(({ superfocusedAt: _gone, ...rest }) => rest);
}

/** Safe on every boot (Dec 15 2026): Superfocus. */
export function addAgendaSuperfocusColumn(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'superfocused_at')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN superfocused_at TEXT');
}

export function applyAgendaToggle(existing: AgendaTask, now: string): AgendaTask {
  return applyAgendaUpdate(existing, { completed: !existing.completed, focused: false }, now);
}

/** Safe on every boot: an older database gains the column, a newer one is left alone. */
export function addAgendaFocusColumn(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'focused_at')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN focused_at TEXT');
}

/** Safe on every boot (Dec 8 2026): In progress and the dragged place. */
export function addAgendaProgressColumns(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'started_at')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN started_at TEXT');
  if (!columns.some((c) => c.name === 'sort_order')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN sort_order REAL');
}

/** Safe on every boot (Dec 29 2026): Reviewing and the line about a task's step. */
export function addAgendaReviewColumns(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'review_at')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN review_at TEXT');
  if (!columns.some((c) => c.name === 'status_note')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN status_note TEXT');
  if (!columns.some((c) => c.name === 'note_by')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN note_by TEXT');
}

/** Safe on every boot, like the Focus column: the links as JSON, NULL for none. */
export function addAgendaSessionsColumn(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'sessions')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN sessions TEXT');
}

/** The `room` column as stored (JSON), or undefined for none and for anything malformed. */
export function parseAgendaRoom(raw: string | null | undefined): AgendaTaskRoom | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const named = (v: unknown): v is { id: string; name: string } => {
    const r = v as Record<string, unknown> | null;
    return !!r && typeof r === 'object' && !Array.isArray(r) && typeof r.id === 'string' && r.id !== '' && typeof r.name === 'string';
  };
  if (!named(parsed)) return undefined;
  const ups = (parsed as { ancestors?: unknown }).ancestors;
  if (ups !== undefined && (!Array.isArray(ups) || !ups.every(named))) return undefined;
  const ancestors = Array.isArray(ups) ? ups.map((a: { id: string; name: string }) => ({ id: a.id, name: a.name })) : [];
  return ancestors.length > 0 ? { id: parsed.id, name: parsed.name, ancestors } : { id: parsed.id, name: parsed.name };
}

/** Safe on every boot (Dec 18 2026): the room a task is filed under, as JSON; NULL = Ungrouped. */
export function addAgendaRoomColumn(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'room')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN room TEXT');
}

/** Safe on every boot (Dec 19 2026): the task a task sits under; NULL = top level. */
export function addAgendaParentColumn(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'parent_id')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN parent_id TEXT');
}

/** A deleted task's children, moved up to its own parent (Dec 19 2026): nothing under it is lost. */
export function reparentedChildren(tasks: readonly AgendaTask[], deleted: AgendaTask): AgendaTask[] {
  return tasks.filter((t) => t.parentId === deleted.id).map((t) => {
    const { parentId: _gone, ...rest } = t;
    return deleted.parentId && deleted.parentId !== t.id ? { ...rest, parentId: deleted.parentId } : rest;
  });
}

/**
 * Why `parentId` can't hold task `id` (undefined for a new task), among `all` tasks: no such task, the task itself, or
 * one of its own descendants (a loop). null: fine (and for no parent).
 */
export function agendaParentProblem(all: readonly AgendaTask[], id: string | undefined, parentId: string | null | undefined): string | null {
  if (parentId === undefined || parentId === null) return null;
  if (!all.some((t) => t.id === parentId)) return 'There is no task with that parentId';
  if (id !== undefined && wouldCycle(all, id, parentId)) return 'A task can not sit under itself or under one of its own subtasks';
  return null;
}
