/**
 * queueEdit.ts — save a queued prompt's edit form (Dec 24 2026).
 *
 * A prompt on its way to the agent keeps the words it was sent with, so a save over it is refused and said, and the
 * form stays open with what the person wrote. A prompt that left the queue while its form was open takes no words at
 * all: they are saved as a new one, which the form says beforehand (`LEFT_QUEUE_WORDS`).
 */
import { showToast } from '@/components/ui/ToastContainer';
import { freshItemId } from '@/lib/queueMerge';
import { isSending } from '@/lib/queueStep';
import { isAsked } from '@/stores/queueAskStore';
import { queueIdNow, useQueueStore, type QueueItem } from '@/stores/queueStore';

/** What a form says once its prompt has left the queue. */
export const LEFT_QUEUE_WORDS = 'This prompt has left the queue. Save adds your version as a new one';

/** The prompt a form is open on, as the queue has it now, under the id its session has now. Undefined once it left. */
export function itemNow(queues: ReadonlyMap<string, readonly QueueItem[]>, sessionId: string, itemId: number): QueueItem | undefined {
  return queues.get(queueIdNow(sessionId))?.find((it) => it.id === itemId);
}

/** A prompt that starts afresh, from one that had begun. */
function anew(item: QueueItem, over: Pick<QueueItem, 'id' | 'sessionId' | 'position'>): QueueItem {
  const fresh: QueueItem = { ...item, ...over, createdAt: Date.now() };
  for (const field of ['send', 'execState', 'execStepIdx', 'forceStart', 'lastFiredAt', 'totalFires'] as const) delete fresh[field];
  return fresh;
}

/** Save `patch` on `item`, the prompt the form was opened on. False when nothing was saved. */
export function saveQueueEdit(sessionId: string, item: QueueItem, patch: Partial<QueueItem>): boolean {
  const { queues, updateItem, add } = useQueueStore.getState();
  const id = queueIdNow(sessionId);
  const now = itemNow(queues, sessionId, item.id);
  if (now && (isSending(now) || isAsked(now.id))) {
    showToast('Not saved: this prompt is being sent', 'warning', 3500);
    return false;
  }
  if (now) updateItem(id, now.id, patch);
  else {
    const position = queues.get(id)?.length ?? 0;
    add(id, anew({ ...item, ...patch }, { id: freshItemId(Date.now(), ...queues.values()), sessionId: id, position }));
  }
  return true;
}
