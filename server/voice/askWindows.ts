// askWindows.ts — which of the Voice central's work belongs to which call (Dec 24 2026).
//
// Several calls may talk to the one Voice central, which answers one question at a time (brain.ts). A task, a model
// change or a remote ask it made while one call's question was with it belongs to that call: its finish is summarized,
// and its result said, on that call only. Each call wraps the shared brain; a window opens when its question is typed
// (compose runs as the line is typed) and closes when the central's turn is over (brain.ts `onTurnEnd`): for a
// question the call stopped waiting on, that is after the ask returned, and the brain types no other call's question
// before it (review, Dec 24 2026). A brain that never says (a test fake) closes the window when the ask settles.
// Pure apart from the clock.

import { BrainError, type AskOptions } from './brain.js';

/** The errors after which the central's turn may still be running: the window waits for onTurnEnd. */
const TURN_GOES_ON: ReadonlySet<string> = new Set(['cancelled', 'timeout']);

/** Windows kept per call; the oldest are dropped first. */
export const ASK_WINDOWS_KEPT = 200;

interface AskingBrain {
  ask(compose: (tag: string) => string, opts: AskOptions): Promise<string>;
}

export interface AskWindows {
  /** The shared brain as this call uses it: the same answers, with this call's windows recorded. */
  wrap(brain: AskingBrain): AskingBrain;
  /** Was the central working on one of this call's questions at `at`? */
  covers(at: number): boolean;
}

export function createAskWindows(now: () => number = Date.now): AskWindows {
  let closed: Array<readonly [number, number]> = [];
  const open = new Set<number>();

  return {
    wrap(brain) {
      return {
        async ask(compose, opts) {
          let startedAt: number | null = null;
          const close = (): void => {
            if (startedAt === null || !open.has(startedAt)) return;
            open.delete(startedAt);
            closed = [...closed, [startedAt, now()] as const].slice(-ASK_WINDOWS_KEPT);
          };
          const typed = (tag: string): string => {
            startedAt = now();
            open.add(startedAt);
            return compose(tag);
          };
          const onTurnEnd = (): void => {
            close();
            opts.onTurnEnd?.();
          };
          try {
            const answer = await brain.ask(typed, { ...opts, onTurnEnd });
            close();
            return answer;
          } catch (err) {
            if (!(err instanceof BrainError && TURN_GOES_ON.has(err.code))) close();
            throw err;
          }
        },
      };
    },
    covers(at) {
      for (const start of open) if (at >= start) return true;
      return closed.some(([from, to]) => at >= from && at <= to);
    },
  };
}
