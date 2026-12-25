/**
 * remoteStripItems.ts — another computer's sessions as this list's own frames (Dec 25 2026): what RemoteSessionList draws,
 * and the order the search box's Enter follows. Pure.
 */
import type { Room, Session } from '@/types';
import { pickActiveNow } from '@/lib/activeNow';
import { numberedSessions, sortSessionsByActivity } from '@/lib/sessionSort';
import { buildStripItems, type StripItem } from '@/lib/sessionStrip';
import type { SessionSortMode } from '@/stores/uiStore';

export function remoteStripItems({ sessions, rooms, mode, projectOrder, recentOrder, builtins, now }: {
  sessions: Iterable<Session>;
  rooms: Room[];
  mode: SessionSortMode;
  projectOrder: string[];
  recentOrder: Parameters<typeof pickActiveNow>[2];
  /** Draw its own PINNED and ACTIVE NOW. */
  builtins: boolean;
  now: number;
}): StripItem[] {
  const numbered = numberedSessions(sessions);
  const all = mode === 'activity' ? sortSessionsByActivity(numbered) : numbered;
  return buildStripItems({
    filtered: all, all, rooms, mode, projectOrder,
    recentIds: builtins ? pickActiveNow(all, now, recentOrder).map((s) => s.sessionId) : [],
    showPinned: builtins,
  });
}
