/**
 * When a session in the rail can sit as a one-line chip instead of a card (CENTRAL since Dec 22 2026; every rail frame
 * in Chips mode since Dec 23 2026, SessionChipRow). A chip says only the agent, ★ and the name, so a session is one
 * only while it has nothing else to say: idle or done and seen, not the open one, nothing running behind it, no limit,
 * error, Proceed or queued prompt. Anything that needs you stays a card.
 */
import type { Session } from '@/types';
import { busyMark, isUsageLimited, proceedShown } from '@/lib/sessionStatusStyle';

const QUIET_STATUSES: ReadonlySet<string> = new Set(['idle', 'waiting']);

export interface QuietContext {
  currentId: string;
  /** Finished and not yet looked at (the green ✓). */
  attentionIds: ReadonlySet<string>;
  /** Sessions with prompts in their queue; left out, none are counted. */
  queuedIds?: ReadonlySet<string>;
}

/** True when this session has nothing to show beyond its name. */
export function isQuietSession(s: Session, { currentId, attentionIds, queuedIds }: QuietContext): boolean {
  return QUIET_STATUSES.has(s.status)
    && s.sessionId !== currentId
    && !attentionIds.has(s.sessionId)
    && !busyMark(s)
    && !isUsageLimited(s)
    && !s.interruption
    && !proceedShown(s)
    && !(queuedIds?.has(s.sessionId) ?? false);
}

/** True when every central can sit as a chip (CENTRAL's frame turns into one row of chips or stays all cards). */
export function centralsAllQuiet(
  sessions: readonly Session[],
  { currentId, attentionIds }: { currentId: string; attentionIds: ReadonlySet<string> },
): boolean {
  return sessions.length > 0 && sessions.every((s) => isQuietSession(s, { currentId, attentionIds }));
}

/** Splits a frame's list into the cards (first, in order) and the quiet ones for the chip row (after, in order). */
export function splitQuiet<T extends Session>(sessions: readonly T[], ctx: QuietContext): { cards: T[]; chips: T[] } {
  const cards: T[] = [];
  const chips: T[] = [];
  for (const s of sessions) (isQuietSession(s, ctx) ? chips : cards).push(s);
  return { cards, chips };
}
