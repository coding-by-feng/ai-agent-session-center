// tools/roomWrite.ts — the rooms toolset's writes (P3, Task 12): room_create, room_rename, room_set_color,
// room_set_alert_level (Nov 25 2026), room_delete, room_move_session, room_nest (Dec 14 2026) and room_reorder. Each sends one op of src/types/room.ts `RoomOp` to `POST /rooms/ops`, which
// checks what the caller may see and hands the op to the workspace writer (the Mac's window); the window applies it
// and its next PUT shows the result in the mirror (`ctx.rooms()`).
//
// The rules, in the order each tool asks them:
//   * the rights table of Ruling P3-12, one pure function (`roomRight`): what each kind of central may do at all;
//   * the room must be one the central can see (`visibleRooms`): another is NOT_FOUND, as one that does not exist;
//   * a name is a central's own words, so it is bounded: 1–60 characters after the trim, no control or format
//     character, no `<`, `>` or backtick, and no other room the central can see may have it (any case);
//   * a session goes through `resolveTarget`, then `ctx.mayEdit` (scope; not a central's card, an ops shell, a
//     subagent, a floating popup, an external or SSH card; not hands-off). Nothing is typed, so the 60 s rule is not
//     asked (Ruling P3-7);
//   * a room's alert level reaches every card in it, so it is HANDS_OFF while the room holds a hands-off card
//     (Nov 25 2026), the answer session_set_alert_level gives for that card itself.
// The route answers 202 once the window has the op. A create carries no id: the window assigns it, so room_create
// watches the mirror for a new room of that name, every 250 ms for up to 10 s, and answers `pending` after that.
// No window is NO_WINDOW, a room with sessions the caller cannot see is DENIED (delete), past 20 ops in 10 s BUDGET.
// A refusal never repeats the name or an id the central sent; the activity log holds ids only, never a name.

import { z } from 'zod';
import { ROOM_COLOR_PALETTE } from '../../../src/lib/roomColor.js';
import { ALERT_LEVELS, sessionsReachedByRoomLevel } from '../../../src/lib/attention.js';
import { NEST_PROBLEM_TEXT, nestProblem, subtreeRoomIds } from '../../../src/lib/roomTree.js';
import type { Room, RoomOp } from '../../../src/types/room.js';
import type { InternalResponse } from '../client.js';
import { actsFreely } from '../freehand.js';
import type { ToolContext, ToolDef, ToolResult } from '../registry.js';
import { shortIdOf } from '../scope.js';
import { ToolError, type CentralKind } from '../types.js';
import { defineTool, isRecord, plain, refOf, resolveTarget, SESSION_REF, unwrap, visibleRooms } from './define.js';

/** room_create's wait for the window to report the new room (Ruling P3-12). */
export const ROOM_CREATE_WAIT_MS = 10_000;
export const ROOM_CREATE_POLL_MS = 250;

/**
 * room_delete's waits for a room central: the room list here trails the window's by about half a second, so a move just
 * made may not show yet, and a delete the window kept (`onlyIfEmpty`) shows only as a room still there.
 */
export const ROOM_SETTLE_WAIT_MS = 3_000;

export const ROOM_NAME_MAX = 60;

/** The id of a room as the route takes it (roomsMirror.ts ROOM_LIMITS.id). */
const ROOM_ID = z.string().min(1).max(128).describe('A room’s id, as room_list shows it.');

/** What a central may do to rooms, by kind: anything in its scope, its own room only, or nothing. */
export type RoomRight = 'any' | 'own' | 'denied';

const RIGHTS: Readonly<Record<RoomOp['type'], Readonly<Record<CentralKind, RoomRight>>>> = {
  create: { global: 'any', room: 'denied', project: 'any', agenda: 'denied', self: 'denied' },
  rename: { global: 'any', room: 'own', project: 'denied', agenda: 'denied', self: 'denied' },
  color: { global: 'any', room: 'own', project: 'denied', agenda: 'denied', self: 'denied' },
  purpose: { global: 'any', room: 'own', project: 'denied', agenda: 'denied', self: 'denied' },
  'alert-level': { global: 'any', room: 'own', project: 'denied', agenda: 'denied', self: 'denied' },
  delete: { global: 'any', room: 'own', project: 'denied', agenda: 'denied', self: 'denied' },
  move: { global: 'any', room: 'own', project: 'any', agenda: 'denied', self: 'denied' },
  nest: { global: 'any', room: 'denied', project: 'denied', agenda: 'denied', self: 'denied' },
  reorder: { global: 'any', room: 'own', project: 'denied', agenda: 'denied', self: 'denied' },
};

/**
 * The rights table of Ruling P3-12. `any` is bounded by what the central can see (a project central's rooms are those
 * holding one of its sessions); `own` is the room central's own room and its sub-rooms (for a move: into them, never out
 * to no room; for a delete or a reorder: its sub-rooms only, Dec 15 2026). A delete is also refused for a room a live
 * room central serves (`room_delete`). A room central takes no sub-room out (`nest`): create, then out, would give it
 * the top-level room `create` refuses.
 */
export function roomRight(kind: CentralKind, op: RoomOp['type']): RoomRight {
  return RIGHTS[op][kind];
}

// ---------------------------------------------------------------------------
// The rules every tool shares
// ---------------------------------------------------------------------------

const denied = (what: string): ToolError =>
  new ToolError('DENIED', `A central of your kind does not ${what}.`, 'Ask the person to do it in AASC, or a global central.');

/** Refuses an op the table does not give this central; the right it has otherwise. */
function assertRight(ctx: ToolContext, op: RoomOp['type'], what: string): RoomRight {
  // A plain session under "Allow without asking" (freehand.ts) has a global central's rights.
  const right = actsFreely(ctx) ? 'any' : roomRight(ctx.central.kind, op);
  if (right === 'denied') throw denied(what);
  return right;
}

const roomNotFound = (): ToolError =>
  new ToolError('NOT_FOUND', 'No room you can see has that id.', 'Call room_list for the rooms in your scope.');

/** The room `roomId` names among those the central can see; NOT_FOUND for any other. */
function visibleRoom(ctx: ToolContext, roomId: string): Room {
  const room = visibleRooms(ctx).find((r) => r.id === roomId);
  if (room === undefined) throw roomNotFound();
  return room;
}

/**
 * A room's level reaches every card in it that has none of its own, so a central changes it only while no hands-off
 * card is in the room: it may not change that card's level (session_set_alert_level), through its room neither.
 */
function assertNoHandsOffCard(ctx: ToolContext, roomId: string): void {
  // Its sub-rooms with no level of their own follow it too (Dec 14 2026 review).
  const ids = sessionsReachedByRoomLevel(ctx.rooms(), roomId);
  if (ctx.sessions().some((s) => ids.has(s.sessionId) && s.handsOff === true)) {
    throw new ToolError(
      'HANDS_OFF',
      'That room holds a hands-off session, and the room’s alert level would reach it: only the person sets it.',
      'Ask the person to set the room’s level in AASC, or give other sessions their own level with session_set_alert_level.',
    );
  }
}

/** A room central's own room or a sub-room of it, for an `own` right. */
function assertOwnRoom(ctx: ToolContext, right: RoomRight, roomId: string | null, what: string): void {
  if (right !== 'own') return;
  const own = ctx.central.scopeRef;
  // Its own room, or a room below it at any depth (Dec 14 2026; Dec 17): it may make sub-rooms there, so it files and
  // names in them too.
  const ownSubRoom = roomId !== null && own !== null && subtreeRoomIds(ctx.rooms(), own).includes(roomId);
  if (roomId !== own && !ownSubRoom) throw denied(what);
}

/**
 * What a room central may delete (Dec 15 2026): a sub-room of its room, once no live session is in it. A session left
 * in no room would be out of this central's reach, so it is moved first; an ended or dropped id does not count.
 */
async function assertEmptySubRoom(ctx: ToolContext, roomId: string): Promise<void> {
  if (roomId === ctx.central.scopeRef) throw denied('delete its own room');
  const empty = (): boolean => {
    const ids = new Set(ctx.rooms().find((r) => r.id === roomId)?.sessionIds ?? []);
    return !ctx.sessions().some((s) => ids.has(s.sessionId) && s.status !== 'ended');
  };
  if (!(await settles(ctx, empty))) throw stillHeld();
}

const stillHeld = (): ToolError =>
  new ToolError(
    'DENIED',
    'That sub-room still holds a session, which would leave your scope.',
    'Move its sessions into your room or another of its sub-rooms with room_move_session, then delete it.',
  );

/** Is `test` true now, or within ROOM_SETTLE_WAIT_MS? */
async function settles(ctx: ToolContext, test: () => boolean): Promise<boolean> {
  for (let waited = 0; !test(); waited += ROOM_CREATE_POLL_MS) {
    if (waited >= ROOM_SETTLE_WAIT_MS || ctx.signal.aborted) return false;
    await pause(ROOM_CREATE_POLL_MS, ctx.signal);
  }
  return true;
}

/** Control and format characters (bidi overrides, zero-width spaces), line and paragraph separators, and the three that could start markup or code. */
const BAD_NAME_CHAR = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>`]/u;

/**
 * A room name a central wrote, trimmed; INVALID (never repeating it) when it breaks a rule of Ruling P3-12, or another
 * room the central can see (`exceptRoomId` aside) already has it in any case.
 */
function roomName(ctx: ToolContext, raw: string, exceptRoomId: string | null = null): string {
  const name = raw.trim();
  if (name.length === 0 || name.length > ROOM_NAME_MAX || BAD_NAME_CHAR.test(name)) {
    throw new ToolError(
      'INVALID',
      `A room name is 1 to ${ROOM_NAME_MAX} characters, on one line, without <, > or a backtick.`,
      'Pass a short plain name.',
    );
  }
  const folded = name.toLowerCase();
  if (visibleRooms(ctx).some((r) => r.id !== exceptRoomId && r.name.trim().toLowerCase() === folded)) {
    throw new ToolError('INVALID', 'Another room already has that name.', 'Pick another name; room_list shows the rooms.');
  }
  return name;
}

/** The session a central files, after the card rails (Ruling P3-7). */
function cardOf(ctx: ToolContext, ref: string) {
  const session = resolveTarget(ctx, ref);
  ctx.mayEdit(session);
  return session;
}

/** The route's error word, when it gave one of its own. */
function routeError(r: InternalResponse<unknown>): string | null {
  const said = isRecord(r.data) ? r.data.error : undefined;
  return typeof said === 'string' ? said : null;
}

/** Sends one op; the route's refusals as a central reads them. */
async function sendOp(ctx: ToolContext, op: RoomOp): Promise<void> {
  const r = await ctx.client.post('/rooms/ops', op);
  if (r.ok) return;
  const error = routeError(r);
  if (r.status === 409 && error === 'no-writer') {
    throw new ToolError('NO_WINDOW', 'No AASC window is open on the Mac to apply room changes.', 'Ask the person to open AASC, then try again.');
  }
  if (r.status === 409 && error === 'room-has-hidden-sessions') {
    throw new ToolError('DENIED', 'That room holds sessions shown on this Mac only.', 'Ask the person to delete it in AASC.');
  }
  if (r.status === 429) throw new ToolError('BUDGET', 'Too many room changes in a short time.', 'Wait ten seconds, then try again.');
  if (r.status === 404) throw new ToolError('NOT_FOUND', 'AASC has no such room or session now.', 'Call room_list and session_list for the ids.');
  unwrap(r);
}

/** What a room write answers: its data, a line for the model, and one activity row of ids. */
function written(data: Record<string, unknown>, summary: string, row: string, detail: Record<string, string | number | null>, targetSessionId: string | null = null): ToolResult {
  return { data, summary, activity: [{ summary: row, targetSessionId, detail }] };
}

// ---------------------------------------------------------------------------
// room_create
// ---------------------------------------------------------------------------

/** Waits `ms`, or less when the call is cancelled. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

/** The id of a room that was not there before, with exactly `name`, once the mirror shows one; else null. */
async function awaitNewRoom(ctx: ToolContext, before: ReadonlySet<string>, name: string): Promise<string | null> {
  const polls = Math.floor(ROOM_CREATE_WAIT_MS / ROOM_CREATE_POLL_MS);
  for (let i = 0; i <= polls; i += 1) {
    const found = ctx.rooms().find((r) => !before.has(r.id) && r.name === name);
    if (found !== undefined) return found.id;
    if (i === polls || ctx.signal.aborted) return null;
    await pause(ROOM_CREATE_POLL_MS, ctx.signal);
  }
  return null;
}

const roomCreate = defineTool({
  name: 'room_create',
  toolset: 'rooms',
  title: 'Create a room',
  description:
    'Creates a room, and with firstSession files that session into it. A global or a project central may; a room ' +
    `central may not. The name is 1 to ${ROOM_NAME_MAX} characters after trimming, on one line, without <, > or a ` +
    'backtick, and no room you can see may have it already (any case). parentId makes it a sub-room of that room, at ' +
    'any depth; a room central may make one under its own room or any room below it. A project central sees only rooms that hold ' +
    'one of its sessions, so give it firstSession. A hands-off card, a central’s card, an ops shell, a subagent or ' +
    'an external card is not filed. The Mac’s AASC window makes the room: AASC waits up to 10 s for it and answers ' +
    'its roomId, or pending: true (room_list shows it later). NO_WINDOW when no window is open.',
  risk: 'write',
  phase: 3,
  input: {
    name: z.string().min(1).max(200).describe(`The room’s name (1 to ${ROOM_NAME_MAX} characters after trimming).`),
    firstSession: SESSION_REF.optional().describe('A session to file into the new room: its id or short id.'),
    parentId: ROOM_ID.optional().describe('Makes it a sub-room of this room (any depth).'),
  },
  async run(args, ctx) {
    // Dec 14 2026: a room central may make a sub-room of its own room (or, Dec 17, of any room below it), though it
    // creates no other room.
    const scopeRef = ctx.central.scopeRef;
    const ownSubRoom = ctx.central.kind === 'room' && args.parentId !== undefined && scopeRef !== null
      && subtreeRoomIds(ctx.rooms(), scopeRef).includes(args.parentId);
    if (!ownSubRoom) {
      if (ctx.central.kind === 'room' && args.parentId !== undefined) throw roomNotFound();
      if (ctx.central.kind === 'room') {
        throw new ToolError(
          'DENIED',
          'A room central makes sub-rooms of its own room only, never a top-level room.',
          `Pass parentId: "${plain(ctx.central.scopeRef ?? '', 128)}" (your room) to make it a sub-room; a top-level room needs the person or a global central.`,
        );
      }
      assertRight(ctx, 'create', 'create rooms');
    }
    const parent = args.parentId === undefined ? null : visibleRoom(ctx, args.parentId);
    const name = roomName(ctx, args.name);
    const session = args.firstSession === undefined ? null : cardOf(ctx, args.firstSession);
    const before = new Set(ctx.rooms().map((r) => r.id));
    await sendOp(ctx, {
      type: 'create',
      name,
      ...(session === null ? {} : { sessionId: session.sessionId }),
      ...(parent === null ? {} : { parentId: parent.id }),
    });
    const roomId = await awaitNewRoom(ctx, before, name);
    const filed = session === null ? '' : ` with ${refOf(ctx)(session.sessionId)} in it`;
    const summary =
      roomId === null
        ? `AASC's window has the new room${filed} but has not reported it yet (pending): room_list shows it once it does.`
        : `Created the room ${plain(roomId, 128)}${filed}.`;
    return written(
      { roomId, pending: roomId === null },
      summary,
      roomId === null ? 'Asked for a new room (pending).' : `Created the room ${plain(roomId, 128)}.`,
      { roomId },
      session?.sessionId ?? null,
    );
  },
});

// ---------------------------------------------------------------------------
// room_rename, room_set_color, room_delete
// ---------------------------------------------------------------------------

const roomRename = defineTool({
  name: 'room_rename',
  toolset: 'rooms',
  title: 'Rename a room',
  description:
    'Renames a room. A global central renames any room; a room central its own room or one of its sub-rooms; a project central none. ' +
    `The name is 1 to ${ROOM_NAME_MAX} characters after trimming, on one line, without <, > or a backtick, and no ` +
    'other room you can see may have it (any case). NO_WINDOW when no AASC window is open on the Mac.',
  risk: 'write',
  phase: 3,
  idempotent: true,
  input: {
    roomId: ROOM_ID,
    name: z.string().min(1).max(200).describe(`The new name (1 to ${ROOM_NAME_MAX} characters after trimming).`),
  },
  async run(args, ctx) {
    const right = assertRight(ctx, 'rename', 'rename rooms');
    const room = visibleRoom(ctx, args.roomId);
    assertOwnRoom(ctx, right, room.id, 'rename a room other than its own');
    const name = roomName(ctx, args.name, room.id);
    await sendOp(ctx, { type: 'rename', roomId: room.id, name });
    const id = plain(room.id, 128);
    return written({ roomId: room.id, renamed: true }, `Renamed the room ${id}.`, `Renamed the room ${id}.`, { roomId: room.id });
  },
});

const roomSetColor = defineTool({
  name: 'room_set_color',
  toolset: 'rooms',
  title: 'Set a room’s colour',
  description:
    'Sets a room’s colour to one of AASC’s palette, or null for the colour of its slot. A global central sets any ' +
    'room’s; a room central its own room’s or a sub-room’s of it; a project central none. The palette: ' +
    `${ROOM_COLOR_PALETTE.join(', ')}. NO_WINDOW when no AASC window is open on the Mac.`,
  risk: 'write',
  phase: 3,
  idempotent: true,
  input: {
    roomId: ROOM_ID,
    color: z.string().max(64).nullable().describe('A palette colour exactly as listed, or null for the slot colour.'),
  },
  async run(args, ctx) {
    const right = assertRight(ctx, 'color', 'colour rooms');
    const room = visibleRoom(ctx, args.roomId);
    assertOwnRoom(ctx, right, room.id, 'colour a room other than its own');
    if (args.color !== null && !ROOM_COLOR_PALETTE.includes(args.color)) {
      throw new ToolError('INVALID', 'That is not a colour of AASC’s palette.', `Pass one of: ${ROOM_COLOR_PALETTE.join(', ')}; or null.`);
    }
    await sendOp(ctx, { type: 'color', roomId: room.id, color: args.color });
    const id = plain(room.id, 128);
    const said = args.color === null ? 'its slot colour' : 'a palette colour';
    return written({ roomId: room.id, color: args.color }, `Set the room ${id} to ${said}.`, `Set the colour of the room ${id}.`, { roomId: room.id });
  },
});

const roomSetAlertLevel = defineTool({
  name: 'room_set_alert_level',
  toolset: 'rooms',
  title: 'Set a room’s alert level',
  description:
    'Sets the alert level of a room’s sessions that have none of their own: silent, quiet, normal, loud or urgent, or ' +
    'null to follow AASC’s default. A session’s own level (session_set_alert_level) wins. A global central sets any ' +
    'room’s; a room central its own room’s or a sub-room’s of it; a project central none. HANDS_OFF while the room holds a hands-off ' +
    'session. NO_WINDOW when no AASC window is open on the Mac.',
  risk: 'write',
  phase: 3,
  idempotent: true,
  input: {
    roomId: ROOM_ID,
    level: z.enum(ALERT_LEVELS).nullable().describe('silent, quiet, normal, loud or urgent; null to follow the default.'),
  },
  async run(args, ctx) {
    const right = assertRight(ctx, 'alert-level', 'set rooms’ alert levels');
    const room = visibleRoom(ctx, args.roomId);
    assertOwnRoom(ctx, right, room.id, 'set the alert level of a room other than its own');
    assertNoHandsOffCard(ctx, room.id);
    const reached = sessionsReachedByRoomLevel(ctx.rooms(), room.id);
    for (const s of ctx.sessions()) if (reached.has(s.sessionId)) ctx.mayTouch(s);
    await sendOp(ctx, { type: 'alert-level', roomId: room.id, level: args.level });
    const id = plain(room.id, 128);
    const said = args.level === null ? 'the default alert level' : `the ${args.level} alert level`;
    return written(
      { roomId: room.id, alertLevel: args.level },
      `Set the room ${id} to ${said}.`,
      `Set the alert level of the room ${id}.`,
      { roomId: room.id, level: args.level },
    );
  },
});

const roomDelete = defineTool({
  name: 'room_delete',
  toolset: 'rooms',
  title: 'Delete a room',
  description:
    'Deletes a room; its sessions stay open and leave it. A global central deletes any room; a room central only an ' +
    'empty sub-room of its own room (room_move_session empties it first). Never a room a live room ' +
    'central serves (it would strand that central): DENIED. A room holding sessions shown on this Mac only is ' +
    'DENIED too. NO_WINDOW when no AASC window is open on the Mac.',
  risk: 'write',
  phase: 3,
  input: { roomId: ROOM_ID },
  async run(args, ctx) {
    const right = assertRight(ctx, 'delete', 'delete rooms');
    const room = visibleRoom(ctx, args.roomId);
    if (ctx.centrals().some((c) => c.kind === 'room' && c.scopeRef === room.id)) {
      throw new ToolError('DENIED', 'A live room central serves that room.', 'Ask the person to close that central first, or keep the room.');
    }
    if (right === 'own') {
      await assertEmptySubRoom(ctx, room.id);
      // The window has the last word: it keeps the room when a session went in meanwhile, and the room then stays listed.
      await sendOp(ctx, { type: 'delete', roomId: room.id, onlyIfEmpty: true });
      if (!(await settles(ctx, () => !ctx.rooms().some((r) => r.id === room.id)))) {
        throw new ToolError('DENIED', 'AASC kept that sub-room: a session may have just gone into it.', 'Call room_list to see whether it is still there and what it holds.');
      }
    } else {
      await sendOp(ctx, { type: 'delete', roomId: room.id });
    }
    const id = plain(room.id, 128);
    return written({ roomId: room.id, deleted: true }, `Deleted the room ${id}; its sessions stay open.`, `Deleted the room ${id}.`, { roomId: room.id });
  },
});

// ---------------------------------------------------------------------------
// room_move_session, room_reorder
// ---------------------------------------------------------------------------

const roomMoveSession = defineTool({
  name: 'room_move_session',
  toolset: 'rooms',
  title: 'Move a session into a room',
  description:
    'Files a session into a room, or out of every room (roomId null). A global central moves any session in its ' +
    'scope into any room or none; a room central moves a session only into its own room or one of its sub-rooms; a project central moves ' +
    'its own sessions into a room it can see, or none. A hands-off card is HANDS_OFF; a central’s card, an ops ' +
    'shell, a subagent, a floating popup and an external or SSH card are never filed. NO_WINDOW when no AASC window ' +
    'is open on the Mac.',
  risk: 'write',
  phase: 3,
  idempotent: true,
  input: {
    sessionId: SESSION_REF,
    roomId: ROOM_ID.nullable().describe('The room to file it into, as room_list shows it; null takes it out of every room.'),
  },
  async run(args, ctx) {
    const right = assertRight(ctx, 'move', 'move sessions');
    assertOwnRoom(ctx, right, args.roomId, 'move a session anywhere but into its own room');
    const session = cardOf(ctx, args.sessionId);
    const roomId = args.roomId === null ? null : visibleRoom(ctx, args.roomId).id;
    await sendOp(ctx, { type: 'move', sessionId: session.sessionId, roomId });
    const ref = refOf(ctx)(session.sessionId);
    const where = roomId === null ? 'out of every room' : `into the room ${plain(roomId, 128)}`;
    return written(
      { id: session.sessionId, shortId: refOf(ctx)(session.sessionId), roomId },
      `Moved ${ref} ${where}.`,
      `Moved a session ${where}.`,
      { roomId },
      session.sessionId,
    );
  },
});

const roomReorder = defineTool({
  name: 'room_reorder',
  toolset: 'rooms',
  title: 'Reorder the rooms',
  description:
    'Sets the order of the room list. A global central names every room room_list shows, each once, in the new ' +
    'order; a room central names every sub-room of its room, and only those. It changes the list order, never where a room stands in the 3D scene. NO_WINDOW when no ' +
    'AASC window is open on the Mac.',
  risk: 'write',
  phase: 3,
  idempotent: true,
  input: {
    roomIds: z.array(z.string().min(1).max(128)).min(1).max(200).describe('Every room’s id (a room central: every sub-room’s), each once, in the new order.'),
  },
  async run(args, ctx) {
    const right = assertRight(ctx, 'reorder', 'reorder rooms');
    // A room central orders its sub-rooms among themselves: the rooms it does not name keep their places (mergeRoomOrder).
    const own = right === 'own';
    const visible = new Set(visibleRooms(ctx).filter((r) => !own || r.id !== ctx.central.scopeRef).map((r) => r.id));
    const named = new Set(args.roomIds);
    if (named.size !== args.roomIds.length || named.size !== visible.size || args.roomIds.some((id) => !visible.has(id))) {
      throw own
        ? new ToolError('INVALID', 'A reorder names every sub-room of your room once, and no other room.', 'Pass every sub-room’s id room_list shows, each once, in the new order.')
        : new ToolError('INVALID', 'A reorder names every room once.', 'Pass every id room_list shows, each once, in the new order.');
    }
    await sendOp(ctx, { type: 'reorder', roomIds: [...args.roomIds] });
    return written(
      { roomIds: [...args.roomIds] },
      `Reordered ${args.roomIds.length} rooms.`,
      `Reordered ${args.roomIds.length} rooms.`,
      { rooms: args.roomIds.length },
    );
  },
});

const roomNest = defineTool({
  name: 'room_nest',
  toolset: 'rooms',
  title: 'Put a room inside another',
  description:
    'Makes a room a sub-room of another room, at any depth, or (parentId null) a room of its own again. Its own ' +
    'sub-rooms go with it. The parent may not be the room itself or a room below it (INVALID). A sub-room is listed ' +
    'under its parent, and its robots stand in its top room in 3D; its own room central, if any, keeps driving ' +
    'its sessions. A global central only. NO_WINDOW when no AASC window is open on the Mac.',
  risk: 'write',
  phase: 3,
  idempotent: true,
  input: {
    roomId: ROOM_ID,
    parentId: ROOM_ID.nullable().describe('The room to put it in, as room_list shows it; null takes it out.'),
  },
  async run(args, ctx) {
    assertRight(ctx, 'nest', 'put rooms inside other rooms');
    const room = visibleRoom(ctx, args.roomId);
    const parentId = args.parentId === null ? null : visibleRoom(ctx, args.parentId).id;
    const problem = nestProblem(ctx.rooms(), room.id, parentId);
    if (problem !== null) throw new ToolError('INVALID', NEST_PROBLEM_TEXT[problem], 'room_list shows each room’s parentId.');
    await sendOp(ctx, { type: 'nest', roomId: room.id, parentId });
    const id = plain(room.id, 128);
    const where = parentId === null ? 'a room of its own' : `inside the room ${plain(parentId, 128)}`;
    return written({ roomId: room.id, parentId }, `Made the room ${id} ${where}.`, `Made the room ${id} ${where}.`, { roomId: room.id, parentId });
  },
});

export const roomWriteTools: readonly ToolDef[] = [
  roomCreate, roomRename, roomSetColor, roomSetAlertLevel, roomDelete, roomMoveSession, roomNest, roomReorder,
];
