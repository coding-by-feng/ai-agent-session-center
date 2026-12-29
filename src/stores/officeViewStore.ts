/**
 * Where the 3D office's camera should go next: a one-line post box between the controls (the Rooms panel, the counts,
 * the map buttons) and the scene. Import-free of Three.js, because the Rooms panel also shows with 3D off.
 */
import { create } from 'zustand';

export type OfficeViewCommand =
  | { type: 'home' }
  | { type: 'room'; roomId: string }
  | { type: 'session'; sessionId: string }
  | { type: 'zoom'; factor: number }
  | { type: 'turn'; by: 1 | -1 };

interface OfficeViewStore {
  /** The last command and its number, so the same one twice still counts as two. */
  request: { id: number; command: OfficeViewCommand } | null;
  send: (command: OfficeViewCommand) => void;
}

export const useOfficeViewStore = create<OfficeViewStore>((set) => ({
  request: null,
  send: (command) => set((s) => ({ request: { id: (s.request?.id ?? 0) + 1, command } })),
}));
