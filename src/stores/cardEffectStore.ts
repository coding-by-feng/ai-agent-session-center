/**
 * cardEffectStore — the card effects on screen (Dec 29 2026, lib/cardEffect.ts): which cards shake now, the robot that
 * is out, and this device's switch for the whole list (the list's View menu; localStorage 'card-effects').
 */
import { create } from 'zustand';
import { mergeRobot, SHAKE_MS, type CardRobotState, type RobotMoment } from '@/lib/cardEffect';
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
  setOn: (on: boolean) => void;
  fire: (moments: readonly FiredMoment[], now: number) => void;
  dismissRobot: () => void;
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
    if (live.length === 0 || still()) return;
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
}));
