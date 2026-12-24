// promptSubmit.ts — the Mac types a prompt into an agent terminal and makes sure the CLI took it (AASC-42).
//
// A phone used to type its prompt over POST /terminals/:id/write: the text, then a
// lone Enter a second later, and nothing after that. When Claude Code swallowed the
// Enter (it takes a pasted image path in slowly, and an Enter that lands too early
// is lost) the prompt sat typed but unsent, and a phone that locked right after
// sending never knew. The desktop queue already handles this by pressing Enter again
// until a hook acknowledges the prompt (src/lib/submitConfirm.ts); this is the same
// logic on the Mac, so it no longer depends on a browser window staying open.
//
// The rules are the queue's, taken from the same module so they can't drift:
//   - the text, then a STANDALONE "\r" after 1 s (with images 2.5 s, +0.3 s each after the first: submitDelayFor): a single
//     `text + "\r"` write reads as a paste and the Enter lands as a newline;
//   - Enter again at 3 / 8 / 15 / 30 / 60 s after the first Enter, only while the
//     session sits waiting/idle (an Enter in an empty input box is a no-op);
//   - stop at once when it is no longer safe: a dialog opened (an Enter would pick
//     an option), the session ended or lost its terminal, the user cancelled after
//     the send, or another device took the session over;
//   - never confirm a slash command (`/model` opens a picker an Enter would answer);
//   - give up 15 s after the last retry.
// On top of the queue's rules, the Mac checks before EVERY keystroke it writes (the
// text, the first Enter, each repeat) that the session still runs in that terminal,
// shows no dialog, still has its agent in the foreground (a crashed agent sends no
// SessionEnd, and an Enter would reach the shell), and that the requesting device
// may still drive it: seconds pass between the route's checks and the last Enter.
// Unlike the browser, the Mac sees which hook arrived: the acknowledgement is the
// UserPromptSubmit hook for that terminal (or the session going busy from waiting),
// never just any hook, so an idle notification can't pass for a submitted prompt.
// Sent while the agent is busy, only its UserPromptSubmit counts: the running turn's
// hooks are not about it. It presses nothing until the session is waiting again.
//
// It also LOOKS at the terminal (Dec 24 2026, promptScreenGuard.ts), for the CLIs whose screen AASC can read. A repeated
// Enter used to go by the clock alone, and after an account switch it picked an answer in a question no hook reports:
// five sessions closed. So:
//   - nothing is typed, and no Enter pressed, while a question, menu or panel covers the input box;
//   - Enter is pressed again only while the prompt's own text is still in the box, a slash command's too;
//   - a box that emptied after the Enter, and stays empty, means the CLI took it: it holds a prompt while its Stop hooks
//     run, and queues one while it works, long before (or without) a UserPromptSubmit;
//   - words this Mac typed earlier, or the session's last prompt (Claude puts it back when Esc comes before its first
//     word), are cleared first, or two prompts would go as one. Anyone else's words are left as they are.
// A CLI without a reader keeps the schedule above.
//
// An agent opened over SSH or inside tmux runs behind that program (agentPlace.ts): the screen says whether it is still
// there before anything is typed, and a shell waiting for a command gets nothing.
//
// `enter: false` (the queue with Auto-Enter off) only types: the person reads it and presses Enter.
//
// A slash command the CLI does not have is the exception that IS noticed (Nov 19 2026): Claude Code
// answers `Unknown command: /name`, fires no hook and empties the input box, so the words typed
// after the name are gone while the phone was told "Sent". The Mac listens to the terminal's output
// for UNKNOWN_COMMAND_WAIT_MS after such an Enter and ends the send as `unknown-command`, which the
// phone turns into "your message is back in the box".
//
// One prompt at a time per terminal, and at most one waiting behind it: the next one
// types only once the one before is confirmed (or typed nothing, or was a slash
// command and its first hook arrived), never onto text it may have left unsent.
//
// `interrupt` presses Esc first and waits (at most 10 s) for the turn to stop.
// No CLI fires a hook for an Esc: sessionStore ends the turn once the transcript
// records it and stamps `userCancelledAt`, which is why only a cancel stamped
// after this prompt's own Enter counts as the user taking over, and for an
// interrupt only once INTERRUPT_CANCEL_GRACE_MS have passed.

import { EVENT_TYPES, SESSION_STATUS } from './constants.js';
import log from './logger.js';
import type { HookSignal } from './hookSignals.js';
import {
  SUBMIT_RETRY_AFTER_MS, SUBMIT_GIVE_UP_GRACE_MS, mayConfirmSubmit, retriesElapsed, submitRetryDecision,
} from '../src/lib/submitConfirm.js';
import { SUBMIT_ENTER_DELAY_MS, IMAGE_SUBMIT_ENTER_DELAY_MS, LONG_PASTE_CHARS, submitDelayFor } from '../src/lib/terminalSend.js';
import { stripAnsi } from '../src/lib/ansi.js';
import type { PromptOnScreen, TypedPrompt } from './promptOnScreen.js';
import { createScreenGuard, type End } from './promptScreenGuard.js';

export { SUBMIT_RETRY_AFTER_MS, SUBMIT_GIVE_UP_GRACE_MS, SUBMIT_ENTER_DELAY_MS, IMAGE_SUBMIT_ENTER_DELAY_MS };

/** The longest an interrupt waits for the turn to stop before it types anyway. */
export const INTERRUPT_WAIT_MS = 10_000;

/**
 * After an interrupt, cancel stamps this long after the prompt's Enter still belong
 * to the turn its Esc stopped: the transcript is read 150 and 600 ms after that
 * turn's Stop, and the read itself is slower on a busy Mac, so the stamp can land
 * after the Enter (Stop + 1 s). The first repeated Enter is due at 3 s.
 */
export const INTERRUPT_CANCEL_GRACE_MS = 5_000;

/**
 * The longest a prompt waits for the one before it on the same terminal. Longer than
 * that one's slowest ordinary path (an interrupt's wait, the image pause and every
 * retry), so it fires only when the one before is parked behind a long turn.
 */
export const PREVIOUS_PROMPT_WAIT_MS = 90_000;
/** How long an agent behind ssh or tmux may take to show itself, and how often the Mac looks for it. */
export const BEHIND_WAIT_MS = 3_000;
const BEHIND_LOOK_MS = 500;

/** After a slash command (never confirmed), the next prompt waits for a hook or this long. */
export const SLASH_SETTLE_MS = 3_000;

/**
 * How long the Mac listens, after a slash command's Enter, for the CLI saying it has no such command.
 * Claude Code 2.1.328 printed it 0.4 s after the Enter on a loaded Mac (probed Nov 19 2026). Shorter than
 * SLASH_SETTLE_MS, so the next prompt is held no longer than before.
 */
export const UNKNOWN_COMMAND_WAIT_MS = 1_500;

/**
 * A long prompt (over LONG_PASTE_CHARS) waits, after its length's pause, until the terminal has printed nothing for
 * this long: the CLI redraws its input box as it takes each paste in (Dec 18 2026, a 13.8k-character prompt lost
 * ~900 characters to an early Enter). Never longer than PASTE_SETTLE_MAX_MS after the text, for a CLI that keeps
 * printing (a turn underway).
 */
export const PASTE_QUIET_MS = 500;
export const PASTE_SETTLE_MAX_MS = 8_000;

/** Raw output kept while listening: the refusal is two short lines, a redraw around them a few hundred bytes. */
const UNKNOWN_WATCH_MAX_CHARS = 16 * 1024;

/**
 * What the CLI's refusal of `text`'s command reads as once colours and spacing are gone (a TUI may draw a
 * space as a cursor move), or null when `text` names no command. Claude Code: `Unknown command: /name`.
 */
export function unknownCommandNeedle(text: string): string | null {
  const name = /^\s*\/(\S+)/.exec(text)?.[1];
  return name ? `unknowncommand:/${name.toLowerCase()}` : null;
}

/** How often a prompt parked behind a running turn looks at the session's status. */
export const BUSY_PARK_CHECK_MS = 5_000;

/** The longest a prompt sent to a busy session waits for that turn to end. */
export const BUSY_PARK_MAX_MS = 15 * 60_000;

/** How long a request key is remembered: a repeat inside this window never sends twice. */
export const PROMPT_KEY_TTL_MS = 5 * 60_000;

/** Request keys kept at most; the oldest go first. */
export const PROMPT_KEY_MAX = 1_000;

const ESC = '\x1b';
const ENTER = '\r';

/** Statuses in which an extra Enter can only submit what is in the input box. */
const RETRYABLE_STATUSES: ReadonlySet<string> = new Set([SESSION_STATUS.WAITING, SESSION_STATUS.IDLE]);
/** The CLI took a prompt and is working on it. */
const BUSY_STATUSES: ReadonlySet<string> = new Set([SESSION_STATUS.PROMPTING, SESSION_STATUS.WORKING]);
/** Statuses in which typing reaches the input box (a busy CLI queues it); anything else could answer a dialog. */
const TYPABLE_STATUSES: ReadonlySet<string> = new Set([...RETRYABLE_STATUSES, ...BUSY_STATUSES]);
/** The agent waits for an answer: typing would give one. */
const DIALOG_STATUSES: ReadonlySet<string> = new Set([SESSION_STATUS.APPROVAL, SESSION_STATUS.INPUT]);
/** Something an Esc stops: a running turn, or a dialog it declines. */
const INTERRUPTIBLE_STATUSES: ReadonlySet<string> = new Set([
  SESSION_STATUS.PROMPTING, SESSION_STATUS.WORKING, SESSION_STATUS.APPROVAL, SESSION_STATUS.INPUT,
]);
/** Statuses that end an interrupt's wait: the turn is over, one way or another. */
const TURN_OVER_STATUSES: ReadonlySet<string> = new Set([SESSION_STATUS.WAITING, SESSION_STATUS.IDLE, SESSION_STATUS.ENDED]);
const TURN_OVER_EVENTS: ReadonlySet<string> = new Set([EVENT_TYPES.STOP, EVENT_TYPES.AGENT_TURN_COMPLETE, EVENT_TYPES.SESSION_END]);

export type PromptMode = 'now' | 'interrupt';

/**
 * How a send ended:
 * - submitted    the CLI acknowledged it (its UserPromptSubmit, or the session going busy
 *                from waiting; a prompt sent to a busy session needs its UserPromptSubmit)
 * - unconfirmed  sent once and deliberately not confirmed (a slash command)
 * - unknown-command  a slash command the CLI answered it does not have: nothing ran, the input
 *                box is empty again and the words after the name are gone
 * - stopped      no longer safe to type or press Enter (a dialog, a cancel, the agent gone,
 *                another driver, or the prompt before it left text in the input box)
 * - gave-up      every retry was pressed and nothing acknowledged it
 * - failed       the terminal is gone: a write did not reach it
 */
export type PromptOutcome = 'submitted' | 'unconfirmed' | 'unknown-command' | 'stopped' | 'gave-up' | 'failed';

/**
 * Why a prompt was not taken, when the terminal says so:
 * - question   a question, menu or panel is open there
 * - in-box     its text is still in the input box
 * - not-shown  its text never showed up in the input box
 * - no-agent   the agent behind ssh or tmux isn't there: a shell is waiting for a command
 */
export type PromptProblem = 'question' | 'in-box' | 'not-shown' | 'no-agent';

/** How a send ended, and whether any of its text reached the terminal. */
export interface PromptResult {
  outcome: PromptOutcome;
  /** False when it ended before typing: sending it again can't double it up. */
  typed: boolean;
  why?: PromptProblem;
}

/** One look at a terminal: what it shows of a prompt. */
export type ScreenLook = (prompt: TypedPrompt) => PromptOnScreen;

/** What the submitter reads of the session a prompt is for. */
export interface PromptSessionView {
  sessionId: string;
  terminalId?: string | null;
  status: string;
  userCancelledAt?: number | null;
  /** The last prompt the CLI reported. */
  currentPrompt?: string | null;
}

export interface PromptSubmitDeps {
  /** Write to the terminal's PTY; false when the terminal is gone. */
  write(terminalId: string, data: string): boolean;
  /** The session by id, following re-keys (term-* → the CLI's id), or null. */
  getSession(sessionId: string): PromptSessionView | null;
  /** Is the agent itself the terminal's foreground program (not the shell underneath)? */
  isAgentForeground(terminalId: string): boolean;
  /** Hear every hook processed for the terminal's session (hookSignals.onTerminalHook). */
  onTerminalHook(terminalId: string, listener: (signal: HookSignal) => void): () => void;
  /**
   * Hear the terminal's live output from now on; returns the unsubscribe (sshManager.tapTerminalOutput).
   * Without it a slash command is never checked for the CLI's "unknown command" answer.
   */
  tapOutput?(terminalId: string, tap: (chunk: string) => void): () => void;
  /**
   * The terminal's screen now, to be asked what it shows of a prompt (promptOnScreen.ts); null for a CLI whose screen
   * AASC can't read. Without it, Enters go by the clock alone.
   */
  look?(terminalId: string): Promise<ScreenLook | null>;
  /** Empty the agent's input box; false when it still holds text (inputBoxCapture.clearInputBox). */
  clearInput?(terminalId: string): Promise<boolean>;
  /** Has a hook ever come from this terminal? One that never sent any says nothing by staying quiet. Yes when absent. */
  terminalHeard?(terminalId: string): boolean;
  /** Is a program in front of the terminal that shows another one (ssh, tmux; agentPlace.ts)? Never when absent. */
  isCarried?(terminalId: string): boolean;
  /** What such a terminal shows: its agent, a shell waiting for a command, or neither. */
  seeBehind?(terminalId: string): Promise<'agent' | 'shell' | 'unclear'>;
}

export interface PromptRequest {
  /** The session the route checked; the prompt is dropped if it moves to another terminal. */
  sessionId: string;
  terminalId: string;
  text: string;
  /** Absolute paths of uploaded images, typed under the text as the queue does. */
  imagePaths?: readonly string[];
  mode: PromptMode;
  /** False: only type it, for the person to read and send. It ends `unconfirmed`. */
  enter?: boolean;
  /**
   * May its agent run behind ssh or tmux? `seen`: only while the screen shows it (a phone, which must never reach a
   * shell). `likely`: also when the screen can't tell, but never at a shell prompt. Absent: only in front.
   */
  behind?: 'seen' | 'likely';
  /** May the requesting device still drive the session? Checked before every keystroke. */
  mayDrive?: (sessionId: string) => boolean;
}

export interface PromptSubmitter {
  /** Is there room for one more prompt on this terminal (none waiting behind the one in progress)? */
  hasRoom(terminalId: string): boolean;
  submit(req: PromptRequest): Promise<PromptResult>;
  /**
   * Is something in the way of a prompt there right now: a question on the screen, or a shell where the agent was? Types
   * nothing. The queue asks before it shows an item as being sent. Null too while another prompt is under way: this one
   * would wait for it.
   */
  inTheWay(req: Pick<PromptRequest, 'terminalId' | 'behind'>): Promise<PromptProblem | null>;
  /**
   * An `interrupt` prompt's Esc, alone: pressed only while the session still runs in that terminal, mid-turn or at
   * a dialog (which it declines), with its agent in front; then waits, at most INTERRUPT_WAIT_MS, for the turn to
   * stop. Types nothing else. Resolves true when it pressed Esc. (A central cancelling its own task: server/mcp.)
   * `beforeEsc` runs just before the Esc is written, and only then (the interrupt route notes a central's Esc there).
   */
  interrupt(target: { sessionId: string; terminalId: string; beforeEsc?: () => void }): Promise<boolean>;
}

/** What a send has done so far: read after it ends, however it ends. */
interface Progress {
  typed: boolean;
  /** Time already spent, after a slash command's Enter, listening for the CLI's refusal. */
  settledMs: number;
  /** A hook arrived while listening: the wait for the command's first hook is over. */
  hookSeen: boolean;
}

/** A prompt's place in its terminal's line: `done` settles once the next one may go. */
interface Slot {
  done: Promise<PromptResult>;
  release: (result: PromptResult) => void;
}

function newSlot(): Slot {
  let release: (result: PromptResult) => void = () => {};
  const done = new Promise<PromptResult>((resolve) => { release = resolve; });
  return { done, release };
}

/** The prompt in progress, and at most one waiting behind it. */
const MAX_PER_TERMINAL = 2;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** `promise`'s value, or null once `ms` pass first. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function createPromptSubmitter(deps: PromptSubmitDeps): PromptSubmitter {
  /** Each terminal's line of prompts: the one in progress first. */
  const lines = new Map<string, Slot[]>();

  /** The prompt's session, while it still runs in the prompt's terminal. */
  function current(req: PromptRequest): PromptSessionView | null {
    const session = deps.getSession(req.sessionId);
    return session && session.terminalId === req.terminalId ? session : null;
  }

  /** May the requesting device still drive it, and is its agent still in front (or behind ssh or tmux, when it may be)? */
  function stillOurs(req: PromptRequest, session: PromptSessionView): boolean {
    const there = deps.isAgentForeground(req.terminalId) || (!!req.behind && deps.isCarried?.(req.terminalId) === true);
    return there && (!req.mayDrive || req.mayDrive(session.sessionId));
  }

  /** Behind ssh or tmux only the screen says whether the agent is still there: a shell would run the text. */
  async function agentGone({ terminalId, behind }: Pick<PromptRequest, 'terminalId' | 'behind'>): Promise<boolean> {
    const from = Date.now();
    while (behind && !deps.isAgentForeground(terminalId)) {
      const seen = (await deps.seeBehind?.(terminalId)) ?? 'unclear';
      if (seen === 'shell') return true;
      if (seen === 'agent' || behind === 'likely') return false;
      // It may be drawing its box.
      if (Date.now() - from >= BEHIND_WAIT_MS) return true;
      await sleep(BEHIND_LOOK_MS);
    }
    return false;
  }

  /** Is a keystroke now safe: the session in its terminal, no dialog open, the agent in front, ours to drive? */
  function mayType(req: PromptRequest): boolean {
    const session = current(req);
    return !!session && TYPABLE_STATUSES.has(session.status) && stillOurs(req, session);
  }

  const screen = createScreenGuard({
    write: deps.write, look: deps.look, clearInput: deps.clearInput, onTerminalHook: deps.onTerminalHook, terminalHeard: deps.terminalHeard,
    current, stillOurs, mayType,
    cancelGraceMs: INTERRUPT_CANCEL_GRACE_MS,
  });

  /** Resolves on the terminal's next hook, or after `ms`. */
  function nextHookOr(terminalId: string, ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        off();
        resolve();
      };
      const off = deps.onTerminalHook(terminalId, finish);
      const timer = setTimeout(finish, ms);
    });
  }

  /** Press Esc and wait for the turn to stop, at most INTERRUPT_WAIT_MS. Nothing running: no Esc (false). */
  function interrupt(req: PromptRequest, beforeEsc?: () => void): Promise<boolean> {
    const { terminalId } = req;
    const session = current(req);
    if (!session || !INTERRUPTIBLE_STATUSES.has(session.status) || !stillOurs(req, session)) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (): void => {
        clearTimeout(timer);
        off();
        resolve(true);
      };
      const off = deps.onTerminalHook(terminalId, (signal) => {
        if (TURN_OVER_EVENTS.has(signal.event) || TURN_OVER_STATUSES.has(signal.status)) finish();
      });
      timer = setTimeout(() => {
        log.info('prompt', `Interrupt of ${terminalId.slice(0, 12)}: no Stop within ${INTERRUPT_WAIT_MS} ms`);
        finish();
      }, INTERRUPT_WAIT_MS);
      // A failed Esc means the terminal is gone: nothing was pressed (a central Esc note left for a gone terminal is moot).
      beforeEsc?.();
      if (!deps.write(terminalId, ESC)) {
        clearTimeout(timer);
        off();
        resolve(false);
      }
    });
  }

  /**
   * Press Enter again until the prompt is acknowledged, or it is no longer safe: by the clock alone, for a CLI whose
   * screen AASC can't read (screen.confirm does it for the others).
   *
   * Sent while the agent was busy, the CLI queues the prompt, and the running
   * turn's own hooks (and its busy status) say nothing about it: only its
   * UserPromptSubmit confirms it. It is parked meanwhile, pressing nothing, and
   * the retries start over once the session is waiting again.
   */
  function confirm(req: PromptRequest, enterAt: number): Promise<PromptOutcome> {
    const { terminalId } = req;
    const interruptGrace = req.mode === 'interrupt' ? INTERRUPT_CANCEL_GRACE_MS : 0;
    return new Promise<PromptOutcome>((resolve) => {
      const atEnter = current(req);
      let parked = !!atEnter && BUSY_STATUSES.has(atEnter.status);
      const parkedAt = Date.now();
      // Retries count from the Enter, or from when a parked prompt's turn ended.
      let clockFrom = enterAt;
      let cancelFloor = enterAt + interruptGrace;
      let attempts = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      const done = (outcome: PromptOutcome): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        off();
        resolve(outcome);
      };
      // A timer callback: an exception here would be uncaught and leave the listener behind.
      const guarded = (fn: () => void) => (): void => {
        try {
          fn();
        } catch (err: unknown) {
          log.error('prompt', `Enter retry for ${terminalId.slice(0, 12)} failed: ${err instanceof Error ? err.message : String(err)}`);
          done('failed');
        }
      };

      const schedule = (): void => {
        const after = SUBMIT_RETRY_AFTER_MS[attempts]
          ?? SUBMIT_RETRY_AFTER_MS[SUBMIT_RETRY_AFTER_MS.length - 1] + SUBMIT_GIVE_UP_GRACE_MS;
        timer = setTimeout(guarded(step), Math.max(0, clockFrom + after - Date.now()));
      };
      const unpark = (): void => {
        parked = false;
        clearTimeout(timer);
        clockFrom = Date.now();
        // The Stop that ended the turn may be the interrupt's own, stamped as a cancel.
        if (interruptGrace) cancelFloor = clockFrom + interruptGrace;
        schedule();
      };
      // While parked, a status that changes without a hook (auto-idle) is noticed here.
      const parkCheck = (): void => {
        timer = setTimeout(guarded(() => {
          const session = current(req);
          if (!session || session.status === SESSION_STATUS.ENDED || !stillOurs(req, session)) { done('stopped'); return; }
          if (RETRYABLE_STATUSES.has(session.status)) { unpark(); return; }
          if (Date.now() - parkedAt >= BUSY_PARK_MAX_MS) { done('gave-up'); return; }
          parkCheck();
        }), BUSY_PARK_CHECK_MS);
      };
      const step = (): void => {
        const session = current(req);
        if (!session || !stillOurs(req, session)) { done('stopped'); return; }
        const now = Date.now();
        const decision = submitRetryDecision({ terminalId, enterAt: clockFrom, attempts }, {
          now,
          status: session.status,
          terminalId,
          // An interrupt's own Esc stamps a cancel around this Enter; only a later one is the user's.
          userCancelled: (session.userCancelledAt ?? 0) > cancelFloor,
          // This request IS the submit: there is no Auto-Enter toggle to switch off.
          autoEnter: true,
        });
        if (decision === 'done') { done(BUSY_STATUSES.has(session.status) ? 'submitted' : 'stopped'); return; }
        if (decision === 'give-up') { done('gave-up'); return; }
        if (decision === 'retry') {
          attempts = retriesElapsed(now - clockFrom);
          if (!deps.write(terminalId, ENTER)) { done('failed'); return; }
        }
        schedule();
      };

      const off = deps.onTerminalHook(terminalId, (signal) => {
        if (signal.event === EVENT_TYPES.USER_PROMPT_SUBMIT) { done('submitted'); return; }
        if (parked) {
          if (signal.status === SESSION_STATUS.ENDED) done('stopped');
          else if (RETRYABLE_STATUSES.has(signal.status)) unpark();
          return;
        }
        if (!RETRYABLE_STATUSES.has(signal.status)) done(BUSY_STATUSES.has(signal.status) ? 'submitted' : 'stopped');
      });
      if (parked) parkCheck();
      else schedule();
    });
  }

  /**
   * Listen for the CLI refusing a slash command. Started before the Enter so no output is missed;
   * `wait` settles on the refusal, on the terminal's next hook (the command exists and is running),
   * or after UNKNOWN_COMMAND_WAIT_MS. `stop` is safe to call twice.
   */
  function watchUnknownCommand(terminalId: string, needle: string): { wait(): Promise<'unknown' | 'hook' | 'quiet'>; stop(): void } {
    let raw = '';
    let found = false;
    let settle: (how: 'unknown' | 'hook' | 'quiet') => void = () => {};
    const offTap = deps.tapOutput!(terminalId, (chunk) => {
      if (found) return;
      raw = (raw + chunk).slice(-UNKNOWN_WATCH_MAX_CHARS);
      // Stripped whole each time: an escape sequence cut by a read boundary is whole again here.
      if (stripAnsi(raw).replace(/\s+/g, '').toLowerCase().includes(needle)) {
        found = true;
        settle('unknown');
      }
    });
    const offHook = deps.onTerminalHook(terminalId, () => settle('hook'));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => {
      clearTimeout(timer);
      offTap();
      offHook();
    };
    return {
      wait: () => new Promise((resolve) => {
        settle = (how) => { stop(); resolve(how); };
        if (found) { settle('unknown'); return; }
        timer = setTimeout(() => settle('quiet'), UNKNOWN_COMMAND_WAIT_MS);
      }),
      stop,
    };
  }

  /** Type the prompt and wait until the CLI had time to take it in. False when the terminal is gone. */
  async function typeAndSettle(req: PromptRequest, progress: Progress): Promise<boolean> {
    const { terminalId, text } = req;
    const imagePaths = req.imagePaths ?? [];
    // No text (an image-only prompt): just the paths — a leading "\n" would be a stray blank line first.
    const typed = imagePaths.length === 0 ? text : [...(text ? [text] : []), ...imagePaths].join('\n');
    const long = typed.length > LONG_PASTE_CHARS && !!deps.tapOutput;
    let lastOutputAt = Date.now();
    const offPasteTap = long ? deps.tapOutput!(terminalId, () => { lastOutputAt = Date.now(); }) : () => {};
    const typedAt = Date.now();
    try {
      if (!deps.write(terminalId, typed)) return false;
      progress.typed = true;
      // Text left for the person to send is theirs from here: the next prompt must not clear it.
      if (req.enter !== false) screen.noteTyped(req);
      await sleep(submitDelayFor(imagePaths.length, typed.length));
      // Still taking the pastes in? Wait for a quiet terminal, within the cap.
      while (long) {
        const now = Date.now();
        const left = Math.min(PASTE_QUIET_MS - (now - lastOutputAt), typedAt + PASTE_SETTLE_MAX_MS - now);
        if (left <= 0) break;
        await sleep(left);
      }
      return true;
    } finally {
      offPasteTap();
    }
  }

  async function run(req: PromptRequest, progress: Progress): Promise<End> {
    const { terminalId, text } = req;
    if (req.mode === 'interrupt') await interrupt(req);
    // Checked again before each keystroke: an interrupt or a previous prompt may have
    // waited seconds, and the pause before Enter is one or two more.
    if (!mayType(req)) return { outcome: 'stopped' };
    if (req.behind && !deps.isAgentForeground(terminalId)) {
      if (await agentGone(req)) return { outcome: 'stopped', why: 'no-agent' };
      if (!mayType(req)) return { outcome: 'stopped' };
    }
    const start = deps.look ? await screen.beforeTyping(req) : 'blind';
    if (typeof start === 'object') return start;
    if (start === 'enter') progress.typed = true;
    else if (!(await typeAndSettle(req, progress))) return { outcome: 'failed' };
    if (req.enter === false) return { outcome: 'unconfirmed' };
    // A dialog that opened meanwhile would take this Enter as its answer.
    if (!mayType(req)) return { outcome: 'stopped' };
    let seen = start === 'enter';
    if (start === 'type') {
      const shown = await screen.untilShown(req);
      if ('outcome' in shown) return shown;
      if (!mayType(req)) return { outcome: 'stopped' };
      seen = shown.seen;
    }
    const slash = !mayConfirmSubmit(text, true);
    const needle = slash && deps.tapOutput ? unknownCommandNeedle(text) : null;
    const watch = needle ? watchUnknownCommand(terminalId, needle) : null;
    let entered = false;
    try {
      entered = deps.write(terminalId, ENTER);
    } finally {
      if (!entered) watch?.stop();
    }
    if (!entered) return { outcome: 'failed' };
    const enterAt = Date.now();
    if (!slash) return start === 'blind' ? { outcome: await confirm(req, enterAt) } : screen.confirm(req, enterAt, seen);
    if (watch) {
      const heard = await watch.wait();
      progress.settledMs = Date.now() - enterAt;
      progress.hookSeen = heard === 'hook';
      if (heard === 'unknown') return { outcome: 'unknown-command' };
      if (heard === 'hook') return { outcome: 'unconfirmed' };
    }
    if (start === 'blind') return { outcome: 'unconfirmed' };
    const end = await screen.confirmSlash(req, enterAt);
    progress.settledMs = Date.now() - enterAt;
    return end;
  }

  /**
   * May a prompt go after `previous` has finished? Only when the input box is
   * known to be empty: the previous one was taken, typed nothing, or was a slash
   * command. Text left behind by one that stopped or gave up would be sent along
   * with this one, unless the box can be read and cleared (screen.beforeTyping).
   * Waits at most PREVIOUS_PROMPT_WAIT_MS.
   */
  async function mayFollow(terminalId: string, previous: Slot): Promise<boolean> {
    const before = await within(previous.done, PREVIOUS_PROMPT_WAIT_MS);
    if (!before) {
      log.info('prompt', `Prompt for ${terminalId.slice(0, 12)} dropped: the one before it is still in progress`);
      return false;
    }
    return before.outcome === 'submitted' || before.outcome === 'unconfirmed' || before.outcome === 'unknown-command' || !before.typed
      || (!!deps.look && !!deps.clearInput);
  }

  function leave(terminalId: string, slot: Slot): void {
    const rest = (lines.get(terminalId) ?? []).filter((s) => s !== slot);
    if (rest.length > 0) lines.set(terminalId, rest);
    else lines.delete(terminalId);
  }

  async function submit(req: PromptRequest): Promise<PromptResult> {
    const { terminalId } = req;
    const line = lines.get(terminalId) ?? [];
    if (line.length >= MAX_PER_TERMINAL) {
      log.warn('prompt', `Prompt for ${terminalId.slice(0, 12)} refused: one is already waiting`);
      return { outcome: 'stopped', typed: false };
    }
    const slot = newSlot();
    const previous = line[line.length - 1];
    lines.set(terminalId, [...line, slot]);
    const progress: Progress = { typed: false, settledMs: 0, hookSeen: false };
    let result: PromptResult = { outcome: 'failed', typed: false };
    try {
      const end: End = previous && !(await mayFollow(terminalId, previous)) ? { outcome: 'stopped' } : await run(req, progress);
      const why = end.why ?? (end.outcome === 'stopped' && DIALOG_STATUSES.has(current(req)?.status ?? '') ? 'question' : undefined);
      result = { outcome: end.outcome, typed: progress.typed, ...(why ? { why } : {}) };
      const level = result.outcome === 'failed' || result.outcome === 'gave-up' ? 'warn' : result.outcome === 'stopped' || result.outcome === 'unknown-command' ? 'info' : 'debug';
      log[level]('prompt', `Prompt for ${terminalId.slice(0, 12)} (${req.mode}): ${result.outcome}${why ? `, ${why}` : ''}`);
      return result;
    } catch (err: unknown) {
      result = { outcome: 'failed', typed: progress.typed };
      throw err;
    } finally {
      const ended = result;
      if (ended.outcome === 'unconfirmed' && !progress.hookSeen) {
        // A slash command fires no UserPromptSubmit and may still be running (a /clear's
        // SessionStart hooks): the next prompt waits for its first hook, or SLASH_SETTLE_MS
        // from the Enter (the time spent listening for an "unknown command" counts toward it).
        void nextHookOr(terminalId, Math.max(0, SLASH_SETTLE_MS - progress.settledMs)).then(() => { slot.release(ended); leave(terminalId, slot); });
      } else {
        slot.release(ended);
        leave(terminalId, slot);
      }
    }
  }

  return {
    hasRoom: (terminalId) => (lines.get(terminalId)?.length ?? 0) < MAX_PER_TERMINAL,
    submit,
    inTheWay: async (req) => {
      if (lines.has(req.terminalId)) return null;
      if (await agentGone(req)) return 'no-agent';
      return (await screen.menuOpen(req.terminalId)) ? 'question' : null;
    },
    interrupt: (target) =>
      interrupt({ sessionId: target.sessionId, terminalId: target.terminalId, text: '', mode: 'interrupt' }, target.beforeEsc),
  };
}

/**
 * Request keys seen in the last PROMPT_KEY_TTL_MS, with what was answered: a phone
 * that retries a send it never heard back about gets the first answer, not a second
 * send. Kept from the first use (not refreshed on a hit), oldest dropped first.
 */
export function createPromptKeyCache<T>(opts: { ttlMs?: number; max?: number; now?: () => number } = {}): {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
} {
  const ttlMs = opts.ttlMs ?? PROMPT_KEY_TTL_MS;
  const max = opts.max ?? PROMPT_KEY_MAX;
  const now = opts.now ?? Date.now;
  const entries = new Map<string, { value: T; at: number }>();
  const prune = (): void => {
    const t = now();
    for (const [key, entry] of entries) {
      if (t - entry.at < ttlMs) break;
      entries.delete(key);
    }
  };
  return {
    get(key) {
      prune();
      return entries.get(key)?.value;
    },
    set(key, value) {
      prune();
      entries.delete(key);
      entries.set(key, { value, at: now() });
      while (entries.size > max) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
  };
}
