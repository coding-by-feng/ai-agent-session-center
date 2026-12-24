// tools/sessionCreate.ts — `session_create`: a central opens a session of its own (a P3 tool of the catalog, built
// with P4, which needs it). Everything it opens goes through openWorker.ts, the one way a central opens a session: the
// launch rule and its scope on the folder (as written and real), the permission mode (any mode, as asked: the cap of
// Ruling P4-5 was removed Dec 24 2026; left out, the safe default for the caller), the budgets, the exact POST
// /terminals body, the own-worker record (Ruling P4-3) and the room filing.
//
// What the central leaves out comes from the folder's profile (projectIndex.ts `profileOf`: the CLI, model, effort and
// room of the folder's newest session): the model and effort only when that session ran the same CLI. The room is
// named by id or by its exact name among the rooms the central sees; a room central's worker always goes into its own
// room. With `firstTask`, the task is recorded at once and typed once the new session has started (Ruling P4-6).
//
// The title passes the title rule (titleRule.ts, Ruling P3-23): one the central gives is refused by openWorker
// (INVALID); the default, the first task's words (router.ts `shortTitle`) or the folder's name, is cleaned.
//
// Refusals come from openWorker in AASC's words (they never repeat the folder, the title or the room); runTool logs
// each with its code. The activity rows are openWorker's note and the task's: ids and AASC's words only.

import { stableIdOf } from '../../stableIds.js';
import { basename } from 'node:path';
import { z } from 'zod';
import type { Session } from '../../../src/types/session.js';
import type { ActivityNote } from '../activity.js';
import { newWorkerCard } from '../autoRoute.js';
import { expandHomePath } from '../launchRule.js';
import { TASK_TEXT_MAX } from '../ledger.js';
import { isEffortFor, openWorker, openedWorkerNote } from '../openWorker.js';
import { CODEX_APPROVALS, CODEX_SANDBOXES, codexModeName } from '../codexMode.js';
import { assertNotShellLine } from '../policy.js';
import { profileOf } from '../projectIndex.js';
import type { ToolContext, ToolDef } from '../registry.js';
import { shortTitle } from '../router.js';
import { cleanTitle } from '../titleRule.js';
import { ToolError, type CliKind } from '../types.js';
import { openWorkerDepsFor } from '../workerDeps.js';
import { defineTool, oneLine, plain, visibleRooms } from './define.js';
import { selfCardOf } from '../selfReach.js';
import { ancestorsOf } from '../../../src/lib/roomTree.js';

/** A model name the terminals route takes (`--model <id>`). */
const MODEL = /^[a-zA-Z0-9._-]{1,100}$/;

/** "Room / Sub-room": a top-level room's name, then one of its sub-rooms' names. */
const PATH_SEP = /\s+\/\s+|\s*›\s*/;

/**
 * The room the caller named: by id, by exact name, or as "Room / Sub-room" (Dec 15 2026). A room central chooses among
 * its own room and its sub-rooms (roomFor judges it again); every other caller among every top-level room and the
 * sub-rooms it sees: filing its own new session moves nothing else. NOT_FOUND or INVALID (two rooms with that name), never repeating what was asked.
 */
export function namedRoom(ctx: ToolContext, room: string): string {
  // Top-level rooms (whose names every device's strip shows) and the rooms the caller already sees, never a sub-room
  // it can't see: a name lookup must not tell it which hidden rooms exist (security review, Dec 15 2026).
  const seen = visibleRooms(ctx);
  const rooms = ctx.central.kind === 'room' ? seen : [...seen, ...ctx.rooms().filter((r) => r.parentId === undefined && !seen.some((v) => v.id === r.id))];
  const byId = rooms.find((r) => r.id === room);
  if (byId !== undefined) return byId.id;
  const one = (found: readonly { id: string }[]): string => {
    if (found.length > 1) {
      throw new ToolError('INVALID', 'Two rooms have that name.', 'Name it by id (room_list shows ids), or as "Room / Sub-room".');
    }
    if (found.length === 0) throw new ToolError('NOT_FOUND', 'You see no room with that id or name.', 'room_list shows the rooms; a sub-room is "Room / Sub-room".');
    return found[0].id;
  };
  const exact = rooms.filter((r) => r.name === room);
  if (exact.length > 0) return one(exact);
  // A path ("Room / Sub-room / …", any depth since Dec 17 2026): the first part is a room at the top of what the caller
  // sees (top-level, or a room central's own room), each next part a sub-room of the one before.
  const parts = room.split(PATH_SEP).map((p) => p.trim());
  if (parts.length < 2 || parts.some((p) => p === '')) return one([]);
  const ids = new Set(rooms.map((r) => r.id));
  let level = rooms.filter((r) => r.name === parts[0] && (r.parentId === undefined || !ids.has(r.parentId)));
  for (const part of parts.slice(1)) {
    const above = new Set(level.map((r) => r.id));
    level = rooms.filter((r) => r.name === part && r.parentId !== undefined && above.has(r.parentId));
  }
  return one(level);
}

/** A room's name as a person reads it, and as `room` takes it: "Room / Sub-room / …" for a sub-room (every level). */
export function roomLabel(rooms: readonly { id: string; name: string; parentId?: string }[], roomId: string | null | undefined): string | null {
  const room = rooms.find((r) => r.id === roomId);
  if (room === undefined) return null;
  return [...ancestorsOf(rooms, room).reverse(), room].map((r) => r.name).join(' / ');
}

/**
 * The room a new session is filed into when the caller named none (Dec 15 2026): a plain session's goes beside it, into
 * its own card's room or sub-room. A central's comes from the folder's profile (fromProfile), as before.
 */
export function askedRoomOf(ctx: ToolContext, room: string | undefined): string | undefined {
  if (room !== undefined) return namedRoom(ctx, room);
  if (ctx.central.kind !== 'self') return undefined;
  const card = selfCardOf(ctx.central, ctx.sessions());
  if (card === null) return undefined;
  return ctx.rooms().find((r) => r.sessionIds.includes(card.sessionId))?.id;
}

export interface Settings {
  model?: string;
  effort?: string;
  roomId?: string;
}

/** What the folder's profile adds to what the central asked for. */
export async function fromProfile(ctx: ToolContext, folder: string, home: string, cli: CliKind, asked: Settings): Promise<Settings> {
  const absolute = expandHomePath(folder, home);
  if (absolute === null) return asked;
  const profile = await profileOf(ctx, absolute);
  const same = profile.cli === cli;
  const model = asked.model ?? (same && profile.model !== null && MODEL.test(profile.model) ? profile.model : undefined);
  const effort = asked.effort ?? (same && profile.effort !== null && isEffortFor(cli, profile.effort) ? profile.effort : undefined);
  // A room central's worker goes into its own room (openWorker files it there when none is named).
  const roomId = asked.roomId ?? (ctx.central.kind === 'room' ? undefined : (profile.roomId ?? undefined));
  return {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort }),
    ...(roomId === undefined ? {} : { roomId }),
  };
}

/** The task of `firstTask`, recorded on the new card: its id and state, or why it was not started. */
function startFirstTask(ctx: ToolContext, card: Session, task: string): { taskId: string | null; taskState: string | null; refusal: ToolError | null } {
  try {
    ctx.mayDrive(card);
    const t = ctx.ledger.create({ central: ctx.central, session: card, task });
    return { taskId: t.taskId, taskState: t.state, refusal: null };
  } catch (err) {
    if (err instanceof ToolError) return { taskId: null, taskState: null, refusal: err };
    throw err;
  }
}

const sessionCreate: ToolDef = defineTool({
  name: 'session_create',
  toolset: 'sessions',
  title: 'Open a session',
  description:
    'Opens a new Claude or Codex session of your own in a project folder, and files it into a room. What you leave ' +
    'out (model, effort, room) is copied from the folder’s newest session; a room central’s session always goes into ' +
    'its own room, and a plain session’s into the room it is in. With no AASC window open to file it, it is filed once one is. Any permission mode you ask for is used as asked, looser than your own included; left out, the safe default. A Codex session is always started with its sandbox and approval named, whatever the person’s Codex config says, and refused (UNAVAILABLE) when AASC cannot tell them; at most your cap of your own open (8 unless set; scope_get shows it), 10 opens a minute. A title ' +
    'is plain words: no shell syntax, quotes, wildcards or line breaks, and no word starting with a dash (INVALID ' +
    'otherwise); the default one is cleaned of those. With firstTask, AASC hands it that task once it has started and ' +
    'gives the task id: task_wait for the answer.',
  risk: 'write',
  phase: 3,
  input: {
    agent: z.enum(['claude', 'codex']).describe('The CLI the session runs.'),
    folder: z.string().min(1).max(4_096).describe('The project folder (absolute or ~/…; project_resolve lists them).'),
    model: z.string().min(1).max(100).optional().describe('The model it starts with, as the CLI takes it.'),
    effort: z.string().min(1).max(20).optional().describe('Its effort (Claude: low … max, ultracode; Codex: minimal … xhigh).'),
    permissionMode: z.string().min(1).max(40).optional().describe('plan, default, acceptEdits, auto, dontAsk or bypassPermissions, any of them whatever your own mode is; left out, default (plan for a plan caller). Claude only.'),
    sandbox: z.enum(CODEX_SANDBOXES).optional().describe('Codex only: what its commands may write, any of them whatever your own mode is; left out, the safe default (workspace-write for an acceptEdits or looser caller, else read-only).'),
    approval: z.enum(CODEX_APPROVALS).optional().describe('Codex only: on-request (default; never for a plan caller) asks to leave the sandbox, never does not ask.'),
    network: z.boolean().optional().describe('Codex workspace-write only: network inside the sandbox (off by default; counts as auto).'),
    title: z.string().min(1).max(500).optional().describe('Its title, plain words (by default the first task’s words, else the folder’s name).'),
    room: z.string().min(1).max(200).optional().describe('The room to file it into: its id, its exact name, or "Room / Sub-room" (a room central: its room or a sub-room of it). Left out, a plain session’s goes into its own room.'),
    pinned: z.boolean().optional().describe('Pin its card as it opens: the idle clean-up never closes a pinned one, and AASC brings it back after a restart.'),
    remark: z.string().min(1).max(200).optional().describe('The remark on its card from the start (1 to 200 characters).'),
    firstTask: z.string().min(1).max(TASK_TEXT_MAX).optional().describe('A task to hand it once it has started (at most 60 000 characters).'),
  },
  async run(args, ctx) {
    if (args.firstTask !== undefined) {
      if (args.firstTask.trim() === '') throw new ToolError('INVALID', 'A task needs some text.', 'Say what the session should do.');
      assertNotShellLine(args.firstTask);
    }
    const deps = openWorkerDepsFor(ctx);
    const roomId = askedRoomOf(ctx, args.room);
    const settings = await fromProfile(ctx, args.folder, deps.home, args.agent, {
      ...(args.model === undefined ? {} : { model: args.model }),
      ...(args.effort === undefined ? {} : { effort: args.effort }),
      ...(roomId === undefined ? {} : { roomId }),
    });
    const title = args.title ?? (args.firstTask !== undefined ? shortTitle(args.firstTask) : cleanTitle(basename(args.folder)));
    const w = await openWorker(
      ctx,
      {
        cli: args.agent,
        folder: args.folder,
        title,
        ...settings,
        ...(args.pinned === true ? { pinned: true } : {}),
        ...(args.remark === undefined ? {} : { remark: args.remark }),
        ...(args.permissionMode === undefined ? {} : { permissionMode: args.permissionMode }),
        ...(args.sandbox === undefined && args.approval === undefined && args.network === undefined
          ? {}
          : { codex: { sandbox: args.sandbox, approval: args.approval, network: args.network } }),
      },
      deps,
    );
    const notes: ActivityNote[] = [openedWorkerNote(w)];
    const task = args.firstTask === undefined ? null : startFirstTask(ctx, newWorkerCard(ctx, w), args.firstTask);
    if (task?.taskId) notes.push({ summary: `Delegated ${task.taskId} to its new session.`, targetSessionId: w.terminalId, taskId: task.taskId });
    if (task?.refusal) notes.push({ summary: `First task not started (${task.refusal.code}).`, targetSessionId: w.terminalId, outcome: 'refused' });

    const data = {
      sessionId: w.sessionId,
      terminalId: w.terminalId,
      // The whole terminal id: every terminal opened in the same ~17 minutes starts `term-179`, and the card is
      // re-keyed to the CLI's own id once it starts, after which only the whole terminal id still names it (alias).
      shortId: w.terminalId,
      // The one reference that still names it after a restart of AASC.
      stableId: stableIdOf({ sessionId: w.terminalId }),
      folder: w.folder,
      cli: w.cli,
      model: w.model,
      effort: w.effort,
      permissionMode: w.permissionMode,
      codex: w.codex === null ? null : { ...w.codex, rank: codexModeName(w.codex) },
      roomId: w.roomId,
      filed: w.filed,
      note: w.note,
      pinned: args.pinned === true,
      remark: args.remark ?? null,
      taskId: task?.taskId ?? null,
      taskState: task?.taskState ?? null,
      taskError: task?.refusal ? { code: task.refusal.code, message: task.refusal.message, hint: task.refusal.hint ?? null } : null,
    };
    const opened = `Opened a ${w.cli} session of your own, ${plain(w.terminalId, 80)}; it is starting.`;
    const label = roomLabel(ctx.rooms(), w.roomId);
    const room = w.roomId === null ? '' : w.filed ? ` Filed into ${label === null ? 'its room' : JSON.stringify(oneLine(label, 125))}.` : ` Room: ${w.note ?? 'not filed'}.`;
    const follow =
      task === null
        ? ''
        : task.taskId !== null
          ? ` Task ${task.taskId} waits for it to start, then AASC types it in; call task_wait with ids ["${task.taskId}"] for the answer.`
          : ` The first task was not started (${task.refusal?.code}): ${task.refusal?.message}`;
    return { data, summary: `${opened}${room}${follow}`, activity: notes };
  },
});

export const sessionCreateTools: readonly ToolDef[] = [sessionCreate];
