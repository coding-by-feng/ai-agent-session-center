// globalHold.ts — two global centrals never work on one session at once (Dec 2026). The ledger's lock covers tasks; a
// raw prompt, a queued one, a key or an answer holds no task, so the first global central the rails let write to a
// session also holds it: a few seconds, and while the turn it wrote into or began runs (a later turn is nobody's). Taken
// in the same synchronous step as the check, so two that ask at the same moment never both pass. Room and project
// centrals are not asked, as before. In memory only, by terminal (a card is re-keyed in place); a revoked central holds
// nothing. A queue item a central wrote takes no hold when it fires.

import type { Session } from '../../src/types/session.js';

/** How long a write holds a session whose turn has not begun (or never does). */
export const HOLD_MS = 15_000;

/** A session in one of these works on, or waits inside, the turn it was given. */
const IN_TURN: ReadonlySet<string> = new Set(['prompting', 'working', 'approval', 'input']);

/** A prompt may wait this long to be taken (Stop hooks, a busy turn's end) and still be the write's own turn. */
export const TAKEN_MS = 60_000;

interface Hold {
  centralId: string;
  at: number;
  /** A turn ran when it wrote: it wrote into that turn, or its prompt waits behind it. */
  inTurn: boolean;
}

export interface GlobalHolds {
  take(session: Session, centralId: string, at: number): void;
  /** The global central that holds it, or null. `live`: is that central still running? */
  holder(session: Session, now: number, live: (centralId: string) => boolean): string | null;
}

/** Is the turn running now the one it wrote into, the one its write began, or the one that followed at once? */
function inItsTurn(s: Session, hold: Hold): boolean {
  if (!IN_TURN.has(s.status)) return false;
  const began = s.promptHistory.at(-1)?.timestamp;
  // No prompt heard: the turn cannot be told from its own.
  if (began === undefined) return true;
  if (began <= hold.at) return hold.inTurn;
  if (began < hold.at + TAKEN_MS) return true;
  // Its prompt waited behind a long turn: the first one after the write, right after that turn's end.
  const first = s.promptHistory.find((p) => p.timestamp > hold.at)?.timestamp;
  const ended = s.events.filter((e) => e.type === 'Stop' && e.timestamp > hold.at && e.timestamp <= began).at(-1)?.timestamp;
  return hold.inTurn && first === began && ended !== undefined && began - ended < TAKEN_MS;
}

const keyOf = (s: Session): string => s.terminalId ?? s.sessionId;

export function createGlobalHolds(): GlobalHolds {
  const holds = new Map<string, Hold>();
  return {
    take(session, centralId, at) {
      holds.set(keyOf(session), { centralId, at, inTurn: IN_TURN.has(session.status) });
    },
    holder(session, now, live) {
      const hold = holds.get(keyOf(session));
      if (hold === undefined) return null;
      if (live(hold.centralId) && (now - hold.at < HOLD_MS || inItsTurn(session, hold))) return hold.centralId;
      holds.delete(keyOf(session));
      return null;
    },
  };
}

const byRegistry = new WeakMap<object, GlobalHolds>();

/** The holds of one central registry: the server has one, each test its own. */
export function holdsOf(registry: object): GlobalHolds {
  const found = byRegistry.get(registry) ?? createGlobalHolds();
  byRegistry.set(registry, found);
  return found;
}
