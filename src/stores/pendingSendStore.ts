/**
 * pendingSendStore — prompts sent from the chat composer that the transcript hasn't shown yet
 * (Dec 14 2026). The composer adds one per send and drops it when the send fails; ChatView draws
 * them (lib/chat/pendingSends decides which) and forgets those that are answered. Not persisted.
 */
import { create } from 'zustand';
import type { PendingSend } from '@/lib/chat/pendingSends';

interface PendingSendState {
  sends: Record<string, readonly PendingSend[]>;
  add: (sessionId: string, send: Omit<PendingSend, 'id' | 'at'>) => string;
  drop: (sessionId: string, id: string) => void;
  /** Keep only `ids` (those still waiting); stamp `seenInQueue` ones as seen in the queue now. */
  settle: (sessionId: string, ids: ReadonlySet<string>, seenInQueue: ReadonlySet<string>, now: number) => void;
}

/** A queued send's "seen in the queue" time moves at most this often, so settling never loops. */
const STAMP_EVERY_MS = 5_000;
let next = 0;
const EMPTY: readonly PendingSend[] = [];

export const usePendingSendStore = create<PendingSendState>((set) => ({
  sends: {},
  add: (sessionId, send) => {
    next += 1;
    const id = `pending-${Date.now()}-${next}`;
    set((s) => ({ sends: { ...s.sends, [sessionId]: [...(s.sends[sessionId] ?? EMPTY), { ...send, id, at: Date.now() }] } }));
    return id;
  },
  drop: (sessionId, id) =>
    set((s) => {
      const list = s.sends[sessionId];
      if (!list?.some((p) => p.id === id)) return s;
      return { sends: { ...s.sends, [sessionId]: list.filter((p) => p.id !== id) } };
    }),
  settle: (sessionId, ids, seenInQueue, now) =>
    set((s) => {
      const list = s.sends[sessionId];
      if (!list) return s;
      const kept = list.filter((p) => ids.has(p.id)).map((p) => (seenInQueue.has(p.id) && now - (p.seenInQueueAt ?? 0) > STAMP_EVERY_MS ? { ...p, seenInQueueAt: now } : p));
      const same = kept.length === list.length && kept.every((p, i) => p === list[i]);
      return same ? s : { sends: { ...s.sends, [sessionId]: kept } };
    }),
}));

export const NO_PENDING_SENDS = EMPTY;
