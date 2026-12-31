/**
 * useCardEffects — shakes a session's card, and sends its robot out, when the session needs you or finishes (Dec 29
 * 2026, lib/cardEffect.ts). Mounted once: by CardEffects in the desktop's main window, by the phone's
 * Sessions screen. A moment must stand ALERT_NOTIFY_SETTLE_MS, as for notifications, and a first look never counts, so
 * opening AASC moves nothing, and neither does one "Stop flashing" quieted while it settled. `openId` is the session being looked at: its card stays still. Lite: nothing.
 */
import { useEffect, useRef } from 'react';
import { useSessionStore } from '@/stores/sessionStore';
import { ALERT_NOTIFY_SETTLE_MS, alertKind, newAlertMoments, type AlertKind, type AlertMoment } from '@/lib/alertNotify';
import { stillStopped } from '@/lib/cardEffect';
import { fireCardEffects, sessionCardEffect } from '@/lib/sessionCardEffect';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import type { Session } from '@/types';

export function useCardEffects({ openId, enabled }: { openId: string | null; enabled: boolean }): void {
  const open = useRef(openId);
  useEffect(() => {
    open.current = openId;
  }, [openId]);

  useEffect(() => {
    if (!enabled) return;
    let seen = new Map<string, AlertKind | null>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const settle = (moments: AlertMoment[]) => {
      const t = setTimeout(() => {
        timers.delete(t);
        const { sessions } = useSessionStore.getState();
        const { stopped } = useCardEffectStore.getState();
        const standing = moments.filter((m) => {
          const s = sessions.get(m.sessionId);
          return s !== undefined && alertKind(s) === m.kind && m.sessionId !== open.current
            && !stillStopped(stopped.get(m.sessionId), s);
        });
        fireCardEffects(standing, sessions, false);
      }, ALERT_NOTIFY_SETTLE_MS);
      timers.add(t);
    };
    const look = (sessions: Map<string, Session>) => {
      const result = newAlertMoments(seen, sessions.values(), (s) => sessionCardEffect(s, false) !== 'off');
      seen = result.seen;
      if (result.moments.length > 0) settle(result.moments);
    };
    look(useSessionStore.getState().sessions);
    const unsubscribe = useSessionStore.subscribe((now, prev) => {
      if (now.sessions !== prev.sessions) look(now.sessions);
    });
    return () => {
      unsubscribe();
      for (const t of timers) clearTimeout(t);
    };
  }, [enabled]);
}
