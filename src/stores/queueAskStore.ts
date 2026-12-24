/**
 * queueAskStore — the queue items this window is asking the Mac to send, until it answers (Dec 24 2026).
 *
 * A second press sends nothing twice, and the row says "Sending…" from the press on: over a slow link, with a photo to
 * carry, the Mac's own word (`send`, queueSend.ts) can take a while. The Mac may have the prompt already, so nothing
 * may change its words, merge it or move it away meanwhile. Never synced.
 */
import { create } from 'zustand';
import type { QueueItem } from '@/types/queue';

/** Who asks: a person's Send, or the queue itself (queueRunner.ts). */
type AskedBy = 'person' | 'queue';

interface QueueAskState {
  /** A person's: their row says so. */
  asked: ReadonlySet<number>;
  /** The queue's own. No row shows them: an item the Mac refuses is asked for again every few seconds. */
  askedByQueue: ReadonlySet<number>;
}

export const useQueueAskStore = create<QueueAskState>(() => ({ asked: new Set(), askedByQueue: new Set() }));

const NAME = { person: 'asked', queue: 'askedByQueue' } as const;

/** Take this item for one ask. False when a person asks for it already, or the queue asks twice. */
export function beginAsk(itemId: number, by: AskedBy = 'person'): boolean {
  const state = useQueueAskStore.getState();
  if (state.asked.has(itemId) || state[NAME[by]].has(itemId)) return false;
  useQueueAskStore.setState({ [NAME[by]]: new Set([...state[NAME[by]], itemId]) });
  return true;
}

export function endAsk(itemId: number, by: AskedBy = 'person'): void {
  useQueueAskStore.setState((s) => ({ [NAME[by]]: new Set([...s[NAME[by]]].filter((id) => id !== itemId)) }));
}

/** Is the Mac being asked for this item, by anyone here? */
export function isAsked(itemId: number): boolean {
  const { asked, askedByQueue } = useQueueAskStore.getState();
  return asked.has(itemId) || askedByQueue.has(itemId);
}

/** The item as its row shows it. */
export function asShown(item: QueueItem, asked: ReadonlySet<number>): QueueItem {
  return asked.has(item.id) ? { ...item, send: { id: 'asked', state: 'sending', at: 0 } } : item;
}
