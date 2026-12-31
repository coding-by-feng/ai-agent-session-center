/**
 * computerControlStore — what this window may do on each other computer, and those computers' shared sessions as their
 * Peer Control lists them (plan Part B, Dec 19 2026): pinned, the Proceed flag, the open dialog and the level that
 * computer's owner set for people here. The strip's remote cards and the remote panel read it; one poll per computer
 * while its frame is on screen (`useComputerControl`), never more than one call out per computer.
 */
import { create } from 'zustand';
import { ComputerActError, loadComputerSessions, type ComputerLevel, type ComputerRoom, type ComputerSessionRow, type ComputerStart } from '@/lib/computersApi';

export interface ComputerControl {
  level: ComputerLevel;
  rows: Readonly<Record<string, ComputerSessionRow>>;
  at: number;
  /** A team computer: where its grant lets this member start sessions. */
  start?: ComputerStart;
  /** Full control there: every session, shared or not. */
  full?: boolean;
  /** Its rooms in list order; absent from an older computer. */
  rooms?: readonly ComputerRoom[];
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

/** How long a computer's last list is kept while reads of it get no answer: six polls. */
const HOLD_MS = 30_000;
const NO_ANSWER = /^(failed|offline|http-5\d\d)$/;

export const useComputerControlStore = create<ComputerControlState>((set) => ({
  byComputer: {},
  errors: {},
  put: (computerId, control) => set((s) => ({
    byComputer: { ...s.byComputer, [computerId]: control },
    errors: Object.fromEntries(Object.entries(s.errors).filter(([id]) => id !== computerId)),
  })),
  fail: (computerId, code, message) => set((s) => ({
    // A read that got no answer says nothing about its sessions: keep the last list a while, or every hiccup would
    // take its room frames away and bring them back. A refusal is an answer.
    byComputer: NO_ANSWER.test(code) && Date.now() - (s.byComputer[computerId]?.at ?? 0) < HOLD_MS
      ? s.byComputer
      : Object.fromEntries(Object.entries(s.byComputer).filter(([id]) => id !== computerId)),
    errors: { ...s.errors, [computerId]: { code, message } },
  })),
  patchRow: (computerId, sessionId, patch) => set((s) => {
    const control = s.byComputer[computerId];
    const row = control?.rows[sessionId];
    if (!control || !row) return s;
    return { byComputer: { ...s.byComputer, [computerId]: { ...control, rows: { ...control.rows, [sessionId]: { ...row, ...patch } } } } };
  }),
}));

/** A change made here, laid over every read that began before that computer had it. */
interface RowChange {
  computerId: string;
  sessionId: string;
  patch: Partial<ComputerSessionRow>;
  /** The clock step at which it answered yes; null while it is still being asked. */
  settled: number | null;
}
let step = 0;
let changes: readonly RowChange[] = [];

/** Shows a change at once and asks (`ask`); a refusal puts back what the last read said. Never throws. */
export async function changeRow(row: ComputerSessionRow, computerId: string, patch: Partial<ComputerSessionRow>, ask: () => Promise<boolean>): Promise<void> {
  const change: RowChange = { computerId, sessionId: row.id, patch, settled: null };
  changes = [...changes, change];
  useComputerControlStore.getState().patchRow(computerId, row.id, patch);
  const done = await ask();
  if (done) {
    changes = changes.map((c) => (c === change ? { ...c, settled: ++step } : c));
  } else {
    changes = changes.filter((c) => c !== change);
    const before = Object.fromEntries(Object.keys(patch).map((key) => [key, row[key as keyof ComputerSessionRow]]));
    const later = changes.filter((c) => c.computerId === computerId && c.sessionId === row.id);
    useComputerControlStore.getState().patchRow(computerId, row.id, Object.assign({}, before, ...later.map((c) => c.patch)));
  }
  await refreshComputer(computerId, Date.now, true);
}

function withChanges(computerId: string, began: number, rows: Record<string, ComputerSessionRow>): Record<string, ComputerSessionRow> {
  changes = changes.filter((c) => c.computerId !== computerId || c.settled === null || c.settled > began);
  return changes
    .filter((c) => c.computerId === computerId && rows[c.sessionId])
    .reduce((all, c) => ({ ...all, [c.sessionId]: { ...all[c.sessionId], ...c.patch } }), rows);
}

const running = new Map<string, Promise<void>>();

/** Read one computer's sessions now, joining a read already out for it (`fresh`: after it, a new one). Never throws. */
export function refreshComputer(computerId: string, clock: () => number = Date.now, fresh = false): Promise<void> {
  const out = running.get(computerId);
  if (out) return fresh ? out.then(() => refreshComputer(computerId, clock)) : out;
  const began = ++step;
  const run = loadComputerSessions(computerId)
    .then((list) => {
      useComputerControlStore.getState().put(computerId, {
        level: list.level,
        rows: withChanges(computerId, began, Object.fromEntries(list.sessions.map((row) => [row.id, row]))),
        at: clock(),
        ...(list.full ? { full: true } : {}),
        ...(list.start ? { start: list.start } : {}),
        ...(list.rooms ? { rooms: list.rooms } : {}),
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
