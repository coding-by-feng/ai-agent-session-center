// tools/agenda.ts — the agenda toolset, P1: the person's own task list (`GET /api/agenda`). Read only here; adding,
// changing and toggling tasks (P3) are in agendaWrite.ts, and deleting one (P5, `agenda_delete`) is in deletes.ts.
//
// A task's title and description are what the person wrote: fenced as untrusted in `data` (each on its own, from a
// source that names the task), and the rows in the text sit in one block. Ids, priorities, tags, dates and the
// done flag stay plain. The list belongs to the Mac, not to a session: every central that has the toolset may
// read it. The route filters on `completed` only; the rest is filtered here.

import { z } from 'zod';
import { seesAll } from '../freehand.js';
import type { ToolDef } from '../registry.js';
import { defineTool, fence, nonEmptyString, oneLine, plural, unwrap } from './define.js';
import { AGENDA_STATUSES, agendaWriteTools, statusOfTask, type AgendaStatus } from './agendaWrite.js';
import { agendaDeleteTool } from './deletes.js';
import { agendaLinkTools } from './agendaLinks.js';
import { assertRoomSeen, roomOfTask, roomsSeenBy, tasksInReach } from './agendaReach.js';
import { agendaRoomPath, resolveAgendaRoom, taskInRoomTree } from '../../../src/lib/agendaRooms.js';
import type { AgendaTaskRoom } from '../../../src/types/agenda.js';
import { roomPathOf } from '../../../src/lib/roomTree.js';
import { childrenIndex, descendantIds, subtreeProgress } from '../../../src/lib/agendaTree.js';
import type { ToolContext } from '../registry.js';
import { CURSOR_INPUT, fenced, isoOrNull, limitInput, pageOf, pageWords, records, str, strings } from './shape.js';

const PAGE_DEFAULT = 100;
const PAGE_MAX = 500;
const TITLE_MAX = 500;
const DESCRIPTION_MAX = 2_000;
const ROW_TEXT = 120;

const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

interface Task {
  id: string;
  title: string;
  description: string;
  priority: string;
  tags: string[];
  dueDate: string | null;
  completed: boolean;
  completedAt: string | null;
  /** open / in_progress / reviewing / done, the Agenda board's four columns. */
  status: AgendaStatus;
  /** The line on its card: what to check, or what is needed from the person; '' for none. */
  statusNote: string;
  focused: boolean;
  /** Superfocus (Dec 15 2026): the one task being worked on now. */
  superfocused: boolean;
  /** The room it is filed under (Dec 18 2026), as "Room › Sub-room"; null: Ungrouped. */
  room: string | null;
  roomId: string | null;
  roomRef: AgendaTaskRoom | undefined;
  sessions: LinkedSession[];
  /** The task it sits under (Dec 19 2026); null: top level. */
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A linked session as a central sees it: live status and room only for a session in its scope. */
interface LinkedSession {
  sessionId: string;
  title: string;
  computer: string | null;
  /** The paired computer's id for another computer's session (agenda_unlink_session takes its name). */
  computerId: string | null;
  status: string | null;
  room: string | null;
}

function linksOf(raw: Record<string, unknown>, ctx: ToolContext): LinkedSession[] {
  const rooms = roomsSeenBy(ctx);
  const everyRoom = seesAll(ctx) || ctx.central.kind === 'agenda';
  const all = ctx.sessions();
  return records(raw.sessions).flatMap((l) => {
    const sessionId = str(l.sessionId);
    if (sessionId === null || sessionId === '') return [];
    const computer = str(l.computer) ?? (str(l.computerId) === null ? null : 'another computer');
    const live = computer === null ? all.find((x) => x.sessionId === sessionId) : undefined;
    const seen = live !== undefined && ctx.inScope(live);
    return [{
      sessionId,
      title: str(l.title) ?? '',
      computer,
      computerId: str(l.computerId),
      // Out of scope: null whether it runs or not (a global or agenda central, which sees every session, gets 'ended').
      status: seen ? live.status : computer === null && live === undefined && everyRoom ? 'ended' : null,
      room: seen ? roomPathOf(rooms, sessionId)?.full ?? null : null,
    }];
  });
}

function taskOf(raw: Record<string, unknown>, ctx: ToolContext): Task | null {
  const id = str(raw.id);
  if (id === null || id === '') return null;
  return {
    id,
    title: str(raw.title) ?? '',
    description: str(raw.description) ?? '',
    priority: str(raw.priority) ?? 'medium',
    tags: strings(raw.tags),
    // Plain in `data`, so only a date gets through (the type says YYYY-MM-DD); any other text in the field is dropped.
    dueDate: isoOrNull(raw.dueDate),
    completed: raw.completed === true,
    completedAt: nonEmptyString(raw.completedAt),
    status: statusOfTask(raw),
    statusNote: str(raw.statusNote) ?? '',
    focused: nonEmptyString(raw.focusedAt) !== null,
    superfocused: nonEmptyString(raw.superfocusedAt) !== null,
    ...roomFieldsOf(raw, ctx),
    sessions: linksOf(raw, ctx),
    parentId: nonEmptyString(raw.parentId),
    createdAt: str(raw.createdAt) ?? '',
    updatedAt: str(raw.updatedAt) ?? '',
  };
}

function roomFieldsOf(raw: Record<string, unknown>, ctx: ToolContext): Pick<Task, 'room' | 'roomId' | 'roomRef'> {
  const ref = roomOfTask(raw);
  if (!ref) return { room: null, roomId: null, roomRef: undefined };
  const at = resolveAgendaRoom(ctx.rooms(), ref);
  const seen = roomsSeenBy(ctx);
  if (at === null) return { room: null, roomId: null, roomRef: ref }; // every room it was in is gone: Ungrouped
  if (!seen.some((r) => r.id === at.id)) return { room: 'another room', roomId: null, roomRef: ref };
  return { room: agendaRoomPath(seen, { id: at.id, name: at.name }), roomId: at.id, roomRef: ref };
}

function matches(
  t: Task,
  args: { completed?: boolean; priority?: string; tag?: string; query?: string; roomId?: string; parentId?: string; topLevel?: boolean; status?: AgendaStatus },
  ctx: ToolContext,
  under: Set<string> | null,
): boolean {
  if (under !== null && !under.has(t.id)) return false;
  if (args.completed !== undefined && t.completed !== args.completed) return false;
  if (args.status !== undefined && t.status !== args.status) return false;
  if (args.parentId !== undefined && t.parentId !== args.parentId) return false;
  if (args.topLevel === true && t.parentId !== null) return false;
  if (args.roomId !== undefined && !taskUnder(t, args.roomId, ctx)) return false;
  if (args.priority !== undefined && t.priority !== args.priority) return false;
  if (args.tag !== undefined && !t.tags.some((tag) => tag.toLowerCase() === args.tag?.toLowerCase())) return false;
  if (args.query === undefined) return true;
  const needle = args.query.toLowerCase();
  return [t.title, t.description, ...t.tags].some((s) => s.toLowerCase().includes(needle));
}

function taskUnder(t: Task, roomId: string, ctx: ToolContext): boolean {
  return taskInRoomTree(ctx.rooms(), { room: t.roomRef }, roomId);
}

/** Done and total of the tasks under each task, any depth, among the tasks this central can read. */
function subtaskProgressOf(all: readonly Task[]): (id: string) => { done: number; total: number } {
  const tree = all.map((t) => ({ id: t.id, completed: t.completed, ...(t.parentId === null ? {} : { parentId: t.parentId }) }));
  const index = childrenIndex(tree);
  const byId = new Map(tree.map((t) => [t.id, t]));
  const memo = new Map<string, { done: number; total: number }>();
  return (id) => {
    const hit = memo.get(id) ?? subtreeProgress(index, byId, id);
    memo.set(id, hit);
    return hit;
  };
}

const agendaList = defineTool({
  name: 'agenda_list',
  toolset: 'agenda',
  title: 'List agenda tasks',
  description:
    'Lists the person’s agenda tasks: id, title, description (both fenced as untrusted data), priority, tags, due ' +
    'date, status (open, in_progress, reviewing or done), its statusNote (what to check, or what is needed from the person) and when it was done, whether it is in Focus, the room it is filed under, and its linked sessions ' +
    '(each session’s status and room when it is in your scope). Filter by done or not, priority, a tag, a room ' +
    '(roomId, its sub-rooms included), or a text in the title, description or tags. Tasks nest under other tasks to any ' +
    'depth: each has parentId (null at the top level) and subtasks (done and total under it, any depth); parentId lists ' +
    'one task’s direct subtasks, under every task below one at any depth (its subtasks, theirs, and so on), topLevel only ' +
    'the top ones; status filters by open, in_progress, reviewing or done. A room session sees only its room’s tasks. 100 to a page, up to 500; pass nextCursor back as cursor.',
  risk: 'read',
  phase: 1,
  input: {
    completed: z.boolean().optional().describe('Only done tasks (true) or only open ones (false).'),
    priority: z.enum(PRIORITIES).optional().describe('Only tasks of this priority.'),
    tag: z.string().trim().min(1).max(100).optional().describe('Only tasks with this tag (any case).'),
    query: z.string().trim().min(1).max(200).optional().describe('Only tasks with this text in the title, description or tags (any case).'),
    roomId: z.string().trim().min(1).max(200).optional().describe('Only tasks filed under this room or its sub-rooms.'),
    parentId: z.string().trim().min(1).max(200).optional().describe('Only the direct subtasks of this task.'),
    topLevel: z.boolean().optional().describe('Only tasks that sit under no other task.'),
    under: z.string().trim().min(1).max(200).optional().describe('Every task below this one, at any depth.'),
    status: z.enum(AGENDA_STATUSES).optional().describe('Only tasks in this status.'),
    cursor: CURSOR_INPUT,
    limit: limitInput(PAGE_MAX, PAGE_DEFAULT),
  },
  async run(args, ctx) {
    if (args.roomId !== undefined) assertRoomSeen(ctx, args.roomId);
    // `under` walks the whole tree, so it reads every task and filters done/open here (a done task can hold open ones).
    const serverFilter = args.completed !== undefined && args.under === undefined;
    const inReach = await tasksInReach(ctx, serverFilter ? { completed: args.completed } : undefined);
    const all = inReach.flatMap((raw) => {
      const task = taskOf(raw, ctx);
      return task === null ? [] : [task];
    });
    const tree = all.map((t) => ({ id: t.id, completed: t.completed, ...(t.parentId === null ? {} : { parentId: t.parentId }) }));
    const under = args.under === undefined ? null : descendantIds(childrenIndex(tree), args.under);
    const found = all.filter((t) => matches(t, args, ctx, under));
    const progress = subtaskProgressOf(all);
    const page = pageOf(found.length, args.cursor, args.limit ?? PAGE_DEFAULT);
    const shown = found.slice(page.start, page.end);
    const data = {
      count: found.length,
      total: all.length,
      shown: shown.length,
      start: page.start,
      nextCursor: page.next,
      tasks: shown.map((t) => {
        const description = t.description === '' ? null : fenced(`agenda:${t.id}`, 'agenda-description', t.description, DESCRIPTION_MAX);
        return {
          id: t.id,
          title: fenced(`agenda:${t.id}`, 'agenda-title', t.title, TITLE_MAX).value,
          description: description?.value ?? null,
          descriptionTruncated: description?.truncated ?? false,
          priority: t.priority,
          tags: t.tags,
          dueDate: t.dueDate,
          completed: t.completed,
          completedAt: t.completedAt,
          status: t.status,
          statusNote: t.statusNote === '' ? null : fenced(`agenda:${t.id}`, 'agenda-note', t.statusNote, 200).value,
          focused: t.focused,
          superfocused: t.superfocused,
          room: t.room,
          roomId: t.roomId,
          parentId: t.parentId,
          subtasks: progress(t.id),
          sessions: t.sessions.map((l) => ({ ...l, title: fenced(`agenda:${t.id}`, 'session-title', l.title, 120).value })),
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
        };
      }),
    };
    if (all.length === 0) return { data, summary: 'No agenda tasks.' };
    if (shown.length === 0) return { data, summary: found.length === 0 ? 'No agenda task matches.' : 'The cursor is past the end of the list.' };
    const { of, range, more } = pageWords(page, found.length, all.length);
    const rows = shown.map((t) =>
      [
        `${t.completed ? '[x]' : t.status === 'reviewing' ? '[?]' : t.status === 'in_progress' ? '[~]' : '[ ]'} ${t.id}`,
        t.priority,
        t.superfocused ? 'Superfocus' : t.focused ? 'in Focus' : null,
        t.dueDate === null ? null : `due ${t.dueDate}`,
        JSON.stringify(oneLine(t.title, ROW_TEXT)),
        t.statusNote === '' ? null : `${t.status === 'reviewing' ? 'check' : 'needs the person'}: ${JSON.stringify(oneLine(t.statusNote, ROW_TEXT))}`,
        t.tags.length > 0 ? t.tags.map((tag) => `#${oneLine(tag, 100)}`).join(' ') : null,
        t.room === null ? null : `in ${JSON.stringify(oneLine(t.room, 60))}`,
        t.parentId === null ? null : `under ${t.parentId}`,
        progress(t.id).total === 0 ? null : `${progress(t.id).done}/${progress(t.id).total} subtasks done`,
        t.sessions.length > 0 ? `${plural(t.sessions.length, 'session')}: ${t.sessions.map((l) => `${l.sessionId.slice(0, 8)} ${l.status ?? (l.computer ? `on ${oneLine(l.computer, 30)}` : '?')}`).join(', ')}` : null,
      ]
        .filter((p): p is string => p !== null)
        .join(' · '),
    );
    return {
      data,
      summary: `${plural(found.length, 'agenda task')}${of}${range}.${more}\n${fence('aasc', 'agenda', rows.join('\n'))}`,
    };
  },
});

export const agendaTools: readonly ToolDef[] = [agendaList, ...agendaWriteTools, ...agendaLinkTools, agendaDeleteTool];
