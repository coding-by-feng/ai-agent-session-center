// tools/agendaReach.ts — which agenda tasks a central may read or change, and which room a task it adds is filed
// under (Dec 18 2026, src/lib/agendaRooms.ts).
//
//   room     the tasks filed under its room or one of its sub-rooms; a task it adds goes in its room unless it names
//            one of its sub-rooms
//   self     every task (a plain session's agenda_list was never scoped); a task it adds goes in its own session's room
//   other    every task, filed where it says (or Ungrouped)
//
// A task out of reach answers NOT_FOUND, as an unknown id does: a room central can't learn other rooms' task ids.

import type { ToolContext } from '../registry.js';
import { selfCardOf } from '../selfReach.js';
import type { InternalQuery } from '../client.js';
import { ToolError } from '../types.js';
import { isRecord, unwrap, visibleRooms } from './define.js';
import { records, str } from './shape.js';
import { resolveAgendaRoom } from '../../../src/lib/agendaRooms.js';
import { roomPathOf, subtreeRoomIds } from '../../../src/lib/roomTree.js';
import type { AgendaTaskRoom } from '../../../src/types/agenda.js';
import type { Room } from '../../../src/types/room.js';

export const noSuchTask = (): ToolError =>
  new ToolError('NOT_FOUND', 'There is no agenda task with that id.', 'agenda_list shows the tasks and their ids.');

/** A task's stored room, or undefined (none or malformed). */
export function roomOfTask(raw: Record<string, unknown>): AgendaTaskRoom | undefined {
  const r = raw.room;
  if (!isRecord(r) || typeof r.id !== 'string' || r.id === '' || typeof r.name !== 'string') return undefined;
  const ups = Array.isArray(r.ancestors)
    ? r.ancestors.flatMap((a) => (isRecord(a) && typeof a.id === 'string' && typeof a.name === 'string' ? [{ id: a.id, name: a.name }] : []))
    : [];
  return ups.length > 0 ? { id: r.id, name: r.name, ancestors: ups } : { id: r.id, name: r.name };
}

/**
 * The rooms whose names this caller may read (review, Dec 18 2026): a global or agenda central every room, any other
 * what `visibleRooms` gives it (a room central its tree, a plain session its own card's room). A room outside this is
 * "another room" in answers and unknown as an argument, never a name or a yes/no about its id.
 */
export function roomsSeenBy(ctx: ToolContext): Room[] {
  return ctx.central.kind === 'global' || ctx.central.kind === 'agenda' ? ctx.rooms() : visibleRooms(ctx);
}

const noSuchRoom = (): ToolError =>
  new ToolError('INVALID', 'There is no room with that id.', 'agenda_list or session_get shows the rooms you can file under.');

/** A room id argument: one this caller may see, else the same INVALID a made-up id gets. */
export function assertRoomSeen(ctx: ToolContext, roomId: string): void {
  if (!roomsSeenBy(ctx).some((r) => r.id === roomId)) throw noSuchRoom();
}

/** May this central see and change this task? */
export function taskInReach(ctx: ToolContext, raw: Record<string, unknown>): boolean {
  if (ctx.central.kind !== 'room') return true;
  const home = ctx.central.scopeRef;
  if (!home) return false;
  const rooms = ctx.rooms();
  const at = resolveAgendaRoom(rooms, roomOfTask(raw));
  return at !== null && subtreeRoomIds(rooms, home).includes(at.id);
}

/** Every task the route returns, then only those in reach. */
export async function tasksInReach(ctx: ToolContext, query?: InternalQuery): Promise<Record<string, unknown>[]> {
  return records(unwrap<unknown>(await ctx.client.get('/agenda', query))).filter((t) => taskInReach(ctx, t));
}

/** The task with this id, if it is in reach; NOT_FOUND otherwise. */
export async function taskInReachOrThrow(ctx: ToolContext, id: string): Promise<Record<string, unknown>> {
  const task = (await tasksInReach(ctx)).find((t) => str(t.id) === id);
  if (task === undefined) throw noSuchTask();
  return task;
}

/** Before a write: a room session may change only its room's tasks (others reach all, and the route answers 404). */
export async function assertTaskInReach(ctx: ToolContext, id: string): Promise<void> {
  if (ctx.central.kind === 'room') await taskInReachOrThrow(ctx, id);
}

/** The calling plain session's own card, if AASC holds it. */
export function ownSessionId(ctx: ToolContext): string | null {
  // By its terminal, not "the one session in scope": under "Allow without asking" every session is.
  return selfCardOf(ctx.central, ctx.sessions())?.sessionId ?? null;
}

/**
 * The room id to send for an add or a change: the one asked for (checked: it exists, and a room central may file
 * only under its own room tree), null to clear, or the caller's default for an add (`forAdd`).
 */
export function roomIdFor(ctx: ToolContext, asked: string | null | undefined, forAdd: boolean): string | null | undefined {
  const rooms = ctx.rooms();
  const home = ctx.central.kind === 'room' ? ctx.central.scopeRef : null;
  if (asked === undefined) {
    if (!forAdd) return undefined;
    if (ctx.central.kind === 'room') {
      // Its room is gone: a task filed nowhere would be out of its own reach the moment it was added.
      if (!home || !rooms.some((r) => r.id === home)) {
        throw new ToolError('NOT_IN_SCOPE', 'This session’s room no longer exists.', 'Ask the person which room the task belongs in.');
      }
      return home;
    }
    const own = ownSessionId(ctx);
    return own ? roomPathOf(rooms, own)?.room.id : undefined;
  }
  if (asked === null) {
    if (ctx.central.kind === 'room') {
      throw new ToolError('NOT_IN_SCOPE', 'A room session files tasks under its own room.', 'Pass its room id or one of its sub-rooms’ ids.');
    }
    return null;
  }
  assertRoomSeen(ctx, asked);
  if (ctx.central.kind === 'room' && !(home && subtreeRoomIds(rooms, home).includes(asked))) {
    throw new ToolError('NOT_IN_SCOPE', 'That room is outside this session’s room.', 'File it under this room or one of its sub-rooms.');
  }
  return asked;
}
