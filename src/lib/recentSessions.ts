/**
 * @module recentSessions
 * Which sessions belong in the session rail's built-in RECENT frame, and in
 * what order. SessionSwitcher lists each of them there AND in its own room.
 *
 * "Recent" is read from work, never from `lastActivityAt`. The server stamps
 * that field on every hook event, SessionStart included, and a workspace
 * restore resumes every session at once, so it would put the whole workspace
 * at the top of RECENT after each launch. A restored session has only a
 * SessionStart and prompts from before the restart: its old prompts rank it by
 * when it really worked, and the SessionStart doesn't count.
 *
 * Dependency-free (type imports only), like sessionSort / sessionDisplayTitle.
 */
import type { PromptEntry, Session, SessionEvent } from '@/types/session';

/**
 * RECENT always shows the sessions that worked most recently, this many at most
 * (Nov 2 2026). It used to keep only the last 30 minutes, so after a quiet hour
 * it shrank to a card or two.
 */
export const RECENT_LIMIT = 10;

/** The desktop rail's extended RECENT, after its ⌄⌄ header toggle (Nov 17 2026). */
export const RECENT_EXPANDED_LIMIT = 20;

/** How often the rail re-ranks, so the order follows time even though no update arrives to say so. */
export const RECENT_TICK_MS = 60_000;

/**
 * Hook events that mean the session did something. An allow-list on purpose:
 * the server also writes its own markers into `events` (ServerRestart,
 * AutoRevived, TerminalCreated, ResumeRequested, ResumeNewTerminal,
 * SessionDiscovered, ...), and a marker added later must not make every
 * session look busy. SessionStart and SessionEnd are left out for the reason
 * in the module comment.
 */
const WORK_EVENTS: ReadonlySet<string> = new Set([
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Stop',
  'SubagentStart',
  'SubagentStop',
  'TeammateIdle',
  'TaskCompleted',
  'PreCompact',
  'PostCompact',
  'Notification',
  'agent-turn-complete',
]);

/** A turn is running: the session is recent however long ago it started. */
const TURN_RUNNING: ReadonlySet<string> = new Set(['prompting', 'working', 'approval', 'input']);

/** The fields this module reads. Anything Session-shaped satisfies it. */
export type RecentCandidate = Pick<Session, 'sessionId' | 'status'> & {
  pinned?: boolean;
  startedAt?: number | null;
  title?: string | null;
  projectName?: string | null;
  events?: readonly SessionEvent[] | null;
  promptHistory?: readonly PromptEntry[] | null;
};

/** When the session was last sent a prompt (by you or its queue); 0 if never. */
export function lastPromptAt(session: RecentCandidate): number {
  const history = session.promptHistory;
  if (!history || history.length === 0) return 0;
  return history[history.length - 1]?.timestamp ?? 0;
}

/**
 * The newest work hook event (`WORK_EVENTS`); 0 if none. A prompt is NOT one.
 * After a workspace restore the server reloads `promptHistory` from the database
 * with its original timestamps while `events` start over, so a restored session
 * has old prompts and no work events. Anything that says how long a session has
 * been quiet reads this, not `lastWorkAt`: counting from the last prompt would
 * add the whole last turn to the answer.
 */
export function lastWorkEventAt(session: RecentCandidate): number {
  const events = session.events;
  if (!events) return 0;
  // Events are appended in time order, so the last work event is the newest.
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e && WORK_EVENTS.has(e.type)) return e.timestamp ?? 0;
  }
  return 0;
}

/** The newest sign of work: the last prompt, or the last work hook event; 0 if none. */
export function lastWorkAt(session: RecentCandidate): number {
  return Math.max(lastPromptAt(session), lastWorkEventAt(session));
}

/**
 * How recently the session worked, for RECENT's membership: `now` while a turn
 * runs (however long ago it started), else its last work; 0 when it never
 * worked or has ended, and then it is never listed.
 */
export function recencyOf(session: RecentCandidate, now: number): number {
  return activityRank(session.status, lastWorkAt(session), now);
}

/** Remote summaries supply a timestamp and status without the private prompt/event history. */
export function activityRank(status: string, work: number, now: number): number {
  if (status === 'ended') return 0;
  return TURN_RUNNING.has(status) ? now : work;
}

/**
 * Every session, most recently worked first: the hold-⌘ Switch Session overlay's order
 * (Nov 25 2026). The same recency as RECENT (`recencyOf`: a running turn counts as now, and a
 * restore's SessionStart never counts), but with no limit and no pinned-first, so the first E tap
 * goes back to the work just left. It used `sortSessionsByActivity` (pinned, then
 * `lastActivityAt`), and after a restart that put the pinned and the just-restored sessions on top.
 * Running sessions tie at `now` and fall back to their last work, so they hold still; sessions
 * that never worked go last; title, then id, make the order total. Returns a new array.
 */
export function sortByRecentWork<T extends RecentCandidate>(sessions: readonly T[], now: number): T[] {
  return sessions
    .map((s) => ({ s, at: recencyOf(s, now), work: lastWorkAt(s) }))
    .sort((a, b) => {
      if (a.at !== b.at) return b.at - a.at;
      if (a.work !== b.work) return b.work - a.work;
      const byTitle = (a.s.title || a.s.projectName || '').localeCompare(b.s.title || b.s.projectName || '');
      if (byTitle !== 0) return byTitle;
      return (a.s.sessionId || '').localeCompare(b.s.sessionId || '');
    })
    .map(({ s }) => s);
}

/**
 * The RECENT frame's contents: the `limit` sessions (default `RECENT_LIMIT`) that
 * worked most recently, in that order, newest first (Nov 26 2026: no longer pinned first and
 * then by prompt; a pinned session sits at its real place, and PINNED lists it anyway). The
 * order is `recencyOf`: a running turn counts as now, else the session's last work. Running
 * sessions tie at now and break the tie by their last prompt, never by the latest event: two
 * working sessions fire tool events every few seconds, and cards that swap places on each one
 * cannot be clicked. A prompt only changes when one is sent. Title, then id, make the order
 * total. The same list feeds the phone's Recent group (sessionsModel.ts). Returns a new array.
 */
export function pickRecentSessions<T extends RecentCandidate>(sessions: readonly T[], now: number, limit = RECENT_LIMIT): T[] {
  return sessions
    .map((s) => ({ s, at: recencyOf(s, now), promptAt: lastPromptAt(s) }))
    .filter(({ at }) => at > 0)
    .sort((a, b) => {
      if (a.at !== b.at) return b.at - a.at;
      if (a.promptAt !== b.promptAt) return b.promptAt - a.promptAt;
      const byTitle = (a.s.title || a.s.projectName || '').localeCompare(b.s.title || b.s.projectName || '');
      if (byTitle !== 0) return byTitle;
      return (a.s.sessionId || '').localeCompare(b.s.sessionId || '');
    })
    // One order cuts and lists: the 10 are the newest 10, in the order they worked.
    .slice(0, limit)
    .map(({ s }) => s);
}

/** RECENT's order (Dec 18 2026): by last work (the default) or newest created first. Membership is the same. */
export type RecentOrder = 'active' | 'created';

/**
 * When the session was created, as RECENT's Created order reads it. A restore or resume re-keys the card and
 * stamps `startedAt` with the restart time (sessionMatcher), so `startedAt` alone would put every restored
 * session on top after each launch. Its first prompt keeps its original time (prompt history is reloaded from
 * the database), so the earlier of the two wins; a session never prompted uses `startedAt`. 0 when neither is known.
 */
export function createdAtOf(session: RecentCandidate): number {
  const started = session.startedAt && session.startedAt > 0 ? session.startedAt : 0;
  const firstPrompt = session.promptHistory?.[0]?.timestamp ?? 0;
  if (firstPrompt > 0 && (started === 0 || firstPrompt < started)) return firstPrompt;
  return started;
}

/**
 * RECENT's cards in the chosen order. `active` keeps `pickRecentSessions`' order; `created` lists the same
 * sessions newest created first (`createdAtOf`), then title, then id, so the order is total and the cards
 * hold still while sessions work. Returns a new array.
 */
export function orderRecent<T extends RecentCandidate>(picked: readonly T[], order: RecentOrder): T[] {
  if (order !== 'created') return [...picked];
  return picked
    .map((s) => ({ s, at: createdAtOf(s) }))
    .sort((a, b) => {
      if (a.at !== b.at) return b.at - a.at;
      const byTitle = (a.s.title || a.s.projectName || '').localeCompare(b.s.title || b.s.projectName || '');
      if (byTitle !== 0) return byTitle;
      return (a.s.sessionId || '').localeCompare(b.s.sessionId || '');
    })
    .map(({ s }) => s);
}
