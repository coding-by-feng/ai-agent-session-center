/**
 * queueBlockStore — why the Mac wouldn't send a session's next queued prompt, for the queue to say so.
 *
 * Kept by the window that fires the queue (queueRunner.ts) and never synced: any other window only knows that nothing
 * is being sent. A prompt that was typed and not taken is another matter: its item says so everywhere (`send`).
 */
import { create } from 'zustand';
import type { SendRefusal } from '@/lib/queueSend';

export interface QueueBlock {
  /** The item the Mac was asked for. The reason is over once this one leaves the queue. */
  itemId: number;
  why: SendRefusal;
}

interface QueueBlockState {
  blocks: ReadonlyMap<string, QueueBlock>;
}

export const useQueueBlockStore = create<QueueBlockState>(() => ({ blocks: new Map() }));

/** Set or clear one session's reason. True when that changed something. */
export function setQueueBlock(sessionId: string, block: QueueBlock | null): boolean {
  const { blocks } = useQueueBlockStore.getState();
  const old = blocks.get(sessionId) ?? null;
  if (old?.itemId === block?.itemId && old?.why === block?.why) return false;
  const next = new Map(blocks);
  if (block) next.set(sessionId, block);
  else next.delete(sessionId);
  useQueueBlockStore.setState({ blocks: next });
  return true;
}
