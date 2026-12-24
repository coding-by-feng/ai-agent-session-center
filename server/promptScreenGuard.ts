// promptScreenGuard.ts — what the Mac does with a look at the terminal while it sends a prompt (Dec 24 2026).
//
// promptSubmit.ts types the prompt and presses Enter; this decides, from what the terminal shows, whether it may, and
// whether the CLI took it. Only for the CLIs whose screen promptOnScreen.ts reads: any other goes by the clock
// (promptSubmit's own `confirm`).
//
//   before typing   a question or menu there: stop, nothing typed. The prompt itself still in the box (sent again after
//                   a swallowed Enter): only the Enter is missing. Words this Mac typed earlier, or the session's last
//                   prompt: cleared. Anyone else's words are left, and the prompt goes after them, as before.
//   before Enter    wait until the text shows (an Enter that beats a slow paste is swallowed), at most SHOW_WAIT_MS.
//   after Enter     look at 0.7 s, then on the retry schedule. The text still in the box: Enter again. The box empty, or
//                   holding other words, twice in a row: taken. A question: stop. Nothing readable: press nothing.
//
// Sent while the agent works, a question may be the running turn's own and says nothing about the prompt, so it waits
// for it to go away. A look takes 50–200 ms, so everything is checked again after it.

import { EVENT_TYPES, SESSION_STATUS } from './constants.js';
import log from './logger.js';
import { SUBMIT_GIVE_UP_GRACE_MS, SUBMIT_RETRY_AFTER_MS, retriesElapsed } from '../src/lib/submitConfirm.js';
import type { TypedPrompt } from './promptOnScreen.js';
import type { PromptOutcome, PromptProblem, PromptRequest, PromptSessionView, PromptSubmitDeps, ScreenLook } from './promptSubmit.js';

/** Before its Enter, a prompt that isn't in the input box yet is looked for again this often, for at most SHOW_WAIT_MS. */
export const LOOK_AGAIN_MS = 500;
export const SHOW_WAIT_MS = 3_000;
/** The first look after the Enter: a question that opened, or an emptied box, shows at once. */
export const FIRST_LOOK_MS = 700;
/** An emptied box counts as taken once it is still empty this much later (a question may be on its way). */
export const EMPTY_AGAIN_MS = 1_000;
/**
 * A question right after the Enter may be the prompt's own turn asking already, with its UserPromptSubmit hook still on
 * the way (a loaded Mac takes seconds). So it is called unanswered only once no hook came for this long.
 */
export const QUESTION_GRACE_MS = 5_000;
/** With the agent mid-turn: how often to look while the turn's own question covers the box. */
export const COVERED_LOOK_MS = 5_000;
/** With the agent mid-turn: how often to look past the last retry, and for how long. */
export const PARKED_LOOK_MS = 15_000;
export const PARKED_MAX_MS = 15 * 60_000;
/** Terminals whose last typed prompt is remembered. */
const LAST_TYPED_MAX = 200;

const ENTER = '\r';
const LAST_RETRY_MS = SUBMIT_RETRY_AFTER_MS[SUBMIT_RETRY_AFTER_MS.length - 1];
/** After this, an idle agent that said nothing has not taken it. */
const GIVE_UP_AFTER_MS = LAST_RETRY_MS + SUBMIT_GIVE_UP_GRACE_MS;

const QUIET_STATUSES: ReadonlySet<string> = new Set([SESSION_STATUS.WAITING, SESSION_STATUS.IDLE]);
const BUSY_STATUSES: ReadonlySet<string> = new Set([SESSION_STATUS.PROMPTING, SESSION_STATUS.WORKING]);

/** How a send ended. */
export interface End {
  outcome: PromptOutcome;
  why?: PromptProblem;
}

const QUESTION: End = { outcome: 'stopped', why: 'question' };
const TAKEN: End = { outcome: 'submitted' };

export interface GuardDeps extends Pick<PromptSubmitDeps, 'write' | 'look' | 'clearInput' | 'onTerminalHook' | 'terminalHeard'> {
  /** The prompt's session, while it still runs in the prompt's terminal. */
  current(req: PromptRequest): PromptSessionView | null;
  /** Its agent still in front, and the requesting device still allowed to drive it. */
  stillOurs(req: PromptRequest, session: PromptSessionView): boolean;
  /** Is a keystroke safe by what the session's state says? */
  mayType(req: PromptRequest): boolean;
  /** How long after an interrupt's Enter a cancel stamp is still its own Esc's. */
  cancelGraceMs: number;
}

export interface ScreenGuard {
  /** 'blind': this CLI has no reader. 'type': go ahead. 'enter': its text is already in the box. Or how the send ended. */
  beforeTyping(req: PromptRequest): Promise<'blind' | 'type' | 'enter' | End>;
  /** Wait for the typed text to show. `seen` says whether it did. */
  untilShown(req: PromptRequest): Promise<{ seen: boolean } | End>;
  /** After the Enter: until the CLI took the prompt, or it is clear that it won't. */
  confirm(req: PromptRequest, enterAt: number, seen: boolean): Promise<End>;
  /** The same for a slash command, which fires no UserPromptSubmit: gone from the box is all there is to know. */
  confirmSlash(req: PromptRequest, enterAt: number): Promise<End>;
  /** Remember what this Mac typed last in a terminal. */
  noteTyped(req: PromptRequest): void;
  /** Does the terminal show a question, menu or panel where the input box should be? */
  menuOpen(terminalId: string): Promise<boolean>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** `promise`'s value, or null once `ms` pass first. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, ms)); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** The next look, `elapsed` ms after the Enter: the retry schedule, then the last word, then the parked pace. */
function nextLookAfter(elapsed: number): number {
  return [...SUBMIT_RETRY_AFTER_MS, GIVE_UP_AFTER_MS].find((at) => at > elapsed) ?? elapsed + PARKED_LOOK_MS;
}

export function createScreenGuard(deps: GuardDeps): ScreenGuard {
  /** What this Mac typed last in each terminal, oldest first: an unsent Enter or an early Esc leaves it in the box. */
  const lastTyped = new Map<string, TypedPrompt>();

  async function look(terminalId: string): Promise<ScreenLook | null> {
    if (!deps.look) return null;
    try {
      return await deps.look(terminalId);
    } catch (err: unknown) {
      log.warn('prompt', `Reading the screen of ${terminalId.slice(0, 12)} failed: ${err instanceof Error ? err.message : String(err)}`);
      return () => 'unreadable';
    }
  }

  /** How the send ended if the session's own state says so; null while it is still open. */
  function overtaken(req: PromptRequest, sentBusy: boolean): End | null {
    const session = deps.current(req);
    if (!session || session.status === SESSION_STATUS.ENDED || !deps.stillOurs(req, session)) return { outcome: 'stopped' };
    if (sentBusy || QUIET_STATUSES.has(session.status)) return null;
    return BUSY_STATUSES.has(session.status) ? TAKEN : QUESTION;
  }

  /** Settles on the hook that says what became of the prompt. Sent mid-turn, only its own UserPromptSubmit does. */
  function listen(req: PromptRequest, sentBusy: boolean): { heard: Promise<End>; stop(): void } {
    let settle: (end: End) => void = () => {};
    const heard = new Promise<End>((resolve) => { settle = resolve; });
    const stop = deps.onTerminalHook(req.terminalId, (signal) => {
      if (signal.event === EVENT_TYPES.USER_PROMPT_SUBMIT) settle(TAKEN);
      else if (signal.status === SESSION_STATUS.ENDED) settle({ outcome: 'stopped' });
      else if (!sentBusy && !QUIET_STATUSES.has(signal.status)) settle(BUSY_STATUSES.has(signal.status) ? TAKEN : QUESTION);
    });
    return { heard, stop };
  }

  async function beforeTyping(req: PromptRequest): Promise<'blind' | 'type' | 'enter' | End> {
    const shows = await look(req.terminalId);
    if (!shows) return 'blind';
    const view = shows(req);
    if (view === 'menu') return QUESTION;
    if (!deps.mayType(req)) return { outcome: 'stopped' };
    if (view === 'in-box') return 'enter';
    if (view !== 'other-text' && view !== 'mixed') return 'type';
    const lastPrompt = deps.current(req)?.currentPrompt;
    const ours = [lastTyped.get(req.terminalId), lastPrompt ? { text: lastPrompt } : undefined];
    if (!deps.clearInput || !ours.some((p) => p && shows(p) === 'in-box')) return 'type';
    log.info('prompt', `Clearing an earlier prompt out of the input box of ${req.terminalId.slice(0, 12)}`);
    const cleared = await deps.clearInput(req.terminalId).catch(() => false);
    if (!deps.mayType(req)) return { outcome: 'stopped' };
    return cleared ? 'type' : { outcome: 'stopped', why: 'in-box' };
  }

  async function untilShown(req: PromptRequest): Promise<{ seen: boolean } | End> {
    const from = Date.now();
    for (;;) {
      const view = (await look(req.terminalId))?.(req) ?? 'unreadable';
      if (view === 'menu') return QUESTION;
      if (view === 'in-box' || view === 'mixed') return { seen: true };
      if (view === 'unreadable' || Date.now() - from >= SHOW_WAIT_MS) return { seen: false };
      await sleep(LOOK_AGAIN_MS);
    }
  }

  async function confirm(req: PromptRequest, enterAt: number, seenBefore: boolean): Promise<End> {
    const { terminalId } = req;
    const sentBusy = BUSY_STATUSES.has(deps.current(req)?.status ?? '');
    const { heard, stop } = listen(req, sentBusy);
    const cancelFloor = enterAt + (req.mode === 'interrupt' ? deps.cancelGraceMs : 0);
    let seen = seenBefore;
    let readable = seenBefore;
    let gone = false;
    let presses = 0;
    let next = FIRST_LOOK_MS;
    try {
      for (;;) {
        const early = (await within(heard, enterAt + next - Date.now())) ?? overtaken(req, sentBusy);
        if (early) return early;
        const looked = await Promise.race([look(terminalId).then((shows) => ({ shows })), heard]);
        if ('outcome' in looked) return looked;
        const late = overtaken(req, sentBusy);
        if (late) return late;
        const view = looked.shows?.(req) ?? 'unreadable';
        const elapsed = Date.now() - enterAt;
        if (view === 'menu' && !sentBusy) return (await within(heard, QUESTION_GRACE_MS)) ?? overtaken(req, sentBusy) ?? QUESTION;

        const there = view === 'in-box' || view === 'mixed';
        seen ||= there;
        readable ||= view !== 'unreadable';
        // No hook ever comes from this terminal, and its screen can't be read: waiting longer would tell nothing.
        if (!readable && elapsed >= SUBMIT_RETRY_AFTER_MS[0] && deps.terminalHeard?.(terminalId) === false) return { outcome: 'unconfirmed' };
        const left = seen && (view === 'box-empty' || view === 'other-text');
        if (left && gone) return TAKEN;
        gone = left;

        if (view === 'in-box') {
          // The user pressed Esc after this Enter: the box is theirs now.
          if ((deps.current(req)?.userCancelledAt ?? 0) > cancelFloor) return { outcome: 'stopped', why: 'in-box' };
          if (elapsed >= (SUBMIT_RETRY_AFTER_MS[presses] ?? Infinity)) {
            presses = retriesElapsed(elapsed);
            if (!deps.write(terminalId, ENTER)) return { outcome: 'failed' };
          }
        }
        if (elapsed >= (sentBusy && !there ? PARKED_MAX_MS : GIVE_UP_AFTER_MS)) {
          return { outcome: 'gave-up', ...(there ? { why: 'in-box' as const } : seen ? {} : { why: 'not-shown' as const }) };
        }
        next = left ? elapsed + EMPTY_AGAIN_MS : view === 'menu' ? elapsed + COVERED_LOOK_MS : nextLookAfter(elapsed);
      }
    } finally {
      stop();
    }
  }

  async function confirmSlash(req: PromptRequest, enterAt: number): Promise<End> {
    for (let presses = 0; ;) {
      const view = (await look(req.terminalId))?.(req) ?? 'unreadable';
      if (view !== 'in-box') return { outcome: 'unconfirmed' };
      if (!deps.mayType(req)) return { outcome: 'stopped', why: 'in-box' };
      const elapsed = Date.now() - enterAt;
      if (elapsed >= GIVE_UP_AFTER_MS) return { outcome: 'gave-up', why: 'in-box' };
      if (elapsed >= (SUBMIT_RETRY_AFTER_MS[presses] ?? Infinity)) {
        presses = retriesElapsed(elapsed);
        if (!deps.write(req.terminalId, ENTER)) return { outcome: 'failed' };
      }
      await sleep(enterAt + nextLookAfter(elapsed) - Date.now());
    }
  }

  function noteTyped(req: PromptRequest): void {
    lastTyped.delete(req.terminalId);
    lastTyped.set(req.terminalId, { text: req.text, imagePaths: req.imagePaths });
    if (lastTyped.size > LAST_TYPED_MAX) lastTyped.delete(lastTyped.keys().next().value as string);
  }

  const menuOpen = async (terminalId: string): Promise<boolean> => (await look(terminalId))?.({ text: '' }) === 'menu';

  return { beforeTyping, untilShown, confirm, confirmSlash, noteTyped, menuOpen };
}
