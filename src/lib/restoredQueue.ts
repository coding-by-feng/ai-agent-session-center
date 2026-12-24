/**
 * restoredQueue.ts — the queue a session gets when a saved workspace brings it back (Dec 24 2026).
 *
 * The saved workspace holds the queue of the time it was saved. After a crash the Mac's own copy is newer: prompts were
 * sent since, or added. So that one counts then.
 */
import { keptItemIds } from '@/lib/queueItemIds';
import { cutOffMark } from '@/lib/queueStep';
import { queueHeldSince, useQueueStore, type QueueItem } from '@/stores/queueStore';

/** What a saved workspace keeps of a queued prompt: all of it but where it was in a chain, and what it is timed for. */
export type SavedQueueItem = Pick<
  QueueItem,
  | 'text'
  | 'position'
  | 'createdAt'
  | 'images'
  | 'type'
  | 'intervalMs'
  | 'runAt'
  | 'beforeChain'
  | 'afterChain'
  | 'excludeWindows'
  | 'firstFireOfDay'
  | 'disabled'
  | 'totalFires'
  | 'send'
> & {
  /** Its id, so a restored item is the same item (src/lib/queueItemIds.ts). Absent in an older snapshot. */
  id?: number;
};

/** The parts of a saved session its queue is found by. */
interface SavedSession {
  originalSessionId: string;
  previousSessionIds?: string[];
  queueItems?: readonly SavedQueueItem[];
}

const DEFAULT_LOOP_MS = 60_000;

/** When a restored item is due: a loop counts a fresh interval, a schedule keeps its time, the others come first. */
function nextFireAt(item: SavedQueueItem, now: number): number {
  if (item.type === 'loop') {
    const interval = item.intervalMs;
    return now + (interval !== undefined && Number.isFinite(interval) && interval > 0 ? interval : DEFAULT_LOOP_MS);
  }
  return item.type === 'schedule' ? item.runAt ?? now + DEFAULT_LOOP_MS : 0;
}

/**
 * Saved prompts as the queue of the card `sessionId`, loops and schedules included. A chain starts over: it can't go on
 * in a fresh terminal. A prompt that was being sent waits for the person: nobody knows whether the agent took it.
 */
function restoredItems(saved: readonly SavedQueueItem[], sessionId: string, now: number): QueueItem[] {
  const ids = keptItemIds(saved, now);
  return saved.map((item, idx) => ({
    id: ids[idx],
    sessionId,
    text: item.text,
    position: item.position,
    createdAt: item.createdAt,
    images: item.images,
    type: item.type,
    intervalMs: item.intervalMs,
    runAt: item.runAt,
    beforeChain: item.beforeChain,
    afterChain: item.afterChain,
    excludeWindows: item.excludeWindows,
    firstFireOfDay: item.firstFireOfDay,
    disabled: item.disabled,
    totalFires: item.totalFires,
    nextFireAt: nextFireAt(item, now),
    ...(item.send ? { send: cutOffMark(item.send, now) } : {}),
  }));
}

/** The ids the Mac can hold a saved session's queue under: its card's, while no hook had named the session, and its own. */
function idsOf(saved: SavedSession): string[] {
  const cards = (saved.previousSessionIds ?? []).filter((id) => id.startsWith('term-')).reverse();
  return [...new Set([...cards, saved.originalSessionId])];
}

/** The queue to put back: the Mac's when it changed since the workspace was saved, or when the workspace knew of none. */
function queueOf(saved: SavedSession, savedAt: number): readonly SavedQueueItem[] {
  if (!saved.queueItems) return queueHeldSince(saved.originalSessionId, 0) ?? [];
  for (const id of idsOf(saved)) {
    const held = queueHeldSince(id, savedAt);
    if (held) return held;
  }
  return saved.queueItems;
}

/** Put a saved session's queue on its new card, in place of every older copy of it. */
export function restoreSessionQueue(saved: SavedSession, savedAt: number, sessionId: string): void {
  const store = useQueueStore.getState();
  const from = idsOf(saved);
  const items = restoredItems(queueOf(saved, savedAt), sessionId, Date.now());
  // Nothing to put back, and nothing that would come back by itself.
  if (items.length === 0 && !from.some((id) => (store.queues.get(id)?.length ?? 0) > 0)) return;
  store.restoreQueue(sessionId, items, from);
}
