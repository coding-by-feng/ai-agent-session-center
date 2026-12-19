/**
 * Keep the shown computers' Peer Control lists fresh (plan Part B, Dec 19 2026): one read when a frame appears, then
 * every POLL_MS while it stays on screen and the window is visible. Nothing in a window that can't act on other
 * computers (`computersAvailable`).
 */
import { useEffect } from 'react';
import { computersAvailable } from '@/lib/computersApi';
import { refreshComputer } from '@/stores/computerControlStore';

export const COMPUTER_POLL_MS = 5_000;

export function useComputerControl(computerIds: readonly string[]): void {
  const key = computerIds.join('\n');
  useEffect(() => {
    if (!computersAvailable() || key === '') return;
    const ids = key.split('\n');
    const tick = () => {
      if (document.visibilityState === 'hidden') return;
      for (const id of ids) void refreshComputer(id);
    };
    tick();
    const timer = setInterval(tick, COMPUTER_POLL_MS);
    return () => clearInterval(timer);
  }, [key]);
}
