/**
 * The Getting started guide's progress on this device (lib/firstRunGuide.ts):
 * which steps are done and whether it is closed, saved to
 * localStorage['first-run-guide'].
 *
 * `trackGuideProgress` ticks a step when the user really does it, however they
 * do it: a listed session (Start), any session opened (Open), a queued prompt
 * (Queue), a room (Room). The Tabs step is ticked by a route change
 * (hooks/useFirstRunGuideTracking.ts). Ticks stay: ending the session later
 * does not untick Open.
 */
import { create } from 'zustand';
import {
  activeGuideStepIds,
  GUIDE_STORAGE_KEY,
  isGuideComplete,
  readGuideRecord,
  writeGuideRecord,
  type GuideRecord,
  type GuideStepId,
} from '@/lib/firstRunGuide';
import { IS_LITE } from '@/lib/edition';
import { LIVE_HINT_STORAGE_KEY } from '@/lib/liveHint';
import { skillsStepOffered } from '@/lib/skillSuites';
import { isListedSession } from '@/lib/sessionSort';
import { useQueueStore } from './queueStore';
import { useRoomStore } from './roomStore';
import { useSessionStore } from './sessionStore';

interface FirstRunGuideState {
  closed: boolean;
  done: ReadonlySet<GuideStepId>;
  markDone: (id: GuideStepId) => void;
  /** ✕: closed for good on this device. */
  dismiss: () => void;
  /** The `?` panel's Getting started: open again, steps from the start. */
  reopen: () => void;
}

function save(record: GuideRecord): void {
  try {
    localStorage.setItem(GUIDE_STORAGE_KEY, writeGuideRecord(record));
  } catch {
    /* ignore — still applies for this visit */
  }
}

/** Has this device used AASC before? It retired the LIVE tip, or it has rooms. */
function usedBefore(): boolean {
  try {
    if (localStorage.getItem(LIVE_HINT_STORAGE_KEY) === '1') return true;
  } catch {
    /* unreadable storage: decide from the rooms alone */
  }
  return useRoomStore.getState().rooms.length > 0;
}

function initialState(): Pick<FirstRunGuideState, 'closed' | 'done'> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(GUIDE_STORAGE_KEY);
  } catch {
    /* treated as never decided */
  }
  const { record, isNew } = readGuideRecord(raw, raw === null && usedBefore());
  if (isNew) save(record);
  return { closed: record.closed, done: new Set(record.done) };
}

export const useFirstRunGuideStore = create<FirstRunGuideState>((set) => ({
  ...initialState(),
  markDone: (id) =>
    set((s) => {
      if (s.closed || s.done.has(id)) return s;
      const done = new Set(s.done).add(id);
      // Only the steps this guide shows (Dec 8 2026: Skills, once a suite ships).
      const closed = isGuideComplete(done, activeGuideStepIds(skillsStepOffered(IS_LITE)));
      save({ closed, done: [...done] });
      return { done, closed };
    }),
  dismiss: () =>
    set((s) => {
      save({ closed: true, done: [...s.done] });
      return { closed: true };
    }),
  reopen: () => {
    save({ closed: false, done: [] });
    set({ closed: false, done: new Set() });
  },
}));

function hasListedSession(): boolean {
  for (const s of useSessionStore.getState().sessions.values()) if (isListedSession(s)) return true;
  return false;
}

function hasQueuedPrompt(): boolean {
  for (const items of useQueueStore.getState().queues.values()) if (items.length > 0) return true;
  return false;
}

/** Tick the steps that are true now. Cheap when the guide is closed (most of the time). */
function checkSteps(): void {
  const { closed, done, markDone } = useFirstRunGuideStore.getState();
  if (closed) return;
  if (!done.has('start') && hasListedSession()) markDone('start');
  if (!done.has('open') && useSessionStore.getState().selectedSessionId !== null) markDone('open');
  if (!done.has('room') && useRoomStore.getState().rooms.length > 0) markDone('room');
  if (!done.has('queue') && hasQueuedPrompt()) markDone('queue');
}

/** Watch the stores for the four steps a store can see; returns the stop. */
export function trackGuideProgress(): () => void {
  checkSteps();
  const stops = [
    useSessionStore.subscribe(checkSteps),
    useRoomStore.subscribe(checkSteps),
    useQueueStore.subscribe(checkSteps),
    useFirstRunGuideStore.subscribe((s, prev) => {
      if (prev.closed && !s.closed) checkSteps();
    }),
  ];
  return () => stops.forEach((stop) => stop());
}
