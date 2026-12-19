/**
 * computerControlStore — what this window may do on each other computer, and those computers' shared sessions as their
 * Peer Control lists them (plan Part B, Dec 19 2026): pinned, the Proceed flag, the open dialog and the level that
 * computer's owner set for people here. The strip's remote cards and the remote panel read it; one poll per computer
 * while its frame is on screen (`useComputerControl`), never more than one call out per computer.
 */
import { create } from 'zustand';
import { ComputerActError, loadComputerSessions, type ComputerLevel, type ComputerSessionRow, type ComputerStart } from '@/lib/computersApi';

export interface ComputerControl {
  level: ComputerLevel;
  rows: Readonly<Record<string, ComputerSessionRow>>;
  at: number;
  /** A team computer: where its grant lets this member start sessions. */
  start?: ComputerStart;
}

interface ComputerControlState {
  byComputer: Readonly<Record<string, ComputerControl>>;
  /** Why the last read failed, by computer (plain HTTP only, an older computer, offline): its cards stay read-only. */
  errors: Readonly<Record<string, { code: string; message: string }>>;
  put: (computerId: string, control: ComputerControl) => void;
  fail: (computerId: string, code: string, message: string) => void;
  /** A change this window just made, shown at once; the next read confirms or corrects it. */
  patchRow: (computerId: string, sessionId: string, patch: Partial<ComputerSessionRow>) => void;
}

export const useComputerControlStore = create<ComputerControlState>((set) => ({
  byComputer: {},
  errors: {},
  put: (computerId, control) => set((s) => ({
    byComputer: { ...s.byComputer, [computerId]: control },
    errors: Object.fromEntries(Object.entries(s.errors).filter(([id]) => id !== computerId)),
  })),
  fail: (computerId, code, message) => set((s) => ({
    byComputer: Object.fromEntries(Object.entries(s.byComputer).filter(([id]) => id !== computerId)),
    errors: { ...s.errors, [computerId]: { code, message } },
  })),
  patchRow: (computerId, sessionId, patch) => set((s) => {
    const control = s.byComputer[computerId];
    const row = control?.rows[sessionId];
    if (!control || !row) return s;
    return { byComputer: { ...s.byComputer, [computerId]: { ...control, rows: { ...control.rows, [sessionId]: { ...row, ...patch } } } } };
  }),
}));

const running = new Map<string, Promise<void>>();

/** Read one computer's sessions now, joining a read already out for it. Never throws. */
export function refreshComputer(computerId: string, clock: () => number = Date.now): Promise<void> {
  const out = running.get(computerId);
  if (out) return out;
  const run = loadComputerSessions(computerId)
    .then((list) => {
      useComputerControlStore.getState().put(computerId, {
        level: list.level,
        rows: Object.fromEntries(list.sessions.map((row) => [row.id, row])),
        at: clock(),
        ...(list.start ? { start: list.start } : {}),
      });
    })
    .catch((err: unknown) => {
      const code = err instanceof ComputerActError ? err.code : 'failed';
      useComputerControlStore.getState().fail(computerId, code, err instanceof Error ? err.message : String(err));
    })
    .finally(() => running.delete(computerId));
  running.set(computerId, run);
  return run;
}
