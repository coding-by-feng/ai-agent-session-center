/**
 * @module pinMove
 * One step up or down in the PINNED frame, for the phone's row menu and actions sheet (Nov 18 2026):
 * the phone has no drag there. The order is the one PINNED lists (`numberedSessions`: `pinOrder`,
 * ended sessions left out), and the result goes to `setPinnedOrder`. On a phone the list holds only
 * the shared sessions; the server keeps the others in their places (`placeVisiblePins`).
 */
import type { Session } from '@/types';
import { groupByRoom, type GroupRoom } from './builtinFrameGroups';
import { numberedSessions } from './sessionSort';

function pinnedIds(sessions: Iterable<Session>): string[] {
  return numberedSessions(sessions).filter((s) => s.pinned).map((s) => s.sessionId);
}

/** Where the session sits in PINNED (0 = top), or null when it isn't listed there. */
export function pinnedPlace(sessions: Iterable<Session>, sessionId: string): { index: number; count: number } | null {
  const ids = pinnedIds(sessions);
  const index = ids.indexOf(sessionId);
  return index < 0 ? null : { index, count: ids.length };
}

/**
 * PINNED top to bottom after moving the session one place (-1 up, +1 down); null when it can't move. With `rooms`, PINNED
 * is shown grouped by room (Dec 29 2026): the step is past the next pin of the same group, so it always shows.
 */
export function pinnedMoveOrder(
  sessions: Iterable<Session>, sessionId: string, step: -1 | 1, rooms: readonly GroupRoom[] | null = null,
): string[] | null {
  const pinned = numberedSessions(sessions).filter((s) => s.pinned);
  const peers = rooms ? groupByRoom(pinned, rooms).find((g) => g.sessions.some((s) => s.sessionId === sessionId))?.sessions ?? [] : pinned;
  const at = peers.findIndex((s) => s.sessionId === sessionId);
  const other = at < 0 ? undefined : peers[at + step]?.sessionId;
  if (!other) return null;
  return pinned.map(({ sessionId: id }) => (id === sessionId ? other : id === other ? sessionId : id));
}
