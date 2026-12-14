// tools/historyResume.ts — session_resume of a session that has no card: judged as a card resume is (its kind, title,
// command, folder, mode and the budgets), asked of the person every time, and judged again once they allowed it.
//
// One looser than the central is resumed tightened to the central's own limit, and the confirmation says so. A mode
// that is not known is refused, and so is a conversation whose file is gone: nothing else is ever started instead.

import type { Session } from '../../../src/types/session.js';
import type { HistoryResumePlan } from '../../historyResume.js';
import type { SessionLaunch } from '../../sessionLaunch.js';
import { stableIdOf } from '../../stableIds.js';
import type { InternalResponse } from '../client.js';
import { codexDefaultFor, codexModeName, codexWithin, isModelName, resolveCodexMode, type CodexMode } from '../codexMode.js';
import { changedRefusal } from '../confirm.js';
import { historyDeps } from '../historyDeps.js';
import { historyCommand, historyFolder, type HistoryAsk } from '../historyOpen.js';
import { isKnownProject } from '../launchRule.js';
import { fileIntoRoom, judgeRoute, openThroughRoute, roomFor, type JudgedRoute, type OpenWorkerDeps, type RouteOpen } from '../openWorker.js';
import { capOf, MODE_RANK, type Cap } from '../permissionCap.js';
import type { ConfirmAsk, ToolContext, ToolResult } from '../registry.js';
import { shortIdOf } from '../scope.js';
import { titleRefusal } from '../titleRule.js';
import { ToolError } from '../types.js';
import { openWorkerDepsFor } from '../workerDeps.js';
import { isRecord, refOf, seg } from './define.js';
import { historyAllows, historyVisible } from './historyScope.js';
import { namedRoom } from './sessionCreate.js';

/** A conversation id in full: what a history row is named by. */
export const HISTORY_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface HistoryResumeArgs {
  id: string;
  room?: string;
  pinned?: boolean;
  remark?: string;
}

interface Judged {
  ask: HistoryAsk;
  open: RouteOpen;
  title: string;
  tightened: boolean;
  recorded: boolean;
  roomId: string | null;
  deps: OpenWorkerDeps;
}

const NOT_THERE = (): ToolError =>
  new ToolError('NOT_FOUND', 'The history has no such session in your scope.', 'history_list shows the ids: give the full one.');
const NO_CONVERSATION = (): ToolError =>
  new ToolError('NO_CONVERSATION', 'That session’s conversation file is not on this Mac, so there is nothing to resume.', 'Nothing was started. Tell the person.');
const NOT_OPENED = (what: string): ToolError => new ToolError('DENIED', `That history session was ${what}: a central does not resume one.`, 'Ask the person.');
const HANDS_OFF = (): ToolError => new ToolError('HANDS_OFF', 'The person marked that session hands-off.', 'Ask the person.');
const RUNNING = (): ToolError =>
  new ToolError('UNAVAILABLE', 'A process on this Mac may still run that conversation, and it has no card.', 'Ask the person.');
const OUTSIDE = (): ToolError => new ToolError('DENIED', 'That session opens in a folder outside your scope.', 'Ask the person.');
const UNKNOWN_MODE = (): ToolError =>
  new ToolError('UNAVAILABLE', 'AASC does not know the permission mode that session ran in.', 'Ask the person to resume it from History in AASC.');

const RUNNING_OUTSIDE = (): ToolError => new ToolError('NOT_IN_SCOPE', 'That session is running, outside your scope.', 'Ask the person.');

/** The open card that holds this conversation, if any; NOT_IN_SCOPE when the central does not see it. */
export function cardRunning(ctx: ToolContext, id: string): Session | null {
  const current = ctx.resolveSessionId(id);
  const card = ctx.sessions().find((s) => s.status !== 'ended' && (s.sessionId === current || s.launchResumeId === id));
  if (card === undefined) return null;
  if (!ctx.inScope(card)) throw RUNNING_OUTSIDE();
  return card;
}

/** Is there a card, ended or not, for this id? Then it is resumed as one. */
export const hasCard = (ctx: ToolContext, id: string): boolean => ctx.resolveSessionId(id) !== null;

export function runningAnswer(ctx: ToolContext, id: string, sessionId: string): ToolResult {
  return {
    data: { sessionId, conversationId: id, alreadyRunning: true, newTerminal: false, own: false },
    summary: `That session is already running, as ${refOf(ctx)(sessionId)}: nothing was opened.`,
    activity: [{ summary: 'asked to resume a session that was running', targetSessionId: sessionId }],
  };
}

async function launchOf(id: string): Promise<SessionLaunch | null> {
  try {
    const launch = historyDeps().launch(id);
    if (await historyDeps().wasCentral(id)) throw NOT_OPENED('a central');
    return launch;
  } catch (err) {
    if (err instanceof ToolError) throw err;
    throw new ToolError('UNAVAILABLE', 'AASC cannot read how that session ran.', 'Ask the person to resume it from History in AASC.');
  }
}

const KIND_WORDS: Readonly<Record<string, string>> = { central: 'a central', ssh: 'on another machine (SSH)', popup: 'an AI popup', subagent: 'a subagent' };

function assertKind(ctx: ToolContext, id: string, launch: SessionLaunch | null): void {
  const cards = ctx.sessions().filter((s) => s.launchResumeId === id);
  if (cards.some((s) => s.central)) throw NOT_OPENED(KIND_WORDS.central);
  if (cards.some((s) => s.isFloating)) throw NOT_OPENED(KIND_WORDS.popup);
  if (cards.some((s) => s.handsOff === true)) throw HANDS_OFF();
  if (launch !== null && launch.kind !== 'session') throw NOT_OPENED(KIND_WORDS[launch.kind]);
  if (launch?.handsOff) throw HANDS_OFF();
  if (ctx.ledger.isLocked(id)) throw new ToolError('BUSY', 'A central’s task holds that session.', 'Wait for it, or ask the person.');
}

/** The mode a Claude conversation goes back in: its own, or the central's when that is stricter. */
function claudeMode(plan: HistoryResumePlan, cap: Cap): { mode: string; tightened: boolean } {
  const was = plan.permissionMode;
  if (was === undefined || !Object.hasOwn(MODE_RANK, was)) throw UNKNOWN_MODE();
  return MODE_RANK[was] > MODE_RANK[cap.mode] ? { mode: cap.mode, tightened: true } : { mode: was, tightened: false };
}

/** The policy a Codex conversation goes back with: the first of its own, the central's default and reading that fits. */
async function codexMode(plan: HistoryResumePlan, folder: string, cap: Cap, deps: OpenWorkerDeps): Promise<{ mode: CodexMode; tightened: boolean }> {
  if (plan.codexMode === null || plan.lastDir === undefined) throw UNKNOWN_MODE();
  const config = await deps.codexConfig(folder);
  if (config === null) throw UNKNOWN_MODE();
  const safe = codexDefaultFor(cap.mode);
  const choices = [plan.codexMode, safe, { ...safe, sandbox: 'read-only' as const }].map((m) => resolveCodexMode(m, config));
  const fits = choices.findIndex((m) => MODE_RANK[codexModeName(m)] <= MODE_RANK[cap.mode] && (cap.codex === null || codexWithin(m, cap.codex)));
  const at = fits === -1 ? choices.length - 1 : fits; // none fits: openThroughRoute refuses the strictest
  return { mode: choices[at], tightened: at > 0 };
}

async function judge(ctx: ToolContext, args: HistoryResumeArgs): Promise<Judged & JudgedRoute> {
  const { id } = args;
  const row = await historyDeps().row(id);
  if (row === null || !historyVisible(ctx)(id, row.project_path)) throw NOT_THERE();
  const launch = await launchOf(id);
  assertKind(ctx, id, launch);
  const plan = await historyDeps().plan(id, row.project_path ?? '');
  if (plan === null) throw NO_CONVERSATION();
  const title = row.title ?? '';
  if (titleRefusal(title) !== null) {
    throw new ToolError('INVALID', 'That session’s title holds characters a resume would carry into its command.', 'Ask the person to rename it.');
  }
  if (plan.model !== undefined && !isModelName(plan.model.replace(/\[\w+\]$/, ''))) {
    throw new ToolError('INVALID', 'That session’s model is not one AASC launches with.', 'Ask the person to resume it from History in AASC.');
  }
  const deps = openWorkerDepsFor(ctx);
  const roomId = roomFor(ctx, args.room === undefined ? null : namedRoom(ctx, args.room));
  const folder = historyFolder(plan, row.project_path);
  const launchDir = plan.workingDir ?? folder;
  // The row's folder follows the agent's `cd`; what opens is the conversation's own.
  if (![folder, launchDir].every(historyAllows(ctx))) throw OUTSIDE();
  const cap = await capOf(ctx, deps.codexTurn);
  const real = await deps.realpath(folder).catch(() => folder);
  const chosen = plan.cli === 'codex' ? await codexMode(plan, real, cap, deps) : claudeMode(plan, cap);
  const mode = typeof chosen.mode === 'string' ? chosen.mode : null;
  const codex = typeof chosen.mode === 'string' ? undefined : chosen.mode;
  const command = historyCommand(plan.cli, mode, codex);
  if (command === null) throw UNKNOWN_MODE();
  const known = await deps.knownProjects();
  const ask: HistoryAsk = {
    cli: plan.cli,
    folder,
    fileId: plan.fileId,
    title,
    model: plan.model ?? null,
    effort: plan.effortLevel ?? null,
    permissionMode: mode,
    ...(codex === undefined ? {} : { codex }),
    ...(args.pinned ? { pinned: true } : {}),
    ...(args.remark ? { remark: args.remark } : {}),
    ...(isKnownProject(folder, known) || isKnownProject(real, known) ? {} : { autoConfirmTrust: false as const }),
  };
  const open: RouteOpen = {
    cli: plan.cli,
    folder,
    alsoJudged: launchDir === folder ? [] : [launchDir],
    own: false,
    mode: mode ?? '',
    ...(codex === undefined ? {} : { codexCommand: command, codexThread: id }),
    // The exact mode was judged with the folder's config, and the route names it on the line.
    call: () => ctx.client.post(`/sessions/${seg(id)}/resume`, { history: ask }),
  };
  const route = await judgeRoute(ctx, open, deps);
  // Codex keeps no list of what it runs: one AASC did not start, in that folder, may be this conversation.
  const maybe = (s: Session): boolean => s.isExternal === true && s.status !== 'ended' && s.cliSource === 'codex' && s.projectPath === folder;
  if (plan.cli === 'codex' && ctx.sessions().some(maybe)) throw RUNNING();
  if ((await historyDeps().running(id)) !== false) throw RUNNING();
  return { ask, open, title, tightened: chosen.tightened, recorded: launch !== null, roomId, deps, ...route };
}

function modeWords(ask: HistoryAsk): string {
  const c = ask.codex;
  if (c === undefined) return ask.permissionMode ?? '';
  return [
    c.sandbox,
    c.approval,
    ...(c.network ? ['with network'] : []),
    ...(c.extraRoots ? ['writes in extra folders'] : []),
    ...(c.reviewer === 'auto' ? ['approvals reviewed by a model'] : []),
    ...(c.projectCode === true ? ['the project’s own rules, hooks or MCP servers run outside the sandbox'] : []),
  ].join(', ');
}

/** What the person was shown in this call: runTool asks again just before it runs, in the same context. */
const shown = new WeakMap<ToolContext, string>();
const fingerprintOf = (id: string, j: Judged): string => JSON.stringify([id, j.ask, j.roomId, j.open.alsoJudged]);
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

export async function askHistoryResume(args: HistoryResumeArgs, ctx: ToolContext): Promise<ConfirmAsk> {
  const j = await judge(ctx, args);
  const fingerprint = fingerprintOf(args.id, j);
  shown.set(ctx, fingerprint);
  const cli = j.ask.cli === 'codex' ? 'Codex' : 'Claude';
  const lines = [
    `Title: ${clip(j.title, 200) || '(none)'}`,
    `Folder: ${j.ask.folder}`,
    `CLI: ${cli}`,
    `Permission mode: ${modeWords(j.ask)}${j.ask.codex ? ` (${codexModeName(j.ask.codex)})` : ''}${j.tightened ? ' (tightened: it last ran looser than this central may)' : ''}`,
    ...(j.ask.codex ? ['Your Codex allow rules still apply.'] : []),
    ...(j.recorded ? [] : ['Whether it was hands-off, a central, SSH or an AI popup: not recorded (it ran before AASC kept them).']),
    ...(j.ask.autoConfirmTrust === false ? ['AASC does not know this folder: the CLI asks you to trust it.'] : []),
  ];
  return {
    summary: `resume ${cli} session ${shortIdOf(args.id)} from History (${modeWords(j.ask)})`,
    detail: lines.join('\n'),
    targetSessionId: args.id,
    fingerprint,
  };
}

/** The route's refusals that mean more than its status. */
function refusalOf(res: InternalResponse<unknown>): ToolError | null {
  const code = isRecord(res.data) ? res.data.code : undefined;
  if (code === 'NO_CONVERSATION') return NO_CONVERSATION();
  if (code === 'CHANGED') return changedRefusal();
  if (code === 'REFUSED') return NOT_OPENED('one you may not open');
  return code === 'RUNNING' ? RUNNING() : null;
}

export async function runHistoryResume(args: HistoryResumeArgs, ctx: ToolContext): Promise<ToolResult> {
  if (!ctx.allowedByPerson()) throw changedRefusal();
  const j = await judge(ctx, args);
  // Judged again: what changed since it was shown (a turn the conversation wrote, a rename) was not allowed.
  if (fingerprintOf(args.id, j) !== shown.get(ctx)) throw changedRefusal();
  let already: string | null = null;
  const call = async (pin: CodexMode | null): Promise<InternalResponse<unknown>> => {
    const res = await j.open.call(pin);
    const refused = res.ok ? null : refusalOf(res);
    if (refused !== null) throw refused;
    if (isRecord(res.data) && res.data.alreadyRunning === true && typeof res.data.sessionId === 'string') {
      already = res.data.sessionId;
      return { ...res, data: { ok: true, terminalId: already } };
    }
    return res;
  };
  const { terminalId } = await openThroughRoute(ctx, { ...j.open, call }, j.deps);
  if (already !== null) {
    const card = ctx.sessions().find((s) => s.sessionId === already);
    if (card === undefined || !ctx.inScope(card)) throw RUNNING_OUTSIDE();
    return runningAnswer(ctx, args.id, already);
  }
  const filing = j.roomId === null ? null : await fileIntoRoom(ctx, terminalId, j.roomId);
  const room = filing === null ? '' : filing.filed ? ' Filed into its room.' : ` Room: ${filing.note ?? 'not filed'}.`;
  return {
    data: {
      sessionId: terminalId,
      terminalId,
      conversationId: args.id,
      stableId: stableIdOf({ sessionId: args.id }),
      newTerminal: true,
      own: false,
      permissionMode: j.ask.permissionMode,
      ...(j.ask.codex ? { codex: j.ask.codex } : {}),
      tightened: j.tightened,
      pinned: j.ask.pinned === true,
      ...(filing === null ? {} : { roomId: j.roomId, filed: filing.filed }),
    },
    summary: `Resumed it from History as ${shortIdOf(terminalId)}; its card takes the conversation’s id once the CLI has started.${room}`,
    activity: [{ summary: `resumed a session from History (${modeWords(j.ask)})`, targetSessionId: terminalId, detail: { sourceSessionId: args.id } }],
  };
}
