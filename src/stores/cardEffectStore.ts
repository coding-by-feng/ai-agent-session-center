/**
 * cardEffectStore — the card effects on screen (Dec 29 2026, lib/cardEffect.ts): which cards shake now, the robot that
 * is out, the moments "Stop flashing" quieted (Dec 30 2026, lib/stopFlashing.ts; this window only), and this device's
 * switch for the whole list (the list's View menu; localStorage 'card-effects').
 */
import { create } from 'zustand';
import { flashOf, keepStopped, mergeRobot, SHAKE_MS, type CardRobotState, type Flash, type FlashSession, type RobotMoment } from '@/lib/cardEffect';
import type { CardEffect } from '@/lib/attention';

const KEY = 'card-effects';

export interface FiredMoment extends RobotMoment {
  effect: CardEffect;
}

interface CardEffectState {
  /** On unless switched off on this device. */
  on: boolean;
  /** The cards shaking now. */
  shaking: ReadonlySet<string>;
  robot: CardRobotState | null;
  /** The moments whose glow was stopped, by session. */
  stopped: ReadonlyMap<string, Flash>;
  setOn: (on: boolean) => void;
  fire: (moments: readonly FiredMoment[], now: number) => void;
  dismissRobot: () => void;
  /** Quiets these sessions until their next moment, and sends the robot home. */
  stop: (sessions: readonly FlashSession[]) => void;
  /** The sessions as they are now: a stopped moment that is over is forgotten. */
  trackStopped: (sessions: ReadonlyMap<string, FlashSession>) => void;
}

function load(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Reduced motion keeps the glow alone. */
function still(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

export const useCardEffectStore = create<CardEffectState>((set, get) => ({
  on: load(),
  shaking: new Set(),
  robot: null,
  stopped: new Map(),

  setOn: (on) => {
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {
      /* private mode: the choice lasts until the page reloads */
    }
    set(on ? { on } : { on, robot: null, shaking: new Set() });
  },

  fire: (moments, now) => {
    const live = moments.filter((m) => m.effect !== 'off');
    if (live.length === 0) return;
    // A new moment, or an Urgent reminder: the card glows again.
    const fired = new Set(live.map((m) => m.sessionId));
    if (live.some((m) => get().stopped.has(m.sessionId))) {
      set((s) => ({ stopped: new Map([...s.stopped].filter(([id]) => !fired.has(id))) }));
    }
    if (still()) return;
    const robots = live.filter((m) => m.effect === 'robot').map(({ sessionId, tone }) => ({ sessionId, tone }));
    set((s) => ({
      shaking: new Set([...s.shaking, ...live.map((m) => m.sessionId)]),
      robot: mergeRobot(s.robot, robots, now),
    }));
    for (const { sessionId } of live) {
      clearTimeout(timers.get(sessionId));
      timers.set(sessionId, setTimeout(() => {
        timers.delete(sessionId);
        const next = new Set(get().shaking);
        if (next.delete(sessionId)) set({ shaking: next });
      }, SHAKE_MS));
    }
  },

  dismissRobot: () => set({ robot: null }),

  stop: (sessions) => {
    if (sessions.length === 0) return;
    set((s) => ({
      stopped: new Map([...s.stopped, ...sessions.map((x): [string, Flash] => [x.sessionId, flashOf(x)])]),
      shaking: new Set(),
      robot: null,
    }));
  },

  trackStopped: (sessions) => {
    const next = keepStopped(get().stopped, sessions);
    if (next !== get().stopped) set({ stopped: next });
  },
}));
