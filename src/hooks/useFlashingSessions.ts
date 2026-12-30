/**
 * useFlashingSessions — the sessions whose cards glow now (Dec 30 2026), by the cards' own rule (`isAlerting`, and not
 * quieted with "Stop flashing"): what StopFlashingButton counts and stops, folded or filtered-out cards included.
 */
import { useMemo } from 'react';
import { useAlertConfigStore } from '@/stores/alertConfigStore';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { useRoomStore } from '@/stores/roomStore';
import { isAlerting } from '@/lib/alertNotify';
import { cardEffectOf, stillStopped } from '@/lib/cardEffect';
import { alertOf } from '@/lib/sessionAlertLevel';
import type { Session } from '@/types';

export interface FlashingOptions {
  /** The session on screen: its card never glows. */
  openId: string | null;
  /** It finished and nobody looked at it here. */
  finishedUnseen: (session: Session) => boolean;
}

export function useFlashingSessions(sessions: readonly Session[], { openId, finishedUnseen }: FlashingOptions): Session[] {
  const rooms = useRoomStore((s) => s.rooms);
  const config = useAlertConfigStore((s) => s.config);
  const on = useCardEffectStore((s) => s.on);
  const stopped = useCardEffectStore((s) => s.stopped);
  return useMemo(
    () => sessions.filter((s) => !stillStopped(stopped.get(s.sessionId), s) && isAlerting(s, {
      isCurrent: s.sessionId === openId,
      finishedUnseen: finishedUnseen(s),
      glow: cardEffectOf(s, alertOf(s, rooms, config).outputs, on, false) !== 'off',
    })),
    [sessions, openId, finishedUnseen, rooms, config, on, stopped],
  );
}
