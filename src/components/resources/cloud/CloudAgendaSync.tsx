/**
 * CloudAgendaSync — the Cloud account dialog's "Agenda" card (Dec 8 2026): one line saying how agenda sync is going.
 *
 *   ┌ Agenda ─────────────────────────────────────────────┐
 *   │ Synced 2 min ago                                    │
 *   └─────────────────────────────────────────────────────┘
 *
 * Dec 19 2026: no switch and no Sync now. The Mac's server syncs the agenda on its own whenever it is signed in
 * (server/cloud/agendaSync.ts): the first time it merges, a different account gets its own tasks only. This card only
 * reads its status. Full only: Lite has no AGENDA.
 */
import { useCallback, useEffect, useState } from 'react';
import { agendaSyncApi } from '@/lib/agendaSyncApi';
import { AGENDA_STATUS_POLL_MS, agendaSyncLine } from '@/lib/agendaSyncLine';
import type { AgendaSyncStatus } from '@/types/agendaSync';
import { useCloudSession } from './cloudSession';
import styles from '@/styles/modules/CloudResources.module.css';

export default function CloudAgendaSync() {
  const session = useCloudSession();
  const [status, setStatus] = useState<AgendaSyncStatus | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const signedIn = session.status.connection !== null && session.status.state !== 'revoked';

  const refresh = useCallback((signal?: AbortSignal) => {
    agendaSyncApi
      .status(signal)
      .then((s) => {
        setStatus(s);
        setNow(Date.now());
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const cut = new AbortController();
    refresh(cut.signal);
    const timer = setInterval(() => refresh(cut.signal), AGENDA_STATUS_POLL_MS);
    return () => {
      clearInterval(timer);
      cut.abort();
    };
  }, [refresh, session.status.connection]);

  if (!status) return null;
  const line = agendaSyncLine(status, now);
  return (
    <section className={styles.card} aria-labelledby="agenda-sync-title">
      <h3 id="agenda-sync-title">Agenda</h3>
      <p role="status">{signedIn ? line : 'Sign in above to sync the agenda.'}</p>
      {signedIn && status.message && status.message !== line && <p className={styles.hint}>{status.message}</p>}
    </section>
  );
}
