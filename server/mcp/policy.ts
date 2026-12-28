// policy.ts — who a central may steer: the rails every P2 write checks before it types into another session or
// hands it work. Reads never come here; scope alone decides what a central may read (scope.ts).
//
// `assertMaySteer` refuses in a fixed order, so a refusal says no more than it must:
//   NOT_IN_SCOPE  the session is outside the central's scope (first: nothing else is said about such a session)
//   INVALID       a session a central never steers: itself, another central, an ops shell, a subagent, a floating
//                 fork, an external card, an SSH session, one with no terminal, one that has ended
//   HANDS_OFF     the person marked it hands-off (`session.handsOff`)
//   HUMAN_ACTIVE  a person gave it input less than 60 s ago (its presence controller is not an `mcp:` client and its
//                 `lastInputAt` is that recent: a resize, a focus report or the terminal's own replies are not input,
//                 Ruling P4-23, so a browser showing a new card never restarts the minute), or the
//                 person stopped it with Esc and has not prompted it since (`userCancelledAt`, Ruling 47; the stamp
//                 a central's own Esc causes is not the person's: escHold.ts, `centralEscAt`)
//   DENIED        it is another global central's own worker, and the caller is a global central (Dec 2026)
//   BUSY          another global central is writing to it (globalHold.ts), or it holds a task a central gave it (the ledger's lock, which spans every central)
//
// The one exception to "never another central" (Ruling P4-8): a global central may hand a task down to a room or
// project central, into that central's own card (`assertMayHandOff`). INVALID for any other pair, or for a session that
// is not the child's live card on this Mac with a terminal; then the same HANDS_OFF, HUMAN_ACTIVE and BUSY rails.
//
// Two P3 rails reuse the same list: `assertMayEditCard` (a card write, Ruling P3-7: scope, the kinds without the
// terminal and ended checks, hands-off) and `assertMayRelaunch` (a resume or reconnect, P3-8: scope, the kinds, ended
// only, then hands-off, the person and the lock). So does P5's `assertMayEnd` (an interrupt, restart, kill or close,
// Ruling P5-8: scope, the kinds without the terminal and ended checks, then hands-off, the person and the lock; the
// context leaves the caller's own task out of the lock, since the person is asked).
//
// Every refusal is a `SteerRefusal`: a ToolError that also carries the refused session's id, for the activity
// log only. Its words never name the session or repeat anything the central sent.
//
// Pure: nothing here reads a store or the clock; the context hands in what it needs.

import type { Session } from '../../src/types/session.js';
import { stripLeadingRun } from './commandRules.js';
import { isEscHeld } from './escHold.js';
import { MAX_CHAIN_CENTRALS } from './handOffChain.js';
import { isLocalSession } from './scope.js';
import { ToolError, type CentralRecord, type ToolErrorCode } from './types.js';

/** How long after a person last drove a session no central may type into it. */
export const HUMAN_ACTIVE_MS = 60_000;

/** The most sessions one call may steer. */
export const MAX_FAN_OUT = 8;

/** What a central's own calls carry as their presence client id (`mcp:<centralId>`); anything else is a person. */
export const MCP_CLIENT_PREFIX = 'mcp:';

/** Who drove a session last (presenceManager's `getController`), as far as the policy needs it. */
export interface SessionController {
  clientId: string;
  lastActivityAt: number;
  /** When the driver last gave the session input (typed, sent a prompt, answered a request); absent: never. */
  lastInputAt?: number;
}

/** What the policy is told about the world, by the context of one call. */
export interface SteerContext {
  /** The central's one scope rule (ToolContext.inScope). */
  inScope(session: Session): boolean;
  /** Who drove the session last, or null when nobody has. */
  controller(sessionId: string): SessionController | null;
  /** Does the session hold a central's task (the ledger's lock)? */
  isLocked(sessionId: string): boolean;
  /** Is this terminal a session's ops shell (its blank "Commands Terminal")? */
  isOpsTerminal(terminalId: string): boolean;
  /**
   * When a central last pressed Esc in the session or its terminal (escHold.ts), or null. Left out: never, so any
   * cancel stamp on the session holds it.
   */
  centralEscAt?(sessionId: string, terminalId: string | null): number | null;
  /**
   * For a global caller: the other global central whose own worker the session is, or that holds it now
   * (globalHold.ts), by name. Left out, or null: none.
   */
  otherGlobal?(session: Session): { why: 'owner' | 'hold'; name: string } | null;
  /**
   * For a room caller: the live central of the sub-room of its room that lists the session (subRoomCentral.ts), which
   * owns typing there (Dec 14 2026). Left out, or null: none.
   */
  subRoomCentral?(session: Session): CentralRecord | null;
  /** The parent room of a room, or null when it is top-level (Dec 14 2026). Left out: every room is top-level. */
  parentRoomId?(roomId: string): string | null;
  /**
   * How many centrals stand in the hand-off chain that ends at this central, itself included (handOffChain.ts,
   * Dec 23 2026). Left out: 1, a chain of its own.
   */
  handOffDepth?(centralId: string): number;
  /** "Allow without asking" is on (freehand.ts): a plain session acts on other sessions under a central's rails. */
  freehand?: boolean;
  now(): number;
}

/** A refusal to steer a session. `sessionId` is for the activity log; it is never part of the words. */
export class SteerRefusal extends ToolError {
  readonly sessionId: string;

  constructor(code: ToolErrorCode, message: string, hint: string, sessionId: string) {
    super(code, message, hint);
    this.name = 'SteerRefusal';
    this.sessionId = sessionId;
  }
}

const PICK_ANOTHER = 'Pick another session (session_list shows them).';

/** Throws a `SteerRefusal` about `session`. */
const refuserFor =
  (session: Session) =>
  (code: ToolErrorCode, message: string, hint: string): never => {
    throw new SteerRefusal(code, message, hint, session.sessionId);
  };

/** What a central does to a session, for the words of a kind refusal. */
type Act = 'steers' | 'edits' | 'relaunches' | 'ends';

/**
 * Why a central never acts on this session, by its kind alone, in AASC's words; null when it may as far as its kind
 * goes: itself (its marker, or its own terminal), another central, an ops shell, a subagent, a floating popup, an
 * external card, an SSH card. Every rail asks this; a steer also asks `liveRefusal`.
 */
function kindRefusal(central: CentralRecord, s: Session, ctx: SteerContext, act: Act = 'steers'): { message: string; hint: string } | null {
  const marker = s.central;
  const plain = central.kind === 'self';
  const itsTerminal =
    (central.terminalId !== null && s.terminalId === central.terminalId) || (plain && !!s.terminalId && s.terminalId === central.scopeRef);
  if (marker?.centralId === central.centralId || itsTerminal) {
    return { message: `A ${plain ? 'session' : 'central'} never ${act} itself.`, hint: PICK_ANOTHER };
  }
  if (marker) {
    return {
      message: plain ? `That session is a central: a session never ${act} one.` : `That session is another central: a central never ${act} one.`,
      hint: PICK_ANOTHER,
    };
  }
  if (s.terminalId && ctx.isOpsTerminal(s.terminalId)) {
    return { message: 'That is a session’s command shell, not an agent.', hint: PICK_ANOTHER };
  }
  if (s.isSubagent) {
    const instead = act === 'steers' ? 'steer the session that runs it instead' : 'it belongs to the session that runs it';
    return { message: `That is a subagent: ${instead}.`, hint: PICK_ANOTHER };
  }
  if (s.isFloating) {
    return { message: 'That is a floating AI popup, not a session a central steers.', hint: PICK_ANOTHER };
  }
  if (s.isExternal) {
    return {
      message: 'AASC did not start that session (an external card): it has no terminal AASC types into.',
      hint: PICK_ANOTHER,
    };
  }
  if (!isLocalSession(s)) {
    return { message: 'That session runs on another machine (SSH): centrals steer sessions on this Mac only.', hint: PICK_ANOTHER };
  }
  return null;
}

/**
 * A `self` seat (Dec 10 2026) acting on its own session (another, in its reach, has a central's rails). The central rails don't fit it: "never
 * itself" is its whole point, the person who typed a moment ago is the one who asked it, and hands-off keeps *other*
 * agents off a card. What stays: a steer needs a live terminal and a session that has not ended, and the person's Esc
 * hold still waits for them.
 */
function assertSelfMay(central: CentralRecord, session: Session, ctx: SteerContext, steer: boolean): void {
  const refuse = refuserFor(session);
  if (central.terminalId === null || session.terminalId !== central.terminalId) {
    refuse('NOT_IN_SCOPE', 'A session’s own tools reach that session only.', 'Ask the person to use a central session for other sessions.');
  }
  if (!steer) return;
  const live = liveRefusal(session);
  if (live !== null) refuse('INVALID', live.message, live.hint);
  if (isEscHeld(session.userCancelledAt, ctx.centralEscAt?.(session.sessionId, session.terminalId ?? null) ?? null)) {
    refuse('HUMAN_ACTIVE', 'The person stopped this session with Esc; it waits for them.', 'Wait for the person to prompt it again.');
  }
}

/**
 * Ending or relaunching a session is a central's: a plain session has no tool for it, and is refused if one asks. Not
 * under "Allow without asking" (freehand.ts): the kinds and the person's rails then decide, as for a central.
 */
function assertNotPlainSession(central: CentralRecord, session: Session, ctx: SteerContext): void {
  if (central.kind !== 'self' || ctx.freehand === true) return;
  refuserFor(session)('DENIED', 'Only a central ends or relaunches a session.', 'Ask the person, or tell them to use a central session.');
}

/** What a steer asks beyond the kind: a terminal to type into, and a session that has not ended. */
function liveRefusal(s: Session): { message: string; hint: string } | null {
  if (!s.terminalId) {
    return { message: 'That session has no terminal to type into.', hint: `Ask the person to reconnect it, or pick another session.` };
  }
  if (s.status === 'ended') {
    return { message: 'That session has ended.', hint: PICK_ANOTHER };
  }
  return null;
}

/**
 * May `central` steer `session` now (type into it, hand it a task, queue work for it)? Returns when it may;
 * throws a `SteerRefusal` in the order the header gives when it may not.
 */
export function assertMaySteer(central: CentralRecord, session: Session, ctx: SteerContext): void {
  const refuse = refuserFor(session);
  if (!ctx.inScope(session)) {
    refuse('NOT_IN_SCOPE', 'That session is outside your scope.', 'Call session_list to see the sessions you can reach.');
  }
  // A plain session on its own card has its own rails; on another session, the ones a central has (Dec 15 2026).
  if (central.kind === 'self' && session.terminalId === central.terminalId) {
    assertSelfMay(central, session, ctx, true);
    return;
  }
  const kind = kindRefusal(central, session, ctx) ?? liveRefusal(session);
  if (kind !== null) refuse('INVALID', kind.message, kind.hint);
  assertNotSubRoomCentrals(session, ctx);
  assertPersonRails(session, ctx);
}

/**
 * A session in a sub-room with its own live room central is that central's to drive (Dec 14 2026): its parent room's
 * central hands the task down to it with task_delegate instead, whatever mcp.autoRouting says.
 */
function assertNotSubRoomCentrals(session: Session, ctx: SteerContext): void {
  const owner = ctx.subRoomCentral?.(session) ?? null;
  if (owner === null) return;
  refuserFor(session)(
    'DENIED',
    'That session is in a sub-room whose own room central drives it.',
    `Hand the task down to that central: task_delegate with to: "${owner.centralId}".`,
  );
}

/** How `assertMayEditCard` asks. */
export interface EditCardOptions {
  /**
   * The card is only read, as the source of a fork or a clone, and left as it is: hands-off (which keeps centrals off
   * a card) is not asked. Scope and the kinds still are.
   */
  asSource?: boolean;
}

/**
 * May `central` write `session`'s card (its title, remark, pin, mute, alert, colour, model, popup, sharing, room;
 * Ruling P3-7)? NOT_IN_SCOPE, then INVALID for the kinds a central never touches (its own card included), then
 * HANDS_OFF (not for `asSource`). Nothing is typed, so neither the 60 s rule, the Esc hold nor the lock is asked, and
 * an ended card, or one with no terminal, may be written.
 */
export function assertMayEditCard(
  central: CentralRecord,
  session: Session,
  ctx: SteerContext,
  opts: EditCardOptions = {},
): void {
  const refuse = refuserFor(session);
  if (!ctx.inScope(session)) {
    refuse('NOT_IN_SCOPE', 'That session is outside your scope.', 'Call session_list to see the sessions you can reach.');
  }
  // Its own card, or (under "Allow without asking") another's, which has the rails a central has.
  if (central.kind === 'self' && (ctx.freehand !== true || session.terminalId === central.terminalId)) {
    assertSelfMay(central, session, ctx, false);
    return;
  }
  const kind = kindRefusal(central, session, ctx, 'edits');
  if (kind !== null) refuse('INVALID', kind.message, kind.hint);
  if (opts.asSource === true) return;
  if (session.handsOff === true) refuse('HANDS_OFF', HANDS_OFF_WORDS, HANDS_OFF_HINT);
  if (ctx.otherGlobal?.(session)?.why === 'owner') refuse('DENIED', OTHERS_WORDS, OTHERS_HINT);
}

/** May `central` write what hangs on `session` (a note, an alert, its room's level)? Not another global's, for a global. */
export function assertMayTouch(central: CentralRecord, session: Session, ctx: SteerContext): void {
  if (central.kind !== 'global') return;
  const marker = session.central;
  const othersCard = marker?.kind === 'global' && marker.centralId !== central.centralId;
  if (othersCard || ctx.otherGlobal?.(session)?.why === 'owner') refuserFor(session)('DENIED', OTHERS_OR_CARD, OTHERS_HINT);
}

/**
 * May `central` relaunch `session` in place (a resume, a reconnect; Ruling P3-8)? NOT_IN_SCOPE, INVALID for the
 * kinds, INVALID while it still runs (only an ended card is relaunched), then hands-off, the 60 s rule (and the
 * person's Esc hold) and the lock, as a steer asks them.
 */
export function assertMayRelaunch(central: CentralRecord, session: Session, ctx: SteerContext): void {
  const refuse = refuserFor(session);
  if (!ctx.inScope(session)) {
    refuse('NOT_IN_SCOPE', 'That session is outside your scope.', 'Call session_list to see the sessions you can reach.');
  }
  assertNotPlainSession(central, session, ctx);
  const kind = kindRefusal(central, session, ctx, 'relaunches');
  if (kind !== null) refuse('INVALID', kind.message, kind.hint);
  if (session.status !== 'ended') {
    refuse('INVALID', 'That session is still running.', 'Steer it instead, or pick a session that has ended.');
  }
  assertPersonRails(session, ctx);
}

/**
 * May `central` end `session` (interrupt, restart, kill or close it; Ruling P5-8)? NOT_IN_SCOPE, INVALID for the kinds a
 * central never touches (itself and another central included), then hands-off, the 60 s rule (and the person's Esc
 * hold) and the lock, as a steer asks them. An ended card, or one with no terminal, may be ended (closed). The lock the
 * context hands in leaves out the caller's own task: the person is asked before any end.
 */
export function assertMayEnd(central: CentralRecord, session: Session, ctx: SteerContext): void {
  const refuse = refuserFor(session);
  if (!ctx.inScope(session)) {
    refuse('NOT_IN_SCOPE', 'That session is outside your scope.', 'Call session_list to see the sessions you can reach.');
  }
  assertNotPlainSession(central, session, ctx);
  const kind = kindRefusal(central, session, ctx, 'ends');
  if (kind !== null) refuse('INVALID', kind.message, kind.hint);
  assertPersonRails(session, ctx);
}

/** Why `session` is not `child`'s own card to hand a task to; null when it is. */
function cardRefusal(child: CentralRecord, s: Session): string | null {
  const isCard = s.central?.centralId === child.centralId || (child.terminalId !== null && s.terminalId === child.terminalId);
  if (!isCard) return 'A task is handed down into the central’s own session only.';
  if (!isLocalSession(s)) return 'That central runs on another machine (SSH): centrals hand work to this Mac only.';
  if (!s.terminalId) return 'That central has no terminal to type into.';
  if (s.status === 'ended') return 'That central has ended.';
  return null;
}

/**
 * May the `caller` central hand a task down to the `child` central, typed into `childSession` (the child's card)?
 * Only a global caller to a room or project child, into its live local card with a terminal (INVALID otherwise), and
 * no deeper than MAX_CHAIN_CENTRALS (INVALID); then hands-off, a person and the lock, as `assertMaySteer`. Scope is not asked: a global central's covers every session.
 */
export function assertMayHandOff(caller: CentralRecord, child: CentralRecord, childSession: Session, ctx: SteerContext): void {
  const refuse = refuserFor(childSession);
  // Dec 14 2026: a room central also hands down, to the central of one of its own room's sub-rooms.
  const parentToSub =
    caller.kind === 'room' &&
    child.kind === 'room' &&
    caller.scopeRef !== null &&
    child.scopeRef !== null &&
    ctx.parentRoomId?.(child.scopeRef) === caller.scopeRef;
  // Room and project centrals only (Dec 23 2026): never the Agenda session, which reads text anyone wrote.
  const globalDown = caller.kind === 'global' && (child.kind === 'room' || child.kind === 'project');
  if (!(globalDown || parentToSub) || caller.centralId === child.centralId) {
    refuse(
      'INVALID',
      'Only a global central hands a task down, to a room or project central; or a room central, to its sub-room’s central.',
      PICK_ANOTHER,
    );
  }
  const card = cardRefusal(child, childSession);
  if (card !== null) refuse('INVALID', card, 'Pick the room or project central’s own session (session_list shows them).');
  // Dec 23 2026: a chain of hand-offs stops at MAX_CHAIN_CENTRALS, however deep the sub-rooms nest.
  if ((ctx.handOffDepth?.(caller.centralId) ?? 1) + 1 > MAX_CHAIN_CENTRALS) {
    refuse(
      'INVALID',
      `Too many hand-offs in one chain: at most ${MAX_CHAIN_CENTRALS} centrals take part in one.`,
      'Do this part yourself, or open a session of your own for it (session_create).',
    );
  }
  assertPersonRails(childSession, ctx);
}

const HANDS_OFF_WORDS = 'That session is hands-off: centrals may read it, never type into it or give it work.';
const OTHERS_WORDS = 'That session is another global central’s own worker: you may read it, not act on it.';
const OTHERS_OR_CARD = 'That session is another global central, or one of its own workers: you may read it, not act on it.';
const OTHERS_HINT = 'Pick another session, open your own (session_create), or ask the person.';
const HANDS_OFF_HINT = 'Pick another session; only the person can take hands-off away.';

/**
 * How long ago a person (a driver that is not an `mcp:` client) last gave the session input; null when no person
 * ever has. Only input counts (`lastInputAt`): the baton's `lastActivityAt` also moves on a resize, a clear, a focus
 * report and the terminal's own replies (wsManager `holdsControl`, drives = false), which a browser sends whenever it
 * shows or re-fits a card, so counting them kept a central's fresh, untouched worker refused for good.
 */
function personInputAgo(driver: SessionController | null, now: number): number | null {
  if (driver === null || driver.clientId.startsWith(MCP_CLIENT_PREFIX)) return null;
  return typeof driver.lastInputAt === 'number' ? now - driver.lastInputAt : null;
}

/** HANDS_OFF, HUMAN_ACTIVE (60 s, then the person's Esc hold) and BUSY, in that order: what any steer asks last. */
function assertPersonRails(session: Session, ctx: SteerContext): void {
  const refuse = refuserFor(session);
  if (session.handsOff === true) refuse('HANDS_OFF', HANDS_OFF_WORDS, HANDS_OFF_HINT);
  const idle = personInputAgo(ctx.controller(session.sessionId), ctx.now());
  if (idle !== null && idle < HUMAN_ACTIVE_MS) {
    const seconds = Math.max(1, Math.ceil((HUMAN_ACTIVE_MS - idle) / 1_000));
    refuse(
      'HUMAN_ACTIVE',
      'A person drove that session less than a minute ago.',
      `Try again in ${seconds} s, or pick another session.`,
    );
  }
  const centralEsc = ctx.centralEscAt?.(session.sessionId, session.terminalId ?? null) ?? null;
  if (isEscHeld(session.userCancelledAt, centralEsc)) {
    refuse(
      'HUMAN_ACTIVE',
      'The person stopped that session with Esc; it waits for them.',
      'Pick another session; it is free again once the person prompts it.',
    );
  }
  const other = ctx.otherGlobal?.(session) ?? null;
  if (other?.why === 'owner') refuse('DENIED', OTHERS_WORDS, OTHERS_HINT);
  if (other !== null) {
    refuse('BUSY', `Another global central (${other.name}) is working in that session.`, 'Try again when its turn has ended, or pick another session.');
  }
  if (ctx.isLocked(session.sessionId)) {
    refuse(
      'BUSY',
      'That session is working on a task a central gave it.',
      'Wait for that task (task_wait), or pick another session.',
    );
  }
}

/** One call steers 1 to MAX_FAN_OUT sessions, each named once. INVALID otherwise; the targets are never repeated. */
export function assertFanOut(targets: readonly string[]): void {
  if (targets.length === 0) {
    throw new ToolError('INVALID', 'Name at least one session.', 'Pass session ids from session_list.');
  }
  if (targets.length > MAX_FAN_OUT) {
    throw new ToolError(
      'INVALID',
      `One call steers at most ${MAX_FAN_OUT} sessions.`,
      'Split the work over several calls.',
    );
  }
  if (new Set(targets.map((t) => t.trim())).size !== targets.length) {
    throw new ToolError('INVALID', 'The same session is named more than once.', 'Name each session once.');
  }
}

/** The bytes POST /sessions/:id/prompt strips before it types (promptRouter.ts `cleanPromptText`). */
// eslint-disable-next-line no-control-regex
const STRIPPED_BYTES = /[\x00-\x08\x0B-\x1F\x7F-\x9F]/g;

/**
 * Refuses text that the CLI would run as a shell command: it starts with `!` once what the prompt route strips
 * (control bytes) and leading whitespace are gone. A `!` anywhere else is plain text.
 */
export function assertNotShellLine(text: string): void {
  if (stripLeadingRun(text.replace(STRIPPED_BYTES, '')).startsWith('!')) {
    throw new ToolError(
      'INVALID',
      'Text that starts with ! runs as a shell command in the CLI; a central never sends one.',
      'Say in words what the session should do; it runs commands under its own permission prompts.',
    );
  }
}
