/**
 * Keeps the Getting started guide's ticks up to date (stores/firstRunGuideStore.ts)
 * from the main window's layout, which stays mounted while a session panel
 * hides the top bars and the board. Leaving LIVE for any other tab ticks Tabs.
 * Not in a pop-out (its own copy of the store would write stale progress) and
 * not in the phone app (no guide there).
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { trackGuideProgress, useFirstRunGuideStore } from '@/stores/firstRunGuideStore';
import { isNativeMobileApp } from '@/lib/platform';
import { isPopoutWindow } from '@/lib/windowRole';

const tracks = () => !isPopoutWindow() && !isNativeMobileApp();

export function useFirstRunGuideTracking(): void {
  const { pathname } = useLocation();
  useEffect(() => (tracks() ? trackGuideProgress() : undefined), []);
  useEffect(() => {
    if (pathname !== '/' && tracks()) useFirstRunGuideStore.getState().markDone('tabs');
  }, [pathname]);
}
