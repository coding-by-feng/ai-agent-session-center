/**
 * useRemoteStripData — the remote computers and their latest checks, for the session strip's computer frames
 * (Nov 29 2026).
 *
 * While `enabled` and the window is visible it reads the list and checks each allowed computer every 30 s, through
 * `checkShared`: a computer the devices switcher checked in the last 25 s is not asked again, and a check already out
 * is joined, so the strip never adds a second sign-in on top of the switcher's.
 */
import { useEffect, useMemo, useState } from 'react';
import { checkShared, useRemoteChecksStore } from '@/stores/remoteChecksStore';
import type { RemoteComputer, RemoteComputerCheck } from '@/types/electron';

const CHECK_EVERY_MS = 30_000;
/** A check younger than this is the strip's answer too. */
const FRESH_MS = 25_000;
const NONE: RemoteComputer[] = [];

export interface RemoteStripData {
  computers: RemoteComputer[];
  checks: Record<string, RemoteComputerCheck>;
}

export function useRemoteStripData(enabled: boolean): RemoteStripData {
  const api = enabled && typeof window !== 'undefined' ? window.electronAPI?.remotes : undefined;
  const [computers, setComputers] = useState<RemoteComputer[]>(NONE);
  const stored = useRemoteChecksStore((s) => s.checks);

  useEffect(() => {
    if (!api) return undefined;
    let alive = true;
    const round = async () => {
      if (document.visibilityState === 'hidden') return;
      let list: RemoteComputer[];
      try {
        list = await api.list();
      } catch {
        return; // the next round reads it again; the frames keep what they had
      }
      if (!alive) return;
      setComputers(list);
      useRemoteChecksStore.getState().setComputers(list);
      const now = Date.now();
      const known = useRemoteChecksStore.getState().checks;
      await Promise.all(list
        .filter((c) => c.status === 'active' && !(known[c.id] && now - known[c.id].at < FRESH_MS))
        .map((c) => checkShared(api, c.id)));
    };
    void round();
    const timer = setInterval(() => void round(), CHECK_EVERY_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void round(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [api]);

  const checks = useMemo(
    () => Object.fromEntries(Object.entries(stored).map(([id, s]) => [id, s.check])),
    [stored],
  );
  return { computers: api ? computers : NONE, checks };
}
