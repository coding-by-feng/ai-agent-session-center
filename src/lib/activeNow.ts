/**
 * @module activeNow
 * The "Active now" list at the top of the session rail and of the phone's Sessions (Dec 24 2026): the sessions working or
 * waiting for you, in one flat list. It was "Recent", the 10 to 20 sessions that worked last, which repeated most of the
 * rooms below it. A quiet session is listed in its room only.
 */
import { needsYou } from './needsYou';
import { lastPromptAt, orderRecent, recencyOf, type RecentCandidate, type RecentOrder } from './recentSessions';
import { busyMark, proceedShown } from './sessionStatusStyle';
import type { Session } from '@/types/session';

export type ActiveCandidate = RecentCandidate
  & Pick<Session, 'lastActivityAt' | 'interruption' | 'pendingProceedAt' | 'compacting' | 'backgroundTaskCount' | 'backgroundTasks'>;

/** A turn that runs, or one that waits for an answer: all another computer tells about its sessions. */
const ACTIVE_STATUSES: ReadonlySet<string> = new Set(['prompting', 'working', 'approval', 'input']);

export function isActiveStatus(status: string): boolean {
  return ACTIVE_STATUSES.has(status);
}

/** Working (a compaction and background shells too), or needing you (stopped by an error, or its answer asks for "proceed"). */
export function isActiveNow(session: ActiveCandidate, now = Date.now()): boolean {
  if (session.status === 'ended') return false;
  return isActiveStatus(session.status) || needsYou(session) || !!busyMark(session, now) || proceedShown(session, now);
}

const nameOf = (s: ActiveCandidate): string => s.title || s.projectName || '';

/**
 * The list: running turns first, by their last prompt and never by their latest event (tools fire every few seconds, and
 * cards that swap places can't be clicked), then the others by their last work. `created`: newest session first.
 */
export function pickActiveNow<T extends ActiveCandidate>(sessions: readonly T[], now: number, order: RecentOrder = 'active'): T[] {
  const picked = sessions
    .filter((s) => isActiveNow(s, now))
    .map((s) => ({ s, at: recencyOf(s, now), promptAt: lastPromptAt(s) }))
    .sort((a, b) => b.at - a.at || b.promptAt - a.promptAt
      || nameOf(a.s).localeCompare(nameOf(b.s)) || a.s.sessionId.localeCompare(b.s.sessionId))
    .map(({ s }) => s);
  return orderRecent(picked, order);
}
