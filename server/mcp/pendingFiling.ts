// pendingFiling.ts — a new session's room filing that had to wait (Dec 15 2026). Filing is a room change, which only an
// AASC window applies (the workspace writer). With none open, session_create used to leave the session unfiled for good;
// now the filing waits here and is tried again every RETRY_MS until a window takes it, the room or the session is gone,
// or GIVE_UP_MS has passed. In memory only: a restart of AASC forgets what still waits.

import log from '../logger.js';

/** How often a waiting filing is tried again. */
export const RETRY_MS = 15_000;
/** How long one waits at most. */
export const GIVE_UP_MS = 24 * 60 * 60_000;
/** At most this many wait at once; the oldest goes first. */
export const PENDING_MAX = 100;

/** What one try found: filed, still no window (try again), or never (the room or session is gone). */
export type FilingTry = 'filed' | 'later' | 'never';

interface Waiting {
  terminalId: string;
  roomId: string;
  since: number;
  attempt: () => Promise<FilingTry>;
}

export interface PendingFilings {
  /** Wait for a window to file `terminalId` into `roomId`; a newer filing of the same session replaces the older. */
  add(terminalId: string, roomId: string, attempt: () => Promise<FilingTry>): void;
  /** The filings still waiting (tests, the summary). */
  list(): readonly { terminalId: string; roomId: string; since: number }[];
  /** One round of tries now (the timer calls it). */
  tick(): Promise<void>;
  stop(): void;
}

export function createPendingFilings(opts: { now?: () => number; retryMs?: number; timers?: boolean } = {}): PendingFilings {
  const now = opts.now ?? Date.now;
  let waiting: Waiting[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const ensureTimer = (): void => {
    if (opts.timers === false || timer !== null || waiting.length === 0) return;
    timer = setInterval(() => void tick(), opts.retryMs ?? RETRY_MS);
    timer.unref?.();
  };
  const stopTimer = (): void => {
    if (timer !== null) clearInterval(timer);
    timer = null;
  };

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      for (const w of [...waiting]) {
        if (now() - w.since > GIVE_UP_MS) {
          waiting = waiting.filter((x) => x !== w);
          log.info('mcp', `Gave up filing ${w.terminalId.slice(0, 12)} into its room: no AASC window took it`);
          continue;
        }
        const result = await w.attempt().catch((): FilingTry => 'later');
        if (result !== 'later') waiting = waiting.filter((x) => x !== w);
        if (result === 'filed') log.info('mcp', `Filed ${w.terminalId.slice(0, 12)} into its room once a window was open`);
      }
    } finally {
      running = false;
      if (waiting.length === 0) stopTimer();
    }
  }

  return {
    add(terminalId, roomId, attempt) {
      waiting = [...waiting.filter((w) => w.terminalId !== terminalId), { terminalId, roomId, since: now(), attempt }].slice(-PENDING_MAX);
      ensureTimer();
    },
    list: () => waiting.map(({ terminalId, roomId, since }) => ({ terminalId, roomId, since })),
    tick,
    stop: () => {
      stopTimer();
      waiting = [];
    },
  };
}

/** This server's one list. */
export const pendingFilings: PendingFilings = createPendingFilings();
