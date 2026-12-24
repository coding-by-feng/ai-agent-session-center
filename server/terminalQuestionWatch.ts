/**
 * @module terminalQuestionWatch
 * Notices a question in an agent's terminal that the hooks don't report, and notices when it is gone (Dec 24 2026).
 *
 * A dialog draws itself and then the terminal falls silent, so the screen is read once a terminal that printed has been
 * quiet for a moment. Never while the agent works (it prints all the time, and its hooks say what it asks), unless a
 * question is still on the card and may be gone. One look replays the terminal's output (50–200 ms, in slices), so one
 * terminal is read at a time and the same one at most every LOOK_GAP_MS.
 */
import type { ScreenCell } from './headlessScreen.js';
import log from './logger.js';
import { questionOnScreen, type ScreenQuestion } from './screenQuestion.js';

/** What the watch needs to know of the card on a terminal. */
export interface WatchedCard {
  /** Its screen can be read, and a question there would be news: the agent isn't working, and no hook reported one. */
  look: boolean;
  /** The question the card shows now. */
  shown: string | null;
}

export interface QuestionWatchDeps {
  /** Null: no card on this terminal any more. */
  card(terminalId: string): WatchedCard | null;
  read(terminalId: string): Promise<ScreenCell[][] | null>;
  /** The terminal shows this question now, or none. */
  show(terminalId: string, question: ScreenQuestion | null): void;
  now?(): number;
}

export interface QuestionWatch {
  /** The terminal printed something. Called for every chunk: keep it cheap. */
  noteOutput(terminalId: string): void;
  /** Read it now, without waiting for silence (a prompt just met a question there, or an answer was given). */
  lookNow(terminalId: string): Promise<ScreenQuestion | null>;
  forget(terminalId: string): void;
  stop(): void;
}

/** A dialog is drawn in one go: this much silence means it is all there. */
export const QUIET_MS = 700;
const TICK_MS = 350;
export const LOOK_GAP_MS = 2_000;

export function createQuestionWatch(deps: QuestionWatchDeps): QuestionWatch {
  const now = deps.now ?? Date.now;
  /** Terminals that printed since they were last read, and when they printed last. */
  const printed = new Map<string, number>();
  const readAt = new Map<string, number>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let reading = false;

  async function look(terminalId: string): Promise<ScreenQuestion | null> {
    readAt.set(terminalId, now());
    const cells = await deps.read(terminalId);
    const question = cells ? questionOnScreen(cells) : null;
    const card = deps.card(terminalId);
    // The card may have moved on while the screen was read: a turn began, or the session closed.
    if (!card) return null;
    if (question ? card.look && card.shown !== question.id : card.shown !== null) deps.show(terminalId, question);
    return question;
  }

  /** The next terminal that has gone quiet and is worth reading. */
  function next(): string | null {
    for (const [terminalId, at] of printed) {
      if (now() - at < QUIET_MS || now() - (readAt.get(terminalId) ?? 0) < LOOK_GAP_MS) continue;
      printed.delete(terminalId);
      const card = deps.card(terminalId);
      if (card && (card.look || card.shown !== null)) return terminalId;
    }
    return null;
  }

  function tick(): void {
    if (printed.size === 0) {
      if (timer) clearInterval(timer);
      timer = null;
      return;
    }
    if (reading) return;
    const terminalId = next();
    if (!terminalId) return;
    reading = true;
    look(terminalId)
      .catch((err: unknown) => log.warn('question', `Reading ${terminalId.slice(0, 12)} failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => { reading = false; });
  }

  return {
    noteOutput(terminalId) {
      printed.set(terminalId, now());
      if (timer) return;
      timer = setInterval(tick, TICK_MS);
      timer.unref?.();
    },
    lookNow: look,
    forget(terminalId) {
      printed.delete(terminalId);
      readAt.delete(terminalId);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      printed.clear();
    },
  };
}
