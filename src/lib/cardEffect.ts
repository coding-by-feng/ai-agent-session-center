/**
 * @module cardEffect
 * What a session's card does when the session needs you or finishes (Dec 29 2026). Its alert level picks the effect
 * (attention.ts `card`): shake for half a second and glow until opened, or that plus the AASC robot jumping out of the
 * card and waving. Pure rules, driven by useCardEffects (a new moment) and useUrgentRepeat (a reminder):
 *
 *   cardEffectOf   the session's effect: its level's, unless this device's switch or the session's own is off
 *   cardToneOf     orange `needs` (an approval, a question, a proceed ask) or green `finished`
 *   mergeRobot     one robot at a time: moments that come while one is out fold into it ("+2 more")
 *   robotSpot      where it stands: on the card, or at the bottom of the list when the card is folded or scrolled away
 *   flashOf        the moment a card flashes for, and stillStopped whether "Stop flashing" (Dec 30 2026) still covers it:
 *                  until the session works again or asks something new
 *
 * Never for the session being looked at. Reduced motion keeps the glow alone. Lite has no card effects: there a Loud
 * or Urgent card keeps the amber ring it always had.
 */
import type { AlertLevelCarrier, AlertLevelOutputs, CardEffect } from './attention';
import type { AlertKind } from './alertNotify';
import { waitKindOf, type SessionWaitKind, type WaitKindSession } from './waitKind';

export const SHAKE_MS = 520;
export const ROBOT_SHOW_MS = 6_000;
/** The robot's box, with room for its wave. */
export const ROBOT_WIDTH = 56;
export const ROBOT_HEIGHT = 60;
const EDGE = 8;

export type CardTone = 'needs' | 'finished';

/** `on`: this device's switch for the whole list. */
export function cardEffectOf(session: Pick<AlertLevelCarrier, 'cardEffectOff'>, outputs: Pick<AlertLevelOutputs, 'card'>, on: boolean, lite: boolean): CardEffect {
  if (lite) return outputs.card === 'robot' ? 'shake' : 'off';
  if (!on || session.cardEffectOff === true) return 'off';
  return outputs.card;
}

export function cardToneOf(session: { status: string; pendingProceedAt?: number | null }): CardTone {
  if (session.status === 'approval' || session.status === 'input' || session.pendingProceedAt) return 'needs';
  return 'finished';
}

export interface CardRobotState {
  sessionId: string;
  tone: CardTone;
  /** Moments folded into this robot besides the one it names. */
  more: number;
  shownAt: number;
}

export interface RobotMoment {
  sessionId: string;
  tone: CardTone;
}

/** What needs you is named before what finished; among equals, the newest. */
export function mergeRobot(current: CardRobotState | null, fresh: readonly RobotMoment[], now: number): CardRobotState | null {
  if (fresh.length === 0) return current;
  const lead = [...fresh].reverse().find((m) => m.tone === 'needs') ?? fresh[fresh.length - 1];
  const out = current && now - current.shownAt < ROBOT_SHOW_MS ? current : null;
  const others = new Set(fresh.map((m) => m.sessionId));
  others.delete(lead.sessionId);
  // The one already out steps back unless what came is only a finish and it waits on you.
  if (out && out.tone === 'needs' && lead.tone === 'finished') {
    const added = new Set(fresh.map((m) => m.sessionId));
    added.delete(out.sessionId);
    return { ...out, more: out.more + added.size, shownAt: now };
  }
  const stepped = out ? out.more + (out.sessionId === lead.sessionId ? 0 : 1) : 0;
  return { ...lead, more: others.size + stepped, shownAt: now };
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface RobotSpot {
  left: number;
  top: number;
  /** Standing on its card, not at the bottom of the list. */
  onCard: boolean;
}

/** `card` is the session's card if one is drawn, `list` the visible part of the session list. */
export function robotSpot(card: Box | null, list: Box, view: { width: number; height: number }): RobotSpot {
  const middle = card ? (card.top + card.bottom) / 2 : 0;
  const onCard = card !== null && card.bottom > card.top && middle > list.top && middle < list.bottom && card.left < list.right && card.right > list.left;
  const right = (onCard ? Math.min(card.right, list.right) : list.right) - ROBOT_WIDTH - EDGE;
  const top = onCard ? card.top - ROBOT_HEIGHT + EDGE : list.bottom - ROBOT_HEIGHT - EDGE;
  return {
    left: Math.max(EDGE, Math.min(right, view.width - ROBOT_WIDTH - EDGE)),
    top: Math.max(EDGE, Math.min(top, view.height - ROBOT_HEIGHT - EDGE)),
    onCard,
  };
}

/** The moment as `AlertKind` says it, for a session that may ask you to proceed. */
export function toneOfMoment(kind: AlertKind, session: { pendingProceedAt?: number | null }): CardTone {
  return kind === 'done' && !session.pendingProceedAt ? 'finished' : 'needs';
}

// ---- Stop flashing (Dec 30 2026): one press takes the glow off every card that has it ----

/** The moment a card flashes for: a wait or a finished turn, dated when the session says so. */
export interface Flash {
  kind: SessionWaitKind | 'finished';
  /**
   * When it was asked: the wait's own time, or for a finish its prompt's, so a turn that ran while this window was
   * asleep or offline is a new moment. Null when unknown (an approval guessed from a timer).
   */
  askedAt: number | null;
}

export interface FlashSession extends WaitKindSession {
  sessionId: string;
  pendingRequest?: { kind: 'permission' | 'question' | 'plan'; tool: string; raisedAt?: number } | null;
  promptHistory?: ReadonlyArray<{ timestamp: number }>;
}

export function flashOf(s: FlashSession): Flash {
  const kind = waitKindOf(s);
  if (kind === null) return { kind: 'finished', askedAt: s.promptHistory?.at(-1)?.timestamp ?? null };
  return { kind, askedAt: (kind === 'proceed' ? s.pendingProceedAt : s.pendingRequest?.raisedAt) ?? null };
}

/** The stopped moment is still the one the session stands on. */
export function stillStopped(stopped: Flash | undefined, s: FlashSession): boolean {
  if (!stopped) return false;
  const now = flashOf(s);
  // An answered question: its request goes a moment before its status does.
  if (stopped.kind === 'question' && s.status === 'approval' && !s.pendingRequest) return true;
  if (now.kind !== stopped.kind) return false;
  if (now.kind === 'finished' && s.status !== 'waiting' && s.status !== 'idle') return false;
  return now.askedAt === null || stopped.askedAt === null || now.askedAt === stopped.askedAt;
}

/** Forgets the moments that are over, and dates one whose date has come since; the same map when nothing changed. */
export function keepStopped(stopped: ReadonlyMap<string, Flash>, sessions: ReadonlyMap<string, FlashSession>): ReadonlyMap<string, Flash> {
  let changed = false;
  const next = new Map<string, Flash>();
  for (const [id, flash] of stopped) {
    const s = sessions.get(id);
    if (!s || !stillStopped(flash, s)) {
      changed = true;
      continue;
    }
    const askedAt = flash.askedAt ?? flashOf(s).askedAt;
    if (askedAt !== flash.askedAt) changed = true;
    next.set(id, askedAt === flash.askedAt ? flash : { ...flash, askedAt });
  }
  return changed ? next : stopped;
}
