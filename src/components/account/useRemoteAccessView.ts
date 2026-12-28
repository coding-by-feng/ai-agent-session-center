/** This computer's Tailscale, and how each phone last reached it. Read every 15 s while the User Center is open. */
import { useCallback, useEffect, useState } from 'react';
import { cloudApi } from '@/lib/cloudApi';
import type { RemoteAccessView } from '@/types/remoteAccess';

const POLL_MS = 15_000;

export interface RemoteAccessState {
  view: RemoteAccessView | null;
  /** Ask Tailscale again now, rather than at its next look. */
  recheck: () => Promise<void>;
}

export function useRemoteAccessView(): RemoteAccessState {
  const [view, setView] = useState<RemoteAccessView | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const read = () => {
      cloudApi.remoteAccess(controller.signal).then(
        (next) => { if (!controller.signal.aborted) setView(next); },
        // The rows that need it leave it out until it answers.
        () => {},
      );
    };
    read();
    const timer = setInterval(read, POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);
  const recheck = useCallback(async () => {
    setView(await cloudApi.refreshRemoteAccess());
  }, []);
  return { view, recheck };
}
