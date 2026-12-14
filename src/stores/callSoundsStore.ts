// callSoundsStore.ts — whether a desktop voice call plays its thinking tick and "done" chime (Dec 9 2026).
// On by default; the corner call panel's 🔔 turns it off, kept in this browser's localStorage.
import { create } from 'zustand';

export const CALL_SOUNDS_KEY = 'call-sounds';

function readOn(): boolean {
  try {
    return globalThis.localStorage?.getItem(CALL_SOUNDS_KEY) !== 'off';
  } catch {
    return true;
  }
}

interface CallSoundsState {
  on: boolean;
  toggle(): void;
}

export const useCallSoundsStore = create<CallSoundsState>((set, get) => ({
  on: readOn(),
  toggle() {
    const on = !get().on;
    try {
      globalThis.localStorage?.setItem(CALL_SOUNDS_KEY, on ? 'on' : 'off');
    } catch {
      // Private window or blocked storage: the choice lasts this page only.
    }
    set({ on });
  },
}));
