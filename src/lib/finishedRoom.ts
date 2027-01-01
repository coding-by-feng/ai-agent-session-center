/**
 * @module finishedRoom
 * The built-in "Finished" room of the session rail and of the phone's By room list (Jan 2 2027): the sessions that
 * finished a turn nobody has opened since, under Active now. Who finished is the Mac's own record (attentionInbox.ts), so
 * every device lists the same sessions and opening one anywhere takes it out everywhere. A muted session leaves no record.
 */
import { isActiveNow, type ActiveCandidate } from './activeNow';
import { unseenFinishTimes } from './attentionInbox';
import { completionStillApplies } from './sessionAttention';
import type { NotificationRecord } from '@/types/notification';

/**
 * The room's session ids, newest finish first. One that works again, asks for "proceed" or still has shells running is in
 * Active now instead. `openId`: the session on screen, which is being looked at.
 */
export function pickFinished(
  sessions: readonly ActiveCandidate[],
  records: readonly NotificationRecord[],
  openId: string | null = null,
  now = Date.now(),
): string[] {
  const finishedAt = unseenFinishTimes(records);
  if (finishedAt.size === 0) return [];
  return sessions
    .flatMap((s) => {
      const at = finishedAt.get(s.sessionId);
      return at !== undefined && s.sessionId !== openId && completionStillApplies(s.status) && !isActiveNow(s, now)
        ? [{ id: s.sessionId, at }]
        : [];
    })
    .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
    .map(({ id }) => id);
}
