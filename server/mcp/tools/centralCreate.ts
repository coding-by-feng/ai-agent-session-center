// tools/centralCreate.ts — `central_create` (Dec 23 2026): a central starts another central below it, as the person
// does with + or the central picker, and only when the person allows it on the Mac.
//
// Who may open which (the same pairs that may hand a task down, policy.ts `assertMayHandOff`):
//   - a global central: a room central for any room it sees, or a project central for a folder;
//   - a room central: the room central of one of its own room's sub-rooms;
//   - a project central, or a plain session's seat: none.
// Never a global central, so nothing a central opens can open another global one.
//
// The checks run before any card opens: the pair, the room or folder (the launch rule and the caller's scope, as
// session_create judges a folder), the CLI's model and effort, and one central per scope ("That room has a central":
// hand it the task instead). The new central opens in the safe default for its caller, as a worker with no mode named
// does (openWorker.ts `assertWorkerMode`, `assertWorkerCodex`).
//
// Every call shows the Mac's card (`ask`, `askEveryTime`): Allow once or Deny, never Always allow, and no phone answers
// it (phoneAnswerable.ts does not list it). A new central is a new agent with AASC tools of its own, so each one is the
// person's decision. The launch (centralCreateWiring.ts) is the built-in seats' own: the token is minted on this Mac and
// lives only in the new PTY's environment, never in the command, the answer or a log.

import { basename } from 'node:path';
import { z } from 'zod';
import { isModelName } from '../codexMode.js';
import { CentralScopeTakenError } from '../centrals.js';
import { expandHomePath, isKnownProject } from '../launchRule.js';
import { assertLaunchFolder, assertPlanBudget, assertWorkerCodex, assertWorkerMode, fileIntoRoom, isEffortFor, workerCommandFor, type OpenWorkerDeps } from '../openWorker.js';
import { normalizeFolder } from '../paths.js';
import type { ConfirmAsk, ToolContext, ToolDef } from '../registry.js';
import { parentRoomIdOf } from '../subRoomCentral.js';
import { ToolError, type CentralKind, type CliKind } from '../types.js';
import { openWorkerDepsFor } from '../workerDeps.js';
import { defineTool, refOf } from './define.js';
import { namedRoom, roomLabel } from './sessionCreate.js';
import { noteOpenedBy } from '../sessionFamily.js';

/** What the launch is handed: everything already checked. */
export interface CentralLaunchSpec {
  kind: Extract<CentralKind, 'room' | 'project'>;
  /** The room's id, or the project folder (its real path). */
  scopeRef: string;
  folder: string;
  command: string;
  permissionMode: string | null;
  model?: string;
  effort?: string;
  title: string;
  roomExists(roomId: string): boolean;
  /**
   * The folder is a project the CLI has worked in. Otherwise AASC does not answer the CLI's "trust this folder?"
   * itself: a repo's own hooks and MCP servers would run in the PTY that holds the new central's token.
   */
  knownFolder: boolean;
}

export interface LaunchedCentral {
  centralId: string;
  sessionId: string;
  terminalId: string;
}

export interface CentralCreateDeps {
  workers: OpenWorkerDeps;
  launch(spec: CentralLaunchSpec): Promise<LaunchedCentral>;
  /** Files the new room central's card into its room (openWorker.ts `fileIntoRoom`). */
  file(ctx: ToolContext, terminalId: string, roomId: string): Promise<{ filed: boolean; note: string | null }>;
}

/** The server's: the folder rules of openWorker and the built-in seats' launch (loaded only when a central is started). */
function serverDeps(ctx: ToolContext): CentralCreateDeps {
  return {
    workers: openWorkerDepsFor(ctx),
    launch: async (spec) => (await import('../centralCreateWiring.js')).launchScopedCentral(spec),
    file: (c, terminalId, roomId) => fileIntoRoom(c, terminalId, roomId),
  };
}

let depsFor: (ctx: ToolContext) => CentralCreateDeps = serverDeps;

/** Tests only: replace the folder rules and the launch; `null` puts the server's back. */
export function setCentralCreateDepsForTest(fn: ((ctx: ToolContext) => CentralCreateDeps) | null): void {
  depsFor = fn ?? serverDeps;
}

interface Args {
  kind: 'room' | 'project';
  room?: string;
  folder: string;
  cli?: CliKind;
  model?: string;
  effort?: string;
}

interface Prepared {
  spec: CentralLaunchSpec;
  /** How the card and the answer name its scope: the room's path, or the folder. */
  where: string;
  mode: string;
}

const NONE_FOR_YOU = 'Only a global central, or a room central for its sub-rooms, starts another central.';

/** The room a room central is started for, after the pair rule; refuses before any card. */
function roomOf(ctx: ToolContext, room: string | undefined): string {
  if (room === undefined) throw new ToolError('INVALID', 'A room central needs its room.', 'Name the room: its id, its exact name, or "Room / Sub-room".');
  const roomId = namedRoom(ctx, room);
  const { kind, scopeRef } = ctx.central;
  if (kind === 'room' && (scopeRef === null || parentRoomIdOf(ctx.rooms(), roomId) !== scopeRef)) {
    throw new ToolError('DENIED', 'A room central starts the central of one of its own sub-rooms only.', 'Name a sub-room of your room (room_list shows them).');
  }
  return roomId;
}

/** Everything checked, in order, before the card and again after the person allowed it. */
async function prepare(args: Args, ctx: ToolContext, deps: CentralCreateDeps): Promise<Prepared> {
  const caller = ctx.central.kind;
  if (caller !== 'global' && caller !== 'room') throw new ToolError('INVALID', NONE_FOR_YOU, 'Ask the person to start it, or hand the task to a central that may.');
  if (caller === 'room' && args.kind !== 'room') {
    throw new ToolError('DENIED', 'A room central starts room centrals for its own sub-rooms only.', 'Ask a global central, or the person, for a project central.');
  }
  if (args.kind === 'project' && args.room !== undefined) {
    throw new ToolError('INVALID', 'A project central has no room.', 'Leave room out, or start a room central.');
  }
  const roomId = args.kind === 'room' ? roomOf(ctx, args.room) : null;
  const known = await deps.workers.knownProjects();
  const folder = await assertLaunchFolder(ctx, args.folder, deps.workers);
  const written = expandHomePath(args.folder, deps.workers.home);
  const scopeRef = roomId ?? normalizeFolder(folder);
  // A project central started by the person keeps the folder as typed: either spelling of this one is the same scope.
  const scopes = new Set([scopeRef, ...(roomId === null && written !== null ? [normalizeFolder(written)] : [])]);
  const holder = ctx.centrals().find((c) => c.kind === args.kind && c.scopeRef !== null && scopes.has(c.scopeRef));
  if (holder !== undefined) {
    throw new ToolError(
      'INVALID',
      `That ${args.kind === 'room' ? 'room' : 'project'} has a central already.`,
      `Hand it the task instead: task_delegate with to: "${holder.centralId}".`,
    );
  }
  const cli = args.cli ?? 'claude';
  assertPlanBudget(cli, deps.workers);
  if (args.model !== undefined && !(/^[a-zA-Z0-9._-]+$/.test(args.model) && isModelName(args.model))) {
    throw new ToolError('INVALID', 'That is not a model name.', 'Give a plain model name (sonnet, opus, gpt-5), or leave it out.');
  }
  if (args.effort !== undefined && !isEffortFor(cli, args.effort)) {
    throw new ToolError('INVALID', `That is not an effort ${cli} takes.`, 'Leave it out for the CLI’s own default.');
  }
  let command: string;
  let mode: string;
  if (cli === 'claude') {
    mode = await assertWorkerMode(ctx, undefined, deps.workers);
    command = workerCommandFor('claude', mode, null, true);
  } else {
    const codex = await assertWorkerCodex(ctx, {}, folder, deps.workers);
    command = workerCommandFor('codex', null, codex);
    mode = `${codex.sandbox} sandbox, ${codex.approval} approvals`;
  }
  const where = roomId === null ? folder : (roomLabel(ctx.rooms(), roomId) ?? roomId);
  const title = `${roomId === null ? basename(folder) : where} central`;
  const knownFolder = isKnownProject(folder, known) || isKnownProject(written ?? '', known);
  return {
    spec: {
      kind: args.kind,
      scopeRef,
      folder,
      command,
      permissionMode: cli === 'claude' ? mode : null,
      ...(args.model === undefined ? {} : { model: args.model }),
      ...(args.effort === undefined ? {} : { effort: args.effort }),
      title,
      // Read at the launch, not now: a room deleted after the allow gets no central.
      roomExists: (id) => ctx.rooms().some((r) => r.id === id),
      knownFolder,
    },
    where,
    mode,
  };
}

const kindWords = (kind: 'room' | 'project'): string => (kind === 'room' ? 'room central' : 'project central');

const centralCreate = defineTool({
  name: 'central_create',
  toolset: 'sessions',
  title: 'Start a central below you',
  description:
    'Starts a new central session below you, only when the person asks for one: a global central starts a room ' +
    'central (kind room, with its room) or a project central (kind project); a room central starts the central of one ' +
    'of its own sub-rooms. Never a global central. The person allows each one on the Mac (NEEDS_CONFIRMATION → ' +
    'confirm_wait); there is no Always allow. A room or project that has a central already is refused: hand that ' +
    'central the task with task_delegate to its id. folder is where it starts (a project central’s project); it opens ' +
    'in the default permission mode (plan when you plan). Once it is running, task_delegate to its centralId hands it work.',
  risk: 'ask',
  askEveryTime: true,
  phase: 4,
  input: {
    kind: z.enum(['room', 'project']).describe('room: a room central for a room; project: a project central for a folder (a global central only).'),
    room: z.string().min(1).max(200).optional().describe('kind room: the room, by id, exact name or "Room / Sub-room".'),
    folder: z.string().min(1).max(4_096).describe('Where it starts: an absolute folder (or one starting with ~) inside the home folder. A project central’s project.'),
    cli: z.enum(['claude', 'codex']).optional().describe('Its agent; claude when left out.'),
    model: z.string().min(1).max(100).optional().describe('A model its CLI takes; the CLI’s default when left out.'),
    effort: z.string().min(1).max(20).optional().describe('An effort its CLI takes; the CLI’s default when left out.'),
  },
  async confirm(args, ctx): Promise<ConfirmAsk> {
    const { spec, where, mode } = await prepare(args, ctx, depsFor(ctx));
    return {
      summary: `start a ${kindWords(spec.kind)} for “${where}” (${args.cli ?? 'claude'}, ${mode})`,
      detail:
        `A new central session: an agent of its own with AASC tools, scoped to ${spec.kind === 'room' ? `the room “${where}” and its sub-rooms` : `the folder ${where}`}. ` +
        `It starts in ${spec.folder} as \`${spec.command}\`${spec.model === undefined ? '' : `, model ${spec.model}`}${spec.effort === undefined ? '' : `, effort ${spec.effort}`}. ` +
        (spec.knownFolder ? '' : 'The CLI has not worked in this folder before: it will ask you on the Mac whether to trust it. ') +
        'You can close it like any session.',
      targetSessionId: null,
      fingerprint: `central_create:${spec.kind}:${spec.scopeRef}:${spec.folder}:${spec.command}:${spec.model ?? ''}:${spec.effort ?? ''}:${spec.knownFolder ? 'known' : 'new'}`,
    };
  },
  async run(args, ctx) {
    const deps = depsFor(ctx);
    const { spec, where } = await prepare(args, ctx, deps);
    let made: LaunchedCentral;
    try {
      made = await deps.launch(spec);
    } catch (err) {
      if (err instanceof CentralScopeTakenError) {
        throw new ToolError('INVALID', `That ${spec.kind === 'room' ? 'room' : 'project'} has a central already.`, `Hand it the task instead: task_delegate with to: "${err.existing.centralId}".`);
      }
      throw err;
    }
    // The new central is one this session opened (sessionFamily.ts): the AGENTS tab shows it below.
    noteOpenedBy(made.terminalId, ctx.central, Date.now(), 'central');
    const what = kindWords(spec.kind);
    // A room central's card goes into its room, as the person's + files it, so the caller's scope takes it in.
    const filing = spec.kind === 'room' ? await deps.file(ctx, made.terminalId, spec.scopeRef) : { filed: false, note: null };
    return {
      data: {
        centralId: made.centralId,
        sessionId: made.sessionId,
        shortId: refOf(ctx)(made.sessionId),
        kind: spec.kind,
        scopeRef: spec.scopeRef,
        folder: spec.folder,
        command: spec.command,
        filed: filing.filed,
        note: filing.note,
      },
      summary:
        `Started a ${what} for “${where}” (central ${made.centralId}, session ${refOf(ctx)(made.sessionId)}). It is starting now: ` +
        `hand it work with task_delegate to: "${made.centralId}" once its session is ready.${filing.note === null ? '' : ` Its session is ${filing.note}.`}`,
      activity: [{ summary: `Started a ${what}.`, targetSessionId: made.sessionId, detail: { kind: spec.kind } }],
    };
  },
});

export const centralCreateTools: readonly ToolDef[] = [centralCreate];
