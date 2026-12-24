/**
 * pendingSendStore — prompts sent from the chat that the transcript hasn't shown yet (Dec 14 2026). The sender adds one
 * once the Mac has the prompt and drops it when it went nowhere; ChatView draws them (lib/chat/pendingSends decides
 * which) and forgets those that are answered. Not persisted.
 */
import { create } from 'zustand';
import type { PendingSend } from '@/lib/chat/pendingSends';

interface PendingSendState {
  sends: Record<string, readonly PendingSend[]>;
  add: (sessionId: string, send: Omit<PendingSend, 'at'>) => void;
  drop: (sessionId: string, id: string) => void;
  /** Keep only `ids` (those still waiting). */
  settle: (sessionId: string, ids: ReadonlySet<string>) => void;
}

const EMPTY: readonly PendingSend[] = [];

export const usePendingSendStore = create<PendingSendState>((set) => {
  const keep = (sessionId: string, test: (send: PendingSend) => boolean) => set((s) => {
    const list = s.sends[sessionId] ?? EMPTY;
    const kept = list.filter(test);
    return kept.length === list.length ? s : { sends: { ...s.sends, [sessionId]: kept } };
  });
  return {
    sends: {},
    add: (sessionId, send) => set((s) => ({
      sends: { ...s.sends, [sessionId]: [...(s.sends[sessionId] ?? EMPTY).filter((p) => p.id !== send.id), { ...send, at: Date.now() }] },
    })),
    drop: (sessionId, id) => keep(sessionId, (p) => p.id !== id),
    settle: (sessionId, ids) => keep(sessionId, (p) => ids.has(p.id)),
  };
});

export const NO_PENDING_SENDS = EMPTY;
