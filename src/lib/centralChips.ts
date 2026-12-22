/** When the rail's CENTRAL frame can show its centrals as one row of chips (Dec 22 2026, CentralChipRow). */
import type { Session } from '@/types';
import { busyMark, isUsageLimited, proceedShown } from '@/lib/sessionStatusStyle';

const QUIET_STATUSES: ReadonlySet<string> = new Set(['idle', 'waiting']);

/** True when every central can sit as a chip: idle or done, nothing owed, not open, nothing running behind it. */
export function centralsAllQuiet(
  sessions: readonly Session[],
  { currentId, attentionIds }: { currentId: string; attentionIds: ReadonlySet<string> },
): boolean {
  return sessions.length > 0 && sessions.every((s) =>
    QUIET_STATUSES.has(s.status)
    && s.sessionId !== currentId
    && !attentionIds.has(s.sessionId)
    && !busyMark(s)
    && !isUsageLimited(s)
    && !proceedShown(s));
}
