/**
 * When CENTRAL's sessions can sit as one row of chips (Dec 22 2026, SessionChipRow). A chip says only the agent, ★ and
 * the name, so a session is one only while it has nothing else to say: idle or done and seen, not the open one, nothing
 * running behind it, no limit, error or Proceed.
 */
import type { Session } from '@/types';
import { busyMark, isUsageLimited, proceedShown } from '@/lib/sessionStatusStyle';

const QUIET_STATUSES: ReadonlySet<string> = new Set(['idle', 'waiting']);

export interface QuietContext {
  currentId: string;
  /** Finished and not yet looked at (the green ✓). */
  attentionIds: ReadonlySet<string>;
}

/** True when this session has nothing to show beyond its name. */
export function isQuietSession(s: Session, { currentId, attentionIds }: QuietContext): boolean {
  return QUIET_STATUSES.has(s.status)
    && s.sessionId !== currentId
    && !attentionIds.has(s.sessionId)
    && !busyMark(s)
    && !isUsageLimited(s)
    && !s.interruption
    && !proceedShown(s);
}

/** True when every central can sit as a chip (CENTRAL's frame turns into one row of chips or stays all cards). */
export function centralsAllQuiet(
  sessions: readonly Session[],
  { currentId, attentionIds }: { currentId: string; attentionIds: ReadonlySet<string> },
): boolean {
  return sessions.length > 0 && sessions.every((s) => isQuietSession(s, { currentId, attentionIds }));
}
