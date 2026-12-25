/**
 * remoteRailStore — what the rail holds about another computer's list (Dec 25 2026): the rooms and projects its tag cloud
 * is narrowed to while that computer alone is shown, and the session whose Kill is being confirmed. Kept apart from
 * uiStore's own filters, whose ids are this computer's rooms. Not saved.
 */
import { useMemo } from 'react';
import { create } from 'zustand';

export interface KillTarget {
  computerId: string;
  computerName: string;
  sessionId: string;
  title: string;
}

const NONE: ReadonlySet<string> = new Set();

interface RemoteRailState {
  /** The computer the chosen chips belong to. */
  computerId: string | null;
  rooms: ReadonlySet<string>;
  projects: ReadonlySet<string>;
  killing: KillTarget | null;
  toggle: (computerId: string, kind: 'rooms' | 'projects', id: string) => void;
  clear: () => void;
  askKill: (target: KillTarget | null) => void;
}

export const useRemoteRailStore = create<RemoteRailState>((set) => ({
  computerId: null,
  rooms: NONE,
  projects: NONE,
  killing: null,
  toggle: (computerId, kind, id) => set((s) => {
    // Another computer's chips start afresh: its rooms are not the last one's.
    const base = s.computerId === computerId ? s : { rooms: NONE, projects: NONE };
    const chosen = base[kind];
    const next = chosen.has(id) ? [...chosen].filter((x) => x !== id) : [...chosen, id];
    return { computerId, rooms: base.rooms, projects: base.projects, [kind]: new Set(next) };
  }),
  clear: () => set({ rooms: NONE, projects: NONE }),
  askKill: (killing) => set({ killing }),
}));

/** The chips chosen for this computer (none while they belong to another). */
export function useRemoteTagFilter(computerId: string): { rooms: ReadonlySet<string>; projects: ReadonlySet<string> } {
  const mine = useRemoteRailStore((s) => s.computerId === computerId);
  const rooms = useRemoteRailStore((s) => s.rooms);
  const projects = useRemoteRailStore((s) => s.projects);
  return useMemo(() => (mine ? { rooms, projects } : { rooms: NONE, projects: NONE }), [mine, rooms, projects]);
}
