/**
 * useBellList — what the notifications center lists (Dec 29 2026): one reading for the header's 🔔 and the rail's copy,
 * so both always show the same. `items` is every wait before hides (useAttentionInbox watches it for new moments),
 * `visible` what is left after × here or on any device, `finished` the finished turns nobody has looked at. The number
 * on a bell counts `visible` alone: a finish asks for nothing.
 *
 * useOpenFromBell — a row's Open: that session on LIVE, or in the remote panel for a paired computer's.
 */
import { useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore } from '@/stores/roomStore';
import { useUiStore } from '@/stores/uiStore';
import { useAlertConfigStore } from '@/stores/alertConfigStore';
import { useAttentionStore } from '@/stores/attentionStore';
import { alertOf } from '@/lib/sessionAlertLevel';
import { dismissedKeys, finishedItems, remoteWaitItems, waitingItems, type FinishedItem, type InboxSession, type WaitItem } from '@/lib/attentionInbox';
import { showRemoteSession } from '@/components/session/showRemoteSession';

export interface BellList {
  items: WaitItem[];
  visible: WaitItem[];
  finished: FinishedItem[];
}

export function useBellList(): BellList {
  const sessions = useSessionStore((s) => s.sessions);
  const rooms = useRoomStore((s) => s.rooms);
  const config = useAlertConfigStore((s) => s.config);
  const alerts = useAttentionStore((s) => s.alerts);
  const hidden = useAttentionStore((s) => s.hidden);
  const records = useAttentionStore((s) => s.records);
  const seenAt = useAttentionStore((s) => s.seenAt);

  const items = useMemo(
    () =>
      [
        ...waitingItems(sessions.values() as Iterable<InboxSession>, alerts, {
          alertOf: (s) => {
            const a = alertOf(s, rooms, config);
            return { level: a.level, outputs: a.outputs };
          },
          outputsOf: (level) => config.levels[level],
          seenAt,
        }),
        // Paired computers' shared sessions (Dec 21 2026), from the Mac's record.
        ...remoteWaitItems(records),
      ].sort((a, b) => b.since - a.since),
    [sessions, alerts, rooms, config, seenAt, records],
  );
  // Hidden here with ×, or by any device (the Mac's record).
  const hiddenEverywhere = useMemo(() => dismissedKeys(records), [records]);
  const visible = useMemo(() => items.filter((i) => !hidden.has(i.key) && !hiddenEverywhere.has(i.key)), [items, hidden, hiddenEverywhere]);
  const finished = useMemo(() => finishedItems(records, sessions, items), [records, sessions, items]);
  return { items, visible, finished };
}

export function useOpenFromBell(): (item: Pick<WaitItem, 'sessionId' | 'computerId' | 'computer'>) => void {
  const navigate = useNavigate();
  return useCallback((item) => {
    if (item.computerId) showRemoteSession(item.computerId, item.computer ?? 'Another computer', item.sessionId);
    else {
      useSessionStore.getState().selectSession(item.sessionId);
      useUiStore.getState().restoreDetailPanel();
    }
    navigate('/');
  }, [navigate]);
}

/** A bell's name and tooltip. */
export function bellLabel(waiting: number, finished: number): string {
  const waits = waiting === 0 ? 'Nothing waiting on you' : `${waiting} waiting on you`;
  return finished === 0 ? waits : `${waits}, ${finished} finished`;
}
