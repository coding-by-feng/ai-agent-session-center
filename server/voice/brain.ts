// brain.ts — the Voice central: the central session (server/mcp/) that does the work a voice call asks for.
//
// A call never acts by itself. Each delegation becomes one line typed into this central's terminal through the
// shared prompt submitter (promptSubmit.ts, the same path as a phone's Send), and the central's reply, read from its
// transcript once its turn ends, is what the voice says. So every action a call takes passes the central's own
// rails: its scope, policy, ledger and confirm cards. There is no second permission path.
//
// One question at a time: the answer is "the central's next reply", which only holds while one prompt is in flight.
// A question its call stopped waiting on (cancelled, timed out) is still a turn of the central: the next question is
// typed only once that turn really ends (or TURN_TIMEOUT_MS more pass), and `onTurnEnd` says when a turn ended, so the
// work it did is never counted as the next call's (askWindows.ts, review Dec 24 2026).

import { EVENT_TYPES, SESSION_STATUS } from '../constants.js';
import type { HookSignal } from '../hookSignals.js';
import type { PromptMode, PromptRequest, PromptResult } from '../promptSubmit.js';
import { voiceHeader } from './voiceText.js';
import type { CallAttachment } from './callAttach.js';

/** How long one Voice-central turn may run before the call is told it timed out. */
export const TURN_TIMEOUT_MS = 10 * 60_000;

/** Reads of the transcript after the turn ends, waiting for the reply to be written. */
const ANSWER_READ_DELAYS_MS = [0, 300, 1_000, 2_500];

/** The parts of a transcript entry the answer read needs (ChatEntry from server/chat/). */
export interface BrainEntry {
  kind: string;
  text?: string;
}

/** Entries that can sit after a finished reply without meaning the turn went on. */
const AFTER_REPLY_OK: ReadonlySet<string> = new Set(['thinking', 'system']);

/**
 * The central's reply to the prompt carrying `header`: the last assistant text after that prompt, and only when
 * nothing but thinking or notices follows it (a tool call after it means the reply isn't final yet). Null otherwise.
 */
export function replyAfter(entries: readonly BrainEntry[], header: string): string | null {
  let asked = -1;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i];
    if (e.kind === 'user' && typeof e.text === 'string' && e.text.includes(header)) { asked = i; break; }
  }
  if (asked < 0) return null;
  for (let i = entries.length - 1; i > asked; i -= 1) {
    const e = entries[i];
    if (e.kind === 'assistant' && typeof e.text === 'string' && e.text.trim()) return e.text;
    if (!AFTER_REPLY_OK.has(e.kind)) return null;
  }
  return null;
}

/** Statuses that mean a session is in its turn: a new line would cut into it, or wait behind it. */
export const IN_TURN: ReadonlySet<string> = new Set([SESSION_STATUS.WORKING, SESSION_STATUS.PROMPTING]);

/** Statuses where the CLI shows a question: an Enter would answer it. */
export const AT_DIALOG: ReadonlySet<string> = new Set([SESSION_STATUS.APPROVAL, SESSION_STATUS.INPUT]);

/** After the turn before ours ended, how long until ours must be running (else it was part of that one). */
const OWN_TURN_STARTS_MS = 5_000;

const TURN_OVER: ReadonlySet<string> = new Set([EVENT_TYPES.STOP, EVENT_TYPES.AGENT_TURN_COMPLETE]);

/** What the brain reads of the central's session. */
export interface BrainSession {
  sessionId: string;
  terminalId: string | null;
  status: string;
  title: string;
  projectName: string;
  remoteVisible: boolean;
  centralId: string;
  lastActivityAt: number;
}

export interface BrainDeps {
  centrals(): ReadonlyArray<{ centralId: string; kind: string }>;
  /** The central chosen in Settings, if any. */
  preferredCentralId(): string | null;
  /** The live card of a central (resolveCentralSession), or null. */
  sessionOfCentral(centralId: string): BrainSession | null;
  submit(req: PromptRequest): Promise<PromptResult>;
  onTerminalHook(terminalId: string, listener: (s: HookSignal) => void): () => void;
  /** The session's transcript entries (newest last), or null when it can't be read. */
  readEntries(session: BrainSession): Promise<readonly BrainEntry[] | null>;
  sleep(ms: number): Promise<void>;
}

export type BrainProblem = 'no_central' | 'no_choice' | 'not_running';

export type BrainErrorCode =
  | BrainProblem | 'not_shared' | 'not_taken' | 'timeout' | 'no_answer' | 'cancelled'
  // A call to one session (sessionBrain.ts, Dec 2 2026).
  | 'busy' | 'at_dialog';

const SPOKEN: Record<BrainErrorCode, string> = {
  no_central: 'No Voice central is set up in AASC, so I cannot do that yet.',
  no_choice: 'Several global centrals are running and none is chosen for calls. Choose a Voice central in Settings in AASC.',
  not_running: 'The Voice central is not running. Start it in AASC and ask me again.',
  not_shared: 'The Voice central is no longer shared with this phone, so I cannot ask it.',
  not_taken: 'The Voice central did not take the request. It may be waiting on a dialog in AASC.',
  timeout: 'The Voice central is still working on that. I will not wait any longer for it.',
  no_answer: 'The Voice central finished but I could not read its answer.',
  cancelled: 'The call ended before the Voice central was asked.',
  busy: 'It is still working on its turn.',
  at_dialog: 'It is waiting on a question on the screen. Answer it there.',
};

export class BrainError extends Error {
  /** What the voice says when this happens. */
  readonly spoken: string;
  /** `typed` (not_taken): the text is in the input box, though nothing says it was sent. */
  constructor(readonly code: BrainErrorCode, readonly detail?: string, spoken?: string, readonly typed = false) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'BrainError';
    this.spoken = spoken ?? SPOKEN[code];
  }
}

/**
 * The centrals a call may reach. Cleanup is a global central that answers no calls, so it counts only when it is the
 * one chosen: else it would answer alone, or make "several are running" of a single Global.
 */
export function callableCentrals<T extends { centralId: string }>(all: readonly T[], chosen: string | null, isCleanup: (centralId: string) => boolean): T[] {
  return all.filter((c) => c.centralId === chosen || !isCleanup(c.centralId));
}

/**
 * The central that answers calls: the one chosen in Settings (never another in its place), else the only global one.
 * With several running and none chosen nobody is picked: which one answers is the person's to say. One running is no choice.
 */
export function findBrain(deps: Pick<BrainDeps, 'centrals' | 'preferredCentralId' | 'sessionOfCentral'>):
  { centralId: string; session: BrainSession } | { problem: BrainProblem } {
  const all = deps.centrals();
  const preferred = deps.preferredCentralId();
  const globals = all.filter((c) => c.kind === 'global');
  const runningSession = (centralId: string): BrainSession | null => {
    const s = deps.sessionOfCentral(centralId);
    return s && s.terminalId && s.status !== SESSION_STATUS.ENDED ? s : null;
  };
  const running = globals.filter((c) => runningSession(c.centralId) !== null);
  const only = running.length === 1 ? running[0] : globals.length === 1 ? globals[0] : undefined;
  const chosen = preferred !== null ? all.find((c) => c.centralId === preferred) : only;
  if (!chosen) {
    if (preferred !== null) return { problem: 'not_running' };
    return { problem: running.length > 1 ? 'no_choice' : globals.length > 0 ? 'not_running' : 'no_central' };
  }
  const session = runningSession(chosen.centralId);
  if (!session) return { problem: 'not_running' };
  return { centralId: chosen.centralId, session };
}

export interface AskOptions {
  /** A call from this Mac; a remote call may ask only a central shared with remote devices. */
  isLocal: boolean;
  /** Aborted when the call ends: a question still waiting is dropped, one in progress stops being waited on. */
  signal?: AbortSignal;
  /** What the person said, as transcribed (a session call reads "queue it" or "interrupt" in it). */
  request?: string;
  /** The typed line for other words than `request` (a session call joins what it kept with what was said since). */
  composeFor?: (request: string, tag: string, files: readonly CallAttachment[]) => string;
  /** A session call: what was added on the call screen, taken to go with the words said now (callRows.ts). */
  takeFiles?: () => readonly CallAttachment[];
  /** Files taken for words that went where no file can (a note, the agenda): they wait for the next words. */
  putBackFiles?: (files: readonly CallAttachment[]) => void;
  /** Told what became of the words before their answer comes ("I will send it when it finishes"). */
  onAccepted?: (said: string) => void;
  /** The CLI has the prompt: `queued` behind the turn that was running, then `started` once its own turn runs. */
  onTaken?: (state: 'queued' | 'started') => void;
  /** It was not taken, told even when nobody waits for the answer any more; `typed`: the text is in the input box. */
  onNotTaken?: (typed: boolean) => void;
  /** May this caller still type into it? Asked before every keystroke, as the prompt route does. */
  mayDrive?: (sessionId: string) => boolean;
  /** How the prompt is sent: `now` (the default; a busy CLI holds it until its turn ends) or `interrupt`. */
  mode?: PromptMode;
  /**
   * Told once when the central's turn for this question is over: at its Stop (or the session ending), even after the
   * ask itself gave up waiting; never for a question that was not taken.
   */
  onTurnEnd?: () => void;
}

export interface Brain {
  /**
   * Types `compose(tag)` into the Voice central and answers its reply. `tag` is this question's id, which the
   * typed line must carry (brainPrompt's `tag`) so the reply can be found. Throws BrainError.
   */
  ask(compose: (tag: string) => string, opts: AskOptions): Promise<string>;
}

export interface BrainOptions {
  turnTimeoutMs?: number;
  /** Which session answers: the Voice central (findBrain) by default; a session call names its own. */
  find?: () => { centralId: string; session: BrainSession } | { problem: BrainProblem };
  /** The words for a failure, where they differ from the Voice central's. */
  spoken?: Partial<Record<BrainErrorCode, string>>;
}

export function createBrain(deps: BrainDeps, opts: BrainOptions = {}): Brain {
  const turnTimeoutMs = opts.turnTimeoutMs ?? TURN_TIMEOUT_MS;
  const find = opts.find ?? (() => findBrain(deps));
  const fail = (code: BrainErrorCode, detail?: string, typed = false): BrainError => new BrainError(code, detail, opts.spoken?.[code], typed);
  /** A turn is running in the session now, or waits on a question of its own. */
  const inTurn = (): boolean => {
    const found = find();
    return !('problem' in found) && (IN_TURN.has(found.session.status) || AT_DIALOG.has(found.session.status));
  };
  let line: Promise<unknown> = Promise.resolve();
  /** The turn of a question nobody waits for any more, still running: the next question waits for it. */
  let orphan: Promise<void> = Promise.resolve();
  let asked = 0;
  const run = Math.random().toString(36).slice(2, 6);

  async function readAnswer(session: BrainSession, header: string): Promise<string> {
    for (const delay of ANSWER_READ_DELAYS_MS) {
      if (delay > 0) await deps.sleep(delay);
      const entries = await deps.readEntries(session).catch(() => null);
      const reply = entries ? replyAfter(entries, header) : null;
      if (reply) return reply;
    }
    throw fail('no_answer');
  }

  async function askNow(compose: (tag: string) => string, ask: AskOptions): Promise<string> {
    if (ask.signal?.aborted) throw fail('cancelled');
    const found = find();
    if ('problem' in found) throw fail(found.problem);
    const { session } = found;
    // Checked again for every question, not only when the call started: unsharing the central stops a phone's call.
    if (!ask.isLocal && !session.remoteVisible) throw fail('not_shared');
    const terminalId = session.terminalId as string;
    asked += 1;
    const tag = `q${run}${asked.toString(36)}`;

    let submitted = false;
    let finish: (outcome: 'done' | 'ended' | 'cancelled') => void = () => {};
    const nextEnd = (): Promise<'done' | 'ended' | 'cancelled'> => new Promise((resolve) => { finish = resolve; });
    let turnOver = nextEnd();
    // Typed into a running turn: that turn's Stop comes first, and is not this question's (Dec 27 2026).
    let behindATurn = IN_TURN.has(session.status) && (ask.mode ?? 'now') === 'now';
    let otherStop = behindATurn;
    /** The central's turn really ended (Stop or the session ending), whatever the ask did meanwhile. */
    let ended: () => void = () => {};
    const turnEnded = new Promise<void>((resolve) => { ended = resolve; });
    const onAbort = (): void => finish('cancelled');
    ask.signal?.addEventListener('abort', onAbort, { once: true });
    // Subscribed before typing, so a fast turn's Stop is not missed; only hooks after the prompt was taken count.
    const unsubscribe = deps.onTerminalHook(terminalId, (signal) => {
      if (signal.event === EVENT_TYPES.SESSION_END || signal.status === SESSION_STATUS.ENDED) { finish('ended'); ended(); }
      else if (submitted && TURN_OVER.has(signal.event)) {
        finish('done');
        if (!otherStop) { ended(); return; }
        otherStop = false;
        (setTimeout(() => { if (!inTurn()) ended(); }, OWN_TURN_STARTS_MS) as { unref?: () => void }).unref?.();
      }
      // The running turn ended before the CLI took the prompt: the next one to end is this question's.
      else if (TURN_OVER.has(signal.event)) { behindATurn = false; otherStop = false; }
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let orphaned = false;
    try {
      const result = await deps.submit({ sessionId: session.sessionId, terminalId, text: compose(tag), mode: ask.mode ?? 'now', ...(ask.mayDrive ? { mayDrive: ask.mayDrive } : {}) });
      if (result.outcome !== 'submitted') ask.onNotTaken?.(result.typed);
      if (result.outcome !== 'submitted') throw fail('not_taken', result.outcome, result.typed);
      submitted = true;
      ask.onTaken?.(behindATurn ? 'queued' : 'started');
      const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), turnTimeoutMs); });
      for (;;) {
        const how = await Promise.race([turnOver, timeout]);
        if (how === 'timeout' || how === 'cancelled') {
          orphaned = true;
          throw fail(how);
        }
        if (how === 'ended') throw fail('not_running');
        const own = !behindATurn;
        behindATurn = false;
        if (!own) ask.onTaken?.('started');
        turnOver = nextEnd();
        if (ask.signal?.aborted) finish('cancelled');
        let over = false;
        void turnOver.then(() => { over = true; });
        try {
          const answer = await readAnswer(session, voiceHeader(tag));
          // Read while its own turn still runs, it is only the opening remark.
          if (own || !inTurn()) return answer;
        } catch (err) {
          // No answer yet: its own turn runs now, or has ended while this was read, or that was the turn of another
          // question queued before it. Else there is none to wait for.
          if (!over && !inTurn()) throw err;
        }
      }
    } finally {
      clearTimeout(timer);
      ask.signal?.removeEventListener('abort', onAbort);
      if (orphaned) orphan = outlive(turnEnded, unsubscribe, ask.onTurnEnd);
      else {
        unsubscribe();
        if (submitted) ask.onTurnEnd?.();
      }
    }
  }

  /**
   * A question still waiting in line whose call ended is answered `cancelled` at once; it keeps its place, and askNow
   * drops it untyped when its turn comes.
   */
  function untilAborted<T>(answer: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return answer;
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(fail('cancelled'));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
      answer.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
  }

  /** Waits for a turn nobody waits on any more to end, at most turnTimeoutMs more; then says so. */
  function outlive(turnEnded: Promise<void>, unsubscribe: () => void, onTurnEnd?: () => void): Promise<void> {
    let cap: ReturnType<typeof setTimeout> | undefined;
    const capped = new Promise<void>((resolve) => {
      cap = setTimeout(resolve, turnTimeoutMs);
      (cap as { unref?: () => void }).unref?.();
    });
    return Promise.race([turnEnded, capped]).then(() => {
      clearTimeout(cap);
      unsubscribe();
      onTurnEnd?.();
    });
  }

  return {
    ask(compose, ask) {
      const next = line.then(() => askNow(compose, ask));
      // The next question also waits for a turn this one left running (cancelled or timed out).
      line = next.catch(() => {}).then(() => orphan);
      return untilAborted(next, ask.signal);
    },
  };
}
