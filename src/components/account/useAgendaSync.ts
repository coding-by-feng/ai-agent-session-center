/** The agenda's sync, read every 15 s while the User Center is open. Null until read, or with no server for it. */
import { useEffect, useState } from 'react';
import { agendaSyncApi } from '@/lib/agendaSyncApi';
import { AGENDA_STATUS_POLL_MS } from '@/lib/agendaSyncLine';
import type { AgendaSyncStatus } from '@/types/agendaSync';

export function useAgendaSync(enabled: boolean): AgendaSyncStatus | null {
  const [status, setStatus] = useState<AgendaSyncStatus | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    const read = () => {
      agendaSyncApi.status(controller.signal).then(
        (next) => { if (!controller.signal.aborted) setStatus(next); },
        () => {},
      );
    };
    read();
    const timer = setInterval(read, AGENDA_STATUS_POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [enabled]);
  return enabled ? status : null;
}
