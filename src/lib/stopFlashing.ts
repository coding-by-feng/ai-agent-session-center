/**
 * stopFlashing — one press quiets every flashing card (Dec 30 2026, rules in lib/cardEffect.ts):
 *
 *   a finished turn  counts as seen on every device, as the bell's "Clear all"; `onSeen` takes this window's own ✓ away
 *   a wait           loses only its glow, in this window: its badge and its line in the bell stay, so no approval is lost
 *
 * A card flashes again at its next moment. The stopped moments are watched from here, not from a component, because
 * the phone's list unmounts while a session is open.
 */
import { useAttentionStore } from '@/stores/attentionStore';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { Session } from '@/types';
import { unseenFinishKeys } from './attentionInbox';
import { flashOf } from './cardEffect';

let unwatch: (() => void) | null = null;

/** Follows the sessions while anything is stopped. */
function watch(): void {
  if (unwatch) return;
  unwatch = useSessionStore.subscribe((now, prev) => {
    if (now.sessions === prev.sessions) return;
    useCardEffectStore.getState().trackStopped(now.sessions);
    if (useCardEffectStore.getState().stopped.size === 0) {
      unwatch?.();
      unwatch = null;
    }
  });
}

export function stopFlashing(flashing: readonly Session[], onSeen: (session: Session) => void): void {
  if (flashing.length === 0) return;
  useCardEffectStore.getState().stop(flashing);
  watch();
  const finished = flashing.filter((s) => flashOf(s).kind === 'finished');
  const { records, markFinishedSeen } = useAttentionStore.getState();
  markFinishedSeen(finished.flatMap((s) => unseenFinishKeys(records, s.sessionId)));
  for (const s of finished) onSeen(s);
}
