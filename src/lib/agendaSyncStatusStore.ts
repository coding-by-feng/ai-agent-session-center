// agendaSyncStatusStore.ts — the agenda sync state AGENDA's ☁ button last read (Dec 19 2026).
// The button polls it; the empty AGENDA reads it here to offer the switch, so there is one poll.
// null = not read yet, unreadable, or not this Mac (the sync routes answer only this Mac).
import { create } from 'zustand';
import type { AgendaSyncStatus } from '@/types/agendaSync';

interface AgendaSyncStatusState {
  status: AgendaSyncStatus | null;
  setStatus: (status: AgendaSyncStatus | null) => void;
}

export const useAgendaSyncStatusStore = create<AgendaSyncStatusState>((set) => ({
  status: null,
  setStatus: (status) => set({ status }),
}));
