/**
 * CloudAgendaSync — the Cloud account dialog's "Agenda" card (Dec 8 2026): one switch that keeps this Mac's AGENDA
 * tasks in step with the signed-in account, and one line saying how that is going.
 *
 *   ┌ Agenda ─────────────────────────────────────────────┐
 *   │ [x] Sync the agenda with this account               │
 *   │ Synced 2 min ago                        [Sync now]  │
 *   └─────────────────────────────────────────────────────┘
 *
 * The first turn-on asks how this Mac's tasks meet the account's (merge, or the account's only). Off is the default
 * and turning it off keeps every task here. The Mac's server does the syncing (server/cloud/agendaSync.ts); this card
 * only reads its status. Full only: Lite has no AGENDA.
 */
import { useCallback, useEffect, useState } from 'react';
import Button from '@/components/ui/Button';
import { agendaSyncApi } from '@/lib/agendaSyncApi';
import { AGENDA_STATUS_POLL_MS, agendaSyncLine } from '@/lib/agendaSyncLine';
import type { AgendaSyncMode, AgendaSyncStatus } from '@/types/agendaSync';
import { useCloudSession } from './cloudSession';
import styles from '@/styles/modules/CloudResources.module.css';

export default function CloudAgendaSync() {
  const session = useCloudSession();
  const [status, setStatus] = useState<AgendaSyncStatus | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  const run = (work: () => Promise<AgendaSyncStatus>) => {
    setBusy(true);
    setError(null);
    work()
      .then((s) => {
        setStatus(s);
        setNow(Date.now());
        setChoosing(false);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Agenda sync failed.'))
      .finally(() => setBusy(false));
  };
  const enable = (mode: AgendaSyncMode) => run(() => agendaSyncApi.enable(mode));

  if (!status) return null;
  const on = status.state !== 'off';
  return (
    <section className={styles.card} aria-labelledby="agenda-sync-title">
      <h3 id="agenda-sync-title">Agenda</h3>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={on || choosing}
          disabled={busy || (!on && !signedIn)}
          onChange={(e) => {
            if (e.currentTarget.checked) setChoosing(true);
            else if (choosing) setChoosing(false);
            else run(agendaSyncApi.disable);
          }}
        />
        <span>Sync the agenda with this account</span>
      </label>
      {choosing && !on && (
        <div className={styles.banner} role="group" aria-label="How this Mac starts syncing">
          <p>This Mac already has tasks. How should it start?</p>
          <div className={styles.toolbar}>
            <Button variant="primary" disabled={busy} onClick={() => enable('merge')}>
              Merge
            </Button>
            <Button disabled={busy} onClick={() => enable('account')}>
              Use the account’s tasks
            </Button>
            <Button variant="quiet" disabled={busy} onClick={() => setChoosing(false)}>
              Cancel
            </Button>
          </div>
          <p className={styles.hint}>
            Merge uploads this Mac’s tasks and adds the account’s. “Use the account’s tasks” keeps this Mac’s here
            without uploading them.
          </p>
        </div>
      )}
      {!choosing && (
        <div className={styles.toolbar}>
          <p role="status">{agendaSyncLine(status, now)}</p>
          {on && signedIn && status.state !== 'unsupported' && (
            <Button size="sm" disabled={busy} onClick={() => run(agendaSyncApi.syncNow)}>
              Sync now
            </Button>
          )}
        </div>
      )}
      {!choosing && status.message && status.message !== agendaSyncLine(status, now) && (
        <p className={styles.hint}>{status.message}</p>
      )}
      {!signedIn && !on && <p className={styles.hint}>Sign in above to sync the agenda.</p>}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </section>
  );
}
