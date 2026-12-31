/**
 * remoteChecksStore — the latest check of each remote computer, shared by the devices switcher and the session
 * strip's computer frames (Nov 29 2026), and the strip's Computer filter.
 *
 * A check without an open window signs in to the remote, which keeps only its newest few sessions per computer, so
 * two lists checking the same computer at once must not each sign in: `checkShared` joins a check already out for
 * that computer, and both lists read the one answer (their counts agree).
 */
import { create } from 'zustand';
import { COMPUTER_FILTER_KEY, readComputerFilter, type ComputerFilter } from '@/lib/remoteStrip';
import type { RemoteComputer, RemoteComputerCheck, RemoteComputersAPI, RemoteResult } from '@/types/electron';

export interface StoredCheck {
  check: RemoteComputerCheck;
  /** When it answered (ms). */
  at: number;
}

interface RemoteChecksState {
  checks: Record<string, StoredCheck>;
  /** The computers as last listed by the strip, so the ⌘E switcher can name them without asking. */
  computers: RemoteComputer[];
  setComputers: (computers: RemoteComputer[]) => void;
  put: (id: string, check: RemoteComputerCheck, at: number) => void;
  forget: (id: string) => void;
}

/**
 * By computer id: raised when what was known about it is forgotten (the record was replaced or removed). A check out
 * from before is about the old record: it is not joined by a new ask, and its answer is not kept.
 */
const epochs = new Map<string, number>();
const epochOf = (id: string): number => epochs.get(id) ?? 0;

export const useRemoteChecksStore = create<RemoteChecksState>((set) => ({
  checks: {},
  computers: [],
  setComputers: (computers) => set({ computers }),
  put: (id, check, at) => set((s) => ({ checks: { ...s.checks, [id]: { check, at } } })),
  forget: (id) => set((s) => {
    epochs.set(id, epochOf(id) + 1);
    if (!(id in s.checks)) return s;
    return { checks: Object.fromEntries(Object.entries(s.checks).filter(([key]) => key !== id)) };
  }),
}));

/** A check that was refused or failed: never the same as nothing answering. */
function offline(message: string): RemoteComputerCheck {
  return { state: 'offline', via: null, sharedSessions: null, needsYou: null, sessions: null, message, refused: true };
}

/** Checks out, per API object (each test's fake is its own) and computer id. */
const outstanding = new WeakMap<RemoteComputersAPI, Map<string, Promise<RemoteResult<RemoteComputerCheck>>>>();

/**
 * One check of one computer, joined by any other ask for it while it is out. Never throws: a thrown check answers
 * `{ ok: false }`. The answer (a refusal as offline) goes into the store.
 */
export function checkShared(api: RemoteComputersAPI, id: string, clock: () => number = Date.now): Promise<RemoteResult<RemoteComputerCheck>> {
  let byId = outstanding.get(api);
  if (!byId) {
    byId = new Map();
    outstanding.set(api, byId);
  }
  const epoch = epochOf(id);
  const key = `${id}#${epoch}`;
  const running = byId.get(key);
  if (running) return running;
  const run = (async (): Promise<RemoteResult<RemoteComputerCheck>> => {
    let res: RemoteResult<RemoteComputerCheck>;
    try {
      res = await api.check(id);
    } catch (err) {
      res = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (epochOf(id) === epoch) useRemoteChecksStore.getState().put(id, res.ok ? res.data : offline(res.error), clock());
    return res;
  })().finally(() => byId.delete(key));
  byId.set(key, run);
  return run;
}

function readStoredFilter(): ComputerFilter {
  try {
    return readComputerFilter(localStorage.getItem(COMPUTER_FILTER_KEY));
  } catch {
    return 'all';
  }
}

interface ComputerFilterState {
  filter: ComputerFilter;
  setFilter: (filter: ComputerFilter) => void;
}

/** The strip's Computer filter, remembered across restarts. */
export const useComputerFilterStore = create<ComputerFilterState>((set) => ({
  filter: readStoredFilter(),
  setFilter: (filter) => {
    try {
      localStorage.setItem(COMPUTER_FILTER_KEY, filter);
    } catch {
      /* storage unavailable: the choice lasts this run */
    }
    set({ filter });
  },
}));
