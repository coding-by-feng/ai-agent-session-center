// selfAsk.ts — what the person is asked before a plain session (a `self` seat) types into another session, hands it a
// task or opens one (Dec 15 2026). A central does these without a card; a plain session's agent reads whatever its work
// puts in front of it, so each one is the person's to allow (Dec 16 2026: or to allow for good, per session and
// action, with Always allow; runTool.ts honours the grant after these rails ran). runTool.ts's gate calls `selfAsk` first, opens the card,
// and calls it again after the allow (`stillAsAsked`): scope and the rails run both times.
//
// Every target must pass, or nothing is asked and nothing is sent: the person allows one call, as the card words it.

import { sessionDisplayTitle } from '../../src/lib/sessionDisplayTitle.js';
import type { Session } from '../../src/types/session.js';
import { CONFIRM_DETAIL_MAX, CONFIRM_SUMMARY_MAX, confirmDetailOf } from './confirm.js';
import { assertLaunchFolder, assertWorkerCodex, assertWorkerMode, type CodexAsk, type OpenWorkerDeps } from './openWorker.js';
import { assertNotShellLine } from './policy.js';
import type { ConfirmAsk, ToolContext } from './registry.js';
import { oneLine, refOf } from './tools/define.js';
import { assertNotSlashCommand } from './tools/promptSend.js';
import { askedRoomOf, fromProfile, roomLabel } from './tools/sessionCreate.js';
import { checkSteerable, resolveTargets, sessionRefs } from './tools/steer.js';
import { ToolError } from './types.js';
import { openWorkerDepsFor } from './workerDeps.js';

/** The most sessions one card names: more would not fit its one line. */
const MAX_SELF_TARGETS = 4;
const TITLE_SHOWN = 20;

const invalid = (message: string, hint: string): ToolError => new ToolError('INVALID', message, hint);

/** A run of blank lines, or of spaces, long enough to push what follows out of the card's box. */
const LONG_GAP = /(?:\n[^\S\n]*){6,}|[^\S\n]{80,}/;

/**
 * The card's detail, or INVALID when the card could not show it as it is: too long, with hidden characters, with
 * something shaped like a token (blanked on a card), or with a gap that hides what comes after. The person allows the
 * words they see, so those are the words that are used.
 */
function shown(detail: string): string {
  const plainText = detail.replace(/\r\n/g, '\n');
  if (plainText.length > CONFIRM_DETAIL_MAX) {
    throw invalid(
      `The person must see all of it to allow it, and the card holds ${CONFIRM_DETAIL_MAX} characters.`,
      'Put the long part in a file and name the file, or queue it with queue_add_item.',
    );
  }
  if ((plainText.trim() !== '' && confirmDetailOf(plainText) !== plainText) || LONG_GAP.test(plainText)) {
    throw invalid(
      'The card cannot show that text as it is: it holds hidden characters, something shaped like a token, or a long blank gap.',
      'Take those out and ask again.',
    );
  }
  return detail;
}

/** One line of the card, or INVALID: a line break would let a value pass for another line. */
function line(label: string, value: string): string {
  if (/[\r\n\u2028\u2029]/.test(value)) throw invalid(`The ${label.toLowerCase()} is one line.`, 'Take the line breaks out.');
  return `${label}: ${value}`;
}

/** The card's summary, whole: it names what is done before the sessions, and is refused rather than cut. */
function whole(summary: string): string {
  if (summary.length > CONFIRM_SUMMARY_MAX) throw invalid('That names more than one card can show.', 'Name fewer sessions in one call.');
  return summary;
}

/** The sessions the call names; INVALID for "auto", which is a central's. */
function namedRefs(to: string | readonly string[]): string[] {
  const refs = [...sessionRefs(to)];
  if (refs.some((r) => r.trim().toLowerCase() === 'auto')) {
    throw invalid('A session names the sessions it hands work to: "auto" is for centrals.', 'Pass session ids from session_list.');
  }
  return refs;
}

const isItself = (ctx: ToolContext, s: Session | null): boolean => s !== null && s.terminalId === ctx.central.scopeRef;
const itself = (): ToolError => invalid('That is this session itself.', 'Use queue_add_item to queue a prompt for yourself.');

/**
 * What stays of the card's checks when no card is shown ("Allow without asking", freehand.ts): the call names its
 * sessions, and none is the caller. The tool's own rails judge each one as it runs.
 */
export function assertNamedTargets(tool: string, args: Args, ctx: ToolContext): void {
  if (tool === 'session_create') return;
  const targets = resolveTargets(ctx, namedRefs(to(args.to)));
  if (targets.some((t) => isItself(ctx, t.session))) throw itself();
}

/** The sessions the call names, each one the seat may drive now and none of them its own. */
function targetsOf(ctx: ToolContext, to: string | readonly string[]): Session[] {
  const refs = namedRefs(to);
  if (refs.length > MAX_SELF_TARGETS) {
    throw invalid(`One call from a session names at most ${MAX_SELF_TARGETS} others.`, 'Split it over several calls.');
  }
  return resolveTargets(ctx, refs).map((target) => {
    if (isItself(ctx, target.session)) throw itself();
    const checked = checkSteerable(ctx, target);
    if (checked.refusal !== null) throw checked.refusal;
    return checked.session;
  });
}

/** The card for a call that types `text` into sessions: `doing` is `type a prompt into` or `hand a task to`. */
function typingAsk(ctx: ToolContext, to: string | readonly string[], doing: string, text: string, extra = ''): ConfirmAsk {
  const sessions = targetsOf(ctx, to);
  const ref = refOf(ctx);
  const lone = sessions.length === 1;
  // One target is named on the card itself; several have only this line.
  const names = sessions.map((s) => (lone ? ref(s.sessionId) : `“${oneLine(sessionDisplayTitle(s), TITLE_SHOWN)}” (${ref(s.sessionId)})`));
  return {
    summary: whole(lone ? `${doing} session ${names[0]}${extra}` : `${doing} ${sessions.length} sessions${extra}: ${names.join(', ')}`),
    detail: shown(text),
    targetSessionId: lone ? sessions[0].sessionId : null,
    fingerprint: sessions.map((s) => s.terminalId ?? s.sessionId).join(' '),
  };
}

type Args = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const to = (v: unknown): string | readonly string[] => (Array.isArray(v) ? v.map(text) : text(v));

function promptAsk(args: Args, ctx: ToolContext): ConfirmAsk {
  const prompt = text(args.text);
  assertNotShellLine(prompt);
  assertNotSlashCommand(prompt);
  const images = Array.isArray(args.imageIds) && args.imageIds.length > 0 ? `, with ${args.imageIds.length} attached image(s)` : '';
  const stops = args.mode === 'interrupt' ? ', stopping what it is doing first' : '';
  return typingAsk(ctx, to(args.to), 'type a prompt into', prompt, `${images}${stops}`);
}

function taskAsk(args: Args, ctx: ToolContext): ConfirmAsk {
  const task = text(args.task);
  if (task.trim() === '') throw invalid('A task needs some text.', 'Say what the session should do.');
  assertNotShellLine(task);
  const format = text(args.answerFormat);
  return typingAsk(ctx, to(args.to), 'hand a task to', format === '' ? task : `${task}\n\nAnswer format: ${format}`);
}

/** What the new session may do, as the card says it: the mode it really opens in, never only what was asked. */
async function permissionsOf(args: Args, ctx: ToolContext, folder: string, deps: OpenWorkerDeps): Promise<string> {
  if (args.agent !== 'codex') {
    return assertWorkerMode(ctx, typeof args.permissionMode === 'string' ? args.permissionMode : undefined, deps);
  }
  const { sandbox, approval, network } = args as CodexAsk;
  const mode = await assertWorkerCodex(ctx, { sandbox, approval, network }, folder, deps);
  return [
    `sandbox ${mode.sandbox}`,
    `approval ${mode.approval}`,
    `network ${mode.network ? 'on' : 'off'}`,
    ...(mode.extraRoots ? ['may write outside its folder'] : []),
    ...(mode.projectCode === true ? ['runs the folder’s own Codex code'] : []),
  ].join(', ');
}

/** The card for a new session: every choice it opens with, those copied from the folder's newest session included. */
async function createAsk(args: Args, ctx: ToolContext): Promise<ConfirmAsk> {
  const deps = openWorkerDepsFor(ctx);
  const folder = await assertLaunchFolder(ctx, text(args.folder), deps);
  const cli = args.agent === 'codex' ? 'codex' : 'claude';
  const task = text(args.firstTask);
  if (task !== '') assertNotShellLine(task);
  const permissions = await permissionsOf(args, ctx, folder, deps);
  const asked = { model: text(args.model), effort: text(args.effort), room: text(args.room) };
  const roomId = askedRoomOf(ctx, asked.room === '' ? undefined : asked.room);
  const settings = await fromProfile(ctx, text(args.folder), deps.home, cli, {
    ...(asked.model === '' ? {} : { model: asked.model }),
    ...(asked.effort === '' ? {} : { effort: asked.effort }),
    ...(roomId === undefined ? {} : { roomId }),
  });
  const room = roomLabel(ctx.rooms(), settings.roomId);
  const detail = [
    line('Folder', folder),
    line('Permissions', permissions),
    ...(settings.model === undefined ? [] : [line('Model', settings.model)]),
    ...(settings.effort === undefined ? [] : [line('Effort', settings.effort)]),
    ...(room === null ? [] : [line('Room', room)]),
    ...(args.pinned === true ? ['Pinned: AASC brings it back after a restart'] : []),
    ...(typeof args.title === 'string' ? [line('Title', args.title)] : []),
    ...(typeof args.remark === 'string' ? [line('Remark', args.remark)] : []),
    ...(task === '' ? [] : ['', 'First task:', task]),
  ].join('\n');
  return {
    summary: `open a new ${cli === 'codex' ? 'Codex' : 'Claude'} session${task === '' ? '' : ' and give it a first task'}`,
    detail: shown(detail),
    targetSessionId: null,
    fingerprint: `${cli} ${settings.roomId ?? ''} ${detail}`,
  };
}

/** The card for this call by a plain session; throws the refusal when it may not be made at all. Fails closed. */
export function selfAsk(tool: string, args: Args, ctx: ToolContext): ConfirmAsk | Promise<ConfirmAsk> {
  switch (tool) {
    case 'prompt_send':
      return promptAsk(args, ctx);
    case 'task_delegate':
      return taskAsk(args, ctx);
    case 'session_create':
      return createAsk(args, ctx);
    default:
      throw new ToolError('UNAVAILABLE', 'That tool cannot ask the person in this build.', 'Tell the person.');
  }
}
