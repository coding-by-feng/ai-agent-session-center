/**
 * sessionCardEffect — a session's card effect in this window (Dec 29 2026): lib/cardEffect.ts over the stores as they
 * are now. A phone paired to a Lite Mac runs that Mac's bundle but is not Lite, so `lite` is the caller's to say.
 */
import { IS_LITE } from './edition';
import { cardEffectOf, toneOfMoment } from './cardEffect';
import { sessionAlertOf } from './sessionAlertLevel';
import { useCardEffectStore, type FiredMoment } from '@/stores/cardEffectStore';
import type { AlertMoment } from './alertNotify';
import type { CardEffect } from './attention';
import type { Session } from '@/types';

export function sessionCardEffect(session: Session, lite = IS_LITE): CardEffect {
  return cardEffectOf(session, sessionAlertOf(session).outputs, useCardEffectStore.getState().on, lite);
}

/** The moments as their sessions' cards act them out; a session that is gone does nothing. */
export function fireCardEffects(moments: readonly AlertMoment[], sessions: ReadonlyMap<string, Session>, lite = IS_LITE): void {
  if (lite) return;
  const fired = moments.flatMap((m): FiredMoment[] => {
    const session = sessions.get(m.sessionId);
    if (!session || session.isFloating) return [];
    return [{ sessionId: m.sessionId, tone: toneOfMoment(m.kind, session), effect: sessionCardEffect(session, lite) }];
  });
  if (fired.length > 0) useCardEffectStore.getState().fire(fired, Date.now());
}
