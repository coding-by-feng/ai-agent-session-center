/**
 * @module answerOnScreen
 * Gives one of its answers to a question an agent's terminal shows (screenQuestion.ts), or closes it (Dec 24 2026).
 *
 * The keys are the ones a person would press: ↓ or ↑ to the wanted row, then Enter. The screen is read after every
 * key, and Enter is pressed only once `❯` stands on the wanted row of the very question the person answered. A digit
 * would be quicker, but some menus have no numbers, and in others a digit only moves the pointer.
 */
import type { ScreenCell } from './headlessScreen.js';
import { questionOnScreen, type ScreenQuestion } from './screenQuestion.js';

export type AnswerResult =
  /** The question is gone, or another one took its place. */
  | 'answered'
  /** It is not the question the person saw: nothing was pressed, or nothing more. */
  | 'changed'
  /** The pointer didn't move, or the question stayed after its Enter or Esc. */
  | 'stuck'
  /** The terminal is gone. */
  | 'no-terminal';

export interface AnswerOnScreenDeps {
  read(terminalId: string): Promise<ScreenCell[][] | null>;
  /** False when the terminal is gone. */
  write(terminalId: string, data: string): boolean;
  wait(ms: number): Promise<void>;
}

const UP = '\x1b[A';
const DOWN = '\x1b[B';
const ENTER = '\r';
const ESC = '\x1b';

/** A redraw is looked for this often. */
const LOOK_EVERY_MS = 80;
/** How long the pointer may take to move, and the question to go. */
const MOVE_WAIT_MS = 800;
const CLOSE_WAIT_MS = 4_000;

export async function answerOnScreen(
  terminalId: string,
  questionId: string,
  /** The option's index, or 'close'. */
  choice: number | 'close',
  deps: AnswerOnScreenDeps,
): Promise<AnswerResult> {
  const look = async (): Promise<ScreenQuestion | null> => {
    const cells = await deps.read(terminalId);
    return cells ? questionOnScreen(cells) : null;
  };
  /** Look until `done`, for at most `ms`. */
  const until = async (done: (q: ScreenQuestion | null) => boolean, ms: number): Promise<{ q: ScreenQuestion | null; done: boolean }> => {
    for (let waited = 0; ; waited += LOOK_EVERY_MS) {
      await deps.wait(LOOK_EVERY_MS);
      const q = await look();
      if (done(q) || waited >= ms) return { q, done: done(q) };
    }
  };
  /** Press the key that ends it, and see it go. */
  const finish = async (key: string): Promise<AnswerResult> => {
    if (!deps.write(terminalId, key)) return 'no-terminal';
    return (await until((q) => q?.id !== questionId, CLOSE_WAIT_MS)).done ? 'answered' : 'stuck';
  };

  let q = await look();
  if (q?.id !== questionId) return 'changed';
  if (choice === 'close') return q.canClose ? finish(ESC) : 'stuck';
  if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return 'changed';
  // A menu may skip a row or wrap around, so the pointer is followed rather than counted.
  for (let presses = 0; presses <= q.options.length * 2; presses++) {
    if (q.at === choice) return finish(ENTER);
    const before: number = q.at;
    if (!deps.write(terminalId, before < choice ? DOWN : UP)) return 'no-terminal';
    const moved = await until((next) => next?.id !== questionId || next.at !== before, MOVE_WAIT_MS);
    if (moved.q?.id !== questionId) return 'changed';
    if (!moved.done) return 'stuck';
    q = moved.q;
  }
  return 'stuck';
}
