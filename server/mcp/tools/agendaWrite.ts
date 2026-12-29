// tools/agendaWrite.ts — the agenda toolset's P3 writes: `agenda_add`, `agenda_update`, `agenda_toggle` and (Dec 20
// 2026) `agenda_set_status`, which sets open / in progress / done outright where agenda_toggle flips. Filed under
// `agenda` by agenda.ts's export line.
//
// The agenda is the person's own task list (`/api/agenda`). A title and tags a central writes are read back by other
// centrals through agenda_list, which fences them as untrusted; the answers here carry ids, priorities, dates and the
// done flag only, never the text. The limits are the routes' schemas (apiRouter.ts `agendaCreateSchema` and
// `agendaUpdateSchema`). Every rule a central must obey is in the description (Ruling 65), and what it acts on is in
// `data` (Ruling 66).

import { z } from 'zod';
import type { ToolDef } from '../registry.js';
import { ToolError } from '../types.js';
import { defineTool, isRecord, nonEmptyString, plain, seg, unwrap } from './define.js';
import { isoOrNull, records, str } from './shape.js';
import { assertTaskInReach, ownSessionId, roomIdFor, tasksInReach } from './agendaReach.js';
import { childrenIndex, descendantIds } from '../../../src/lib/agendaTree.js';

const TITLE_MAX = 500;
const DESCRIPTION_MAX = 5_000;
const TAGS_MAX = 20;
const TAG_MAX = 100;
const ID_MAX = 100;
const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;

const RULES = 'The person reads the agenda: add or change only what they asked for. What you write is later read by other sessions as untrusted data.';

/** A real calendar day, `YYYY-MM-DD`: `2026-02-30` is not one. */
function isCalendarDay(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
}

const DUE_DATE = z.string().refine(isCalendarDay, { message: 'a date as YYYY-MM-DD' });
const TITLE = z.string().trim().min(1).max(TITLE_MAX);
const DESCRIPTION = z.string().max(DESCRIPTION_MAX);
export const AGENDA_STATUSES = ['open', 'in_progress', 'reviewing', 'done'] as const;
export type AgendaStatus = (typeof AGENDA_STATUSES)[number];

/** A task's status, as the Agenda board's columns: done (Shipped), reviewing, in_progress (Working), else open (Pending). */
export function statusOfTask(task: Record<string, unknown>): AgendaStatus {
  if (task.completed === true) return 'done';
  if (nonEmptyString(task.startedAt) === null) return 'open';
  return nonEmptyString(task.reviewAt) !== null ? 'reviewing' : 'in_progress';
}
const PRIORITY = z.enum(PRIORITIES);
const TAGS = z.array(z.string().trim().min(1).max(TAG_MAX)).max(TAGS_MAX);
const TASK_ID = z.string().min(1).max(ID_MAX).describe('The task’s id, as agenda_list shows it.');

const noSuchTask = (): ToolError => new ToolError('NOT_FOUND', 'There is no agenda task with that id.', 'agenda_list shows the tasks and their ids.');
const ROOM_ID = z.string().trim().min(1).max(200);

/** The parent must be a task this central may read too (Dec 19 2026): a room session nests only within its reach. */
async function assertParentInReach(ctx: Parameters<typeof assertTaskInReach>[0], parentId: string): Promise<void> {
  try {
    await assertTaskInReach(ctx, parentId);
  } catch (err) {
    if (err instanceof ToolError) throw new ToolError(err.code, 'There is no agenda task with that parentId in your reach.', 'agenda_list shows the tasks and their ids.');
    throw err;
  }
}

/** What a task answer holds that is safe to give back plain: ids, priority, date, flags. */
function taskFacts(body: unknown, fallbackId: string): { id: string; priority: string; dueDate: string | null; completed: boolean; status: AgendaStatus } {
  const task = isRecord(body) ? body : {};
  return {
    id: nonEmptyString(task.id) ?? fallbackId,
    priority: str(task.priority) ?? 'medium',
    dueDate: isoOrNull(task.dueDate),
    completed: task.completed === true,
    status: statusOfTask(task),
  };
}

const agendaAdd = defineTool({
  name: 'agenda_add',
  toolset: 'agenda',
  title: 'Add an agenda task',
  description:
    `Adds a task to the person’s agenda: title (up to ${TITLE_MAX} characters), and optionally description (up to ` +
    `${DESCRIPTION_MAX} characters, the task’s notes), priority (low, medium ` +
    `which is the default, high or urgent), tags (up to ${TAGS_MAX}, each up to ${TAG_MAX} characters) and dueDate as ` +
    `YYYY-MM-DD, and roomId (a room or sub-room from room_list; a room session files it under its own room by default, ` +
    `a plain session under the room its own card is in), and parentId (a task from agenda_list to add it under, as a ` +
    `subtask; tasks nest to any depth). Answers the new task’s id. ${RULES}`,
  risk: 'write',
  phase: 3,
  input: {
    title: TITLE.describe(`The task, up to ${TITLE_MAX} characters.`),
    description: DESCRIPTION.optional().describe(`Notes on the task, up to ${DESCRIPTION_MAX} characters.`),
    priority: PRIORITY.optional().describe('low, medium (the default), high or urgent.'),
    tags: TAGS.optional().describe(`Up to ${TAGS_MAX} tags.`),
    dueDate: DUE_DATE.optional().describe('The day it is due, as YYYY-MM-DD.'),
    roomId: ROOM_ID.optional().describe('The room or sub-room to file it under.'),
    parentId: TASK_ID.optional().describe('The task to add it under, as a subtask.'),
  },
  async run(args, ctx) {
    const roomId = roomIdFor(ctx, args.roomId, true);
    if (args.parentId !== undefined) await assertParentInReach(ctx, args.parentId);
    const body = {
      title: args.title.trim(),
      ...(args.description === undefined || args.description.trim() === '' ? {} : { description: args.description }),
      ...(roomId ? { roomId } : {}),
      ...(args.parentId === undefined ? {} : { parentId: args.parentId }),
      ...(args.priority === undefined ? {} : { priority: args.priority }),
      ...(args.tags === undefined ? {} : { tags: args.tags }),
      ...(args.dueDate === undefined ? {} : { dueDate: args.dueDate }),
    };
    const facts = taskFacts(unwrap<unknown>(await ctx.client.post('/agenda', body)), '');
    if (facts.id === '') throw new ToolError('UPSTREAM', 'AASC added the task but did not say which.', 'agenda_list shows the tasks.');
    return {
      data: facts,
      summary: `Agenda task ${plain(facts.id, 80)} added (${facts.priority}${facts.dueDate === null ? '' : `, due ${facts.dueDate}`}).`,
      activity: [{ summary: `added agenda task ${plain(facts.id, 80)}`, detail: { taskId: facts.id } }],
    };
  },
});

const agendaUpdate = defineTool({
  name: 'agenda_update',
  toolset: 'agenda',
  title: 'Change an agenda task',
  description:
    'Changes a task of the person’s agenda: id as agenda_list shows it, and at least one of title, description (an ' +
    'empty one clears it), priority, tags, ' +
    'dueDate (null clears the date), focused (puts an open task in Focus, or takes it out) or superfocused (makes it the ' +
    'one task being worked on now, in Focus; the one that had it stays in Focus; false: back to Focus) or roomId (file it under a room or sub-room; null: Ungrouped) or parentId (move it under another task, any depth, ' +
    'never under itself or one of its own subtasks; null: back to the top level). tags replaces the whole list (an empty list clears it); anything left out stays as ' +
    `it is. Use agenda_set_status to move a task between open, in progress, reviewing and done. ${RULES}`,
  risk: 'write',
  phase: 3,
  input: {
    id: TASK_ID,
    title: TITLE.optional().describe(`The new title, up to ${TITLE_MAX} characters.`),
    description: DESCRIPTION.optional().describe(`The new notes, up to ${DESCRIPTION_MAX} characters; empty clears them.`),
    priority: PRIORITY.optional().describe('low, medium, high or urgent.'),
    tags: TAGS.optional().describe(`The tags the task should have, replacing its current ones (up to ${TAGS_MAX}).`),
    dueDate: DUE_DATE.nullable().optional().describe('The new due day as YYYY-MM-DD, or null to clear it.'),
    focused: z.boolean().optional().describe('Put the task in Focus (true) or take it out (false).'),
    superfocused: z.boolean().optional().describe('Make it the one Superfocus task (true), or back to Focus (false).'),
    roomId: ROOM_ID.nullable().optional().describe('The room or sub-room to file it under, or null for Ungrouped.'),
    parentId: TASK_ID.nullable().optional().describe('The task to move it under, or null for the top level.'),
  },
  async run(args, ctx) {
    const roomId = roomIdFor(ctx, args.roomId, false);
    const body = {
      ...(args.title === undefined ? {} : { title: args.title.trim() }),
      ...(args.description === undefined ? {} : { description: args.description }),
      ...(args.priority === undefined ? {} : { priority: args.priority }),
      ...(args.tags === undefined ? {} : { tags: args.tags }),
      ...(args.dueDate === undefined ? {} : { dueDate: args.dueDate }),
      ...(args.focused === undefined ? {} : { focused: args.focused }),
      ...(args.superfocused === undefined ? {} : { superfocused: args.superfocused }),
      ...(roomId === undefined ? {} : { roomId }),
      ...(args.parentId === undefined ? {} : { parentId: args.parentId }),
    };
    if (Object.keys(body).length === 0) {
      throw new ToolError('INVALID', 'Give at least one of title, description, priority, tags, dueDate, focused, superfocused, roomId or parentId to change.', 'agenda_set_status moves a task between open, in progress, reviewing and done.');
    }
    await assertTaskInReach(ctx, args.id);
    if (typeof args.parentId === 'string') await assertParentInReach(ctx, args.parentId);
    const answer = await ctx.client.put(`/agenda/${seg(args.id)}`, body);
    if (answer.status === 404) throw noSuchTask();
    const facts = taskFacts(unwrap<unknown>(answer), args.id);
    return {
      data: facts,
      summary: `Agenda task ${plain(facts.id, 80)} changed (${Object.keys(body).join(', ')}).`,
      activity: [{ summary: `changed agenda task ${plain(facts.id, 80)}`, detail: { taskId: facts.id } }],
    };
  },
});

const agendaToggle = defineTool({
  name: 'agenda_toggle',
  toolset: 'agenda',
  title: 'Mark an agenda task done or open',
  description:
    'Flips a task of the person’s agenda between open and done: a done task becomes open, an open one done. id as ' +
    'agenda_list shows it. The answer says which it is now and when it was completed, so call it again only to ' +
    `flip it back. agenda_set_status sets the state outright, which is safer when you only know what it should be. ${RULES}`,
  risk: 'write',
  phase: 3,
  input: { id: TASK_ID },
  async run(args, ctx) {
    await assertTaskInReach(ctx, args.id);
    const answer = await ctx.client.patch(`/agenda/${seg(args.id)}/toggle`);
    if (answer.status === 404) throw noSuchTask();
    const body = unwrap<unknown>(answer);
    const facts = taskFacts(body, args.id);
    const completedAt = isRecord(body) ? nonEmptyString(body.completedAt) : null;
    return {
      data: { id: facts.id, completed: facts.completed, completedAt },
      summary: `Agenda task ${plain(facts.id, 80)} is ${facts.completed ? 'done' : 'open again'} now.`,
      activity: [{ summary: `marked agenda task ${plain(facts.id, 80)} ${facts.completed ? 'done' : 'open'}`, detail: { taskId: facts.id } }],
    };
  },
});

/** The route body that puts a task in a status: done completes it; the others reopen it. */
const STATUS_BODY: Record<AgendaStatus, Record<string, boolean>> = {
  open: { completed: false, started: false },
  in_progress: { completed: false, started: true },
  reviewing: { completed: false, started: true, reviewing: true },
  done: { completed: true },
};
const STATUS_WORDS: Record<AgendaStatus, string> = { open: 'open', in_progress: 'in progress', reviewing: 'in review', done: 'done' };
const NOTE_MAX = 200;

const agendaSetStatus = defineTool({
  name: 'agenda_set_status',
  toolset: 'agenda',
  title: 'Set an agenda task’s status',
  description:
    'Moves a task of the person’s agenda between its board’s columns: open (Pending), in_progress (Working), reviewing ' +
    '(Reviewing: its work is finished and the person should check it) or done (Shipped), whatever it was; id as ' +
    `agenda_list shows it. note (up to ${NOTE_MAX} characters) is one line shown on the card: with reviewing, what to check; ` +
    'with in_progress, what you need from the person (the card then says “Needs you”); leave it out when nothing is ' +
    'needed, which clears an earlier one. done stamps when it was completed and takes it out of ' +
    'Focus; the others reopen a done task. The answer counts the subtasks under it, any depth, that are ' +
    'still open, so you can say so or close them too (each one is its own call). Set your own linked task in_progress ' +
    'whenever you take up its work, reviewing when you finish, and done only when the work is live (merged and ' +
    `released, published, sent) or the person accepted it. ${RULES}`,
  risk: 'write',
  phase: 3,
  input: {
    id: TASK_ID,
    status: z.enum(AGENDA_STATUSES).describe('open, in_progress, reviewing or done.'),
    note: z.string().trim().max(NOTE_MAX).optional().describe('With reviewing: what to check. With in_progress: what you need from the person.'),
  },
  async run(args, ctx) {
    const all = await tasksInReach(ctx);
    const before = all.find((t) => str(t.id) === args.id);
    if (before === undefined) throw noSuchTask();
    // A central's own card is the one on its terminal. Unknown: the note stays on this computer (agendaForClient).
    const writer = ownSessionId(ctx) ?? ctx.sessions().find((s) => s.terminalId === ctx.central.terminalId)?.sessionId;
    const answer = await ctx.client.put(`/agenda/${seg(args.id)}`, {
      ...STATUS_BODY[args.status],
      // Said outright, so taking the work up again clears “Needs you”.
      ...(args.status === 'in_progress' || args.status === 'reviewing' ? { statusNote: args.note || null, ...(args.note && writer ? { noteBy: writer } : {}) } : {}),
    });
    if (answer.status === 404) throw noSuchTask();
    const facts = taskFacts(unwrap<unknown>(answer), args.id);
    const noted = (args.status === 'in_progress' || args.status === 'reviewing') && !!args.note;
    const tree = records(all).flatMap((t) => {
      const id = str(t.id);
      if (id === null || id === '') return [];
      const parentId = nonEmptyString(t.parentId);
      return [{ id, completed: t.completed === true, ...(parentId === null ? {} : { parentId }) }];
    });
    const byId = new Map(tree.map((t) => [t.id, t]));
    const openSubtasks = [...descendantIds(childrenIndex(tree), args.id)].filter((id) => byId.get(id)?.completed === false).length;
    const was = statusOfTask(before);
    const moved = was !== facts.status;
    const words = STATUS_WORDS[facts.status];
    const noteChanged = (args.status === 'in_progress' || args.status === 'reviewing') && (str(before.statusNote) ?? '') !== (args.note ?? '');
    const tail = args.status === 'done' && openSubtasks > 0 ? ` ${openSubtasks} subtask${openSubtasks === 1 ? ' is' : 's are'} still open under it.` : '';
    return {
      data: { ...facts, previous: was, openSubtasks },
      summary: `Agenda task ${plain(facts.id, 80)} is ${words}${moved ? '' : ' (it already was)'}${noted ? ', with your note' : ''}.${tail}`,
      // A changed note may be another session's: the log says which task, never the words.
      ...(moved || noteChanged ? {
        activity: [{
          summary: moved ? `set agenda task ${plain(facts.id, 80)} ${words}` : `changed the note on agenda task ${plain(facts.id, 80)}`,
          detail: { taskId: facts.id },
        }],
      } : {}),
    };
  },
});

export const agendaWriteTools: readonly ToolDef[] = [agendaAdd, agendaUpdate, agendaToggle, agendaSetStatus];
