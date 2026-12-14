// tools/sessionCreate.ts — `session_create`: a central opens a session of its own (a P3 tool of the catalog, built
// with P4, which needs it). Everything it opens goes through openWorker.ts, the one way a central opens a session: the
// launch rule and its scope on the folder (as written and real), the permission cap from its card (Ruling P4-5), the
// budgets, the exact POST /terminals body, the own-worker record (Ruling P4-3) and the room filing.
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
import { defineTool, plain, visibleRooms } from './define.js';

/** A model name the terminals route takes (`--model <id>`). */
const MODEL = /^[a-zA-Z0-9._-]{1,100}$/;

/** The room the central named, by id or exact name among the rooms it sees; NOT_FOUND (never repeating it) otherwise. */
export function namedRoom(ctx: ToolContext, room: string): string {
  const rooms = visibleRooms(ctx);
  const found = rooms.find((r) => r.id === room) ?? rooms.find((r) => r.name === room);
  if (found === undefined) throw new ToolError('NOT_FOUND', 'You see no room with that id or name.', 'room_list shows the rooms.');
  return found.id;
}

interface Settings {
  model?: string;
  effort?: string;
  roomId?: string;
}

/** What the folder's profile adds to what the central asked for. */
async function fromProfile(ctx: ToolContext, folder: string, home: string, cli: CliKind, asked: Settings): Promise<Settings> {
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
    'its own room. Never looser than your own permission mode: a Codex session is always started with its sandbox and approval named, whatever the person’s Codex config says, and refused (UNAVAILABLE) when AASC cannot tell them; at most your cap of your own open (8 unless set; scope_get shows it), 10 opens a minute. A title ' +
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
    permissionMode: z.string().min(1).max(40).optional().describe('plan, default, acceptEdits, auto, dontAsk or bypassPermissions; never looser than yours. Claude only.'),
    sandbox: z.enum(CODEX_SANDBOXES).optional().describe('Codex only: what its commands may write. Never looser than your own mode; left out, the safe default (workspace-write for an acceptEdits or looser caller, else read-only).'),
    approval: z.enum(CODEX_APPROVALS).optional().describe('Codex only: on-request (default; never for a plan caller) asks to leave the sandbox, never does not ask.'),
    network: z.boolean().optional().describe('Codex workspace-write only: network inside the sandbox (off by default; counts as auto).'),
    title: z.string().min(1).max(500).optional().describe('Its title, plain words (by default the first task’s words, else the folder’s name).'),
    room: z.string().min(1).max(200).optional().describe('The room to file it into, by id or exact name.'),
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
    const roomId = args.room === undefined ? undefined : namedRoom(ctx, args.room);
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
    const room = w.roomId === null ? '' : w.filed ? ' Filed into its room.' : ` Room: ${w.note ?? 'not filed'}.`;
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
