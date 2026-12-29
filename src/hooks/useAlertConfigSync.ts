/**
 * useAlertConfigSync — loads the alert level table (Settings ▸ Sound ▸ Alert levels, `GET /api/alert-levels`) when
 * the main window starts and whenever it regains focus, so a change made in another window (a pop-out, another
 * browser) is picked up (Nov 25 2026). No central tool writes the table. There is no push for it: the table changes
 * rarely, by hand. Mounted in AppLayout and in the phone's Sessions list, which a phone app returning also re-reads.
 */
import { useEffect } from 'react';
import { useAlertConfigStore } from '@/stores/alertConfigStore';

export function useAlertConfigSync(): void {
  useEffect(() => {
    const load = () => { void useAlertConfigStore.getState().load(); };
    load();
    // A phone app coming back fires no focus, only a visibility change.
    const shown = () => { if (document.visibilityState === 'visible') load(); };
    window.addEventListener('focus', load);
    document.addEventListener('visibilitychange', shown);
    return () => {
      window.removeEventListener('focus', load);
      document.removeEventListener('visibilitychange', shown);
    };
  }, []);
}
