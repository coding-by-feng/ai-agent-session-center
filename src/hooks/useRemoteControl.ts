/**
 * What this window may do to one of another computer's sessions, and its row as that computer lists it (plan Part B,
 * Dec 19 2026); read once when the panel opens, then kept fresh by the strip's poll.
 */
import { useEffect } from 'react';
import { computersAvailable } from '@/lib/computersApi';
import { refreshComputer, useComputerControlStore } from '@/stores/computerControlStore';

export function useRemoteControl(computerId: string, sessionId: string) {
  const level = useComputerControlStore((s) => s.byComputer[computerId]?.level ?? null);
  const row = useComputerControlStore((s) => s.byComputer[computerId]?.rows[sessionId] ?? null);
  useEffect(() => {
    if (computersAvailable()) void refreshComputer(computerId);
  }, [computerId]);
  return { level, row };
}
