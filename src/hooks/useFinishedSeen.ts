/**
 * The two ends of "seen" for a finished turn (Dec 29 2026, lib/attentionInbox.ts `finishedItems`):
 *
 *   useFinishedSeen     marks the finish of the session on screen seen, on every device, while `visible()` says a person
 *                       can see it; looks again on focus and when the page shows
 *   useFinishedCleared  tells this window when a finish was seen or cleared elsewhere, so its own ✓ and green glow go too
 */
import { useEffect } from 'react';
import { useAttentionStore } from '@/stores/attentionStore';
import { unseenFinishIds, unseenFinishKeys } from '@/lib/attentionInbox';

/** A window on this computer: seen only while it has the keyboard. */
export const windowFocused = (): boolean => document.hasFocus();
/** A phone's web view: seen while it is on screen (it may never report focus). */
export const pageVisible = (): boolean => document.visibilityState === 'visible';

export function useFinishedSeen(sessionId: string | null, computerId: string | null, visible: () => boolean): void {
  useEffect(() => {
    if (!sessionId) return;
    // Refused by the Mac, a finish comes back with the refetched records: try it again when the person comes back, not
    // on that answer (it would ask forever). A session's next finish has a new time.
    let tried = new Set<string>();
    const look = () => {
      if (!visible()) return;
      const { records, markFinishedSeen } = useAttentionStore.getState();
      const mine = new Set(unseenFinishKeys(records, sessionId, computerId));
      const fresh = records.filter((r) => mine.has(r.key) && !tried.has(`${r.key}@${r.raisedAt}`));
      if (fresh.length === 0) return;
      tried = new Set([...tried, ...fresh.map((r) => `${r.key}@${r.raisedAt}`)]);
      markFinishedSeen(fresh.map((r) => r.key));
    };
    const lookAgain = () => {
      tried = new Set();
      look();
    };
    look();
    const unsubscribe = useAttentionStore.subscribe((now, prev) => {
      if (now.records !== prev.records) look();
    });
    window.addEventListener('focus', lookAgain);
    document.addEventListener('visibilitychange', lookAgain);
    return () => {
      unsubscribe();
      window.removeEventListener('focus', lookAgain);
      document.removeEventListener('visibilitychange', lookAgain);
    };
  }, [sessionId, computerId, visible]);
}

export function useFinishedCleared(computerId: string | null, onCleared: (sessionId: string) => void): void {
  useEffect(
    () =>
      useAttentionStore.subscribe((now, prev) => {
        if (now.records === prev.records) return;
        const open = unseenFinishIds(now.records, computerId);
        for (const id of unseenFinishIds(prev.records, computerId)) if (!open.has(id)) onCleared(id);
      }),
    [computerId, onCleared],
  );
}
