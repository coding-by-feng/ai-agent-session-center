/**
 * Which paired computer's session this window shows in its panel (Dec 3 2026), instead of opening that computer's
 * dashboard in a second window. Desktop Full only: it needs the relay (`electronAPI.remotes.relay`).
 *
 * Opening any of this computer's own sessions leaves the remote view (selectSession, from any card, the 3D scene,
 * ⌘E or a shortcut); so does a tab that closes the panel (deselectSession).
 */
import { create } from 'zustand';
import { useSessionStore } from './sessionStore';

export interface RemoteView {
  computerId: string;
  computerName: string;
  sessionId: string;
}

interface RemoteViewState {
  shown: RemoteView | null;
  /** Other computers' sessions shown here lately, newest first (plan Part B, D2): the RECENT frame lists them. */
  recent: RemoteView[];
  show: (view: RemoteView) => void;
  clear: () => void;
}

export const REMOTE_RECENT_MAX = 5;

export const useRemoteViewStore = create<RemoteViewState>((set) => ({
  shown: null,
  recent: [],
  show: (view) => set((s) => ({
    shown: { ...view },
    recent: [{ ...view }, ...s.recent.filter((r) => r.computerId !== view.computerId || r.sessionId !== view.sessionId)].slice(0, REMOTE_RECENT_MAX),
  })),
  clear: () => set((s) => (s.shown ? { shown: null } : s)),
}));

/**
 * Did this session-store change open one of this computer's sessions, or close the panel? `selectSession` always
 * writes a new `recentSelectedIds` (even for the session already open) and leaves `sessions` alone; a removal or a
 * re-key rewrites `recentSelectedIds` too, but always with a new `sessions` map, so it doesn't count.
 */
export function leavesRemoteView(
  next: { selectedSessionId: string | null; recentSelectedIds: string[]; sessions: unknown },
  prev: { selectedSessionId: string | null; recentSelectedIds: string[]; sessions: unknown },
): boolean {
  if (next.selectedSessionId === null) return prev.selectedSessionId !== null;
  return next.recentSelectedIds !== prev.recentSelectedIds && next.sessions === prev.sessions;
}

useSessionStore.subscribe((next, prev) => {
  if (leavesRemoteView(next, prev)) useRemoteViewStore.getState().clear();
});
