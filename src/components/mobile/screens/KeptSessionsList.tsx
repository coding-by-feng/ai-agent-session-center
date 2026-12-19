/**
 * KeptSessionsList — while the phone signs in and its socket opens, the Sessions list it saw last on this Mac
 * (plan Part C2, Dec 19 2026), marked with its age, read-only: the rows open nothing until the live list arrives and
 * replaces them. With no kept list, the connecting message (`children`) shows as before.
 *
 *   Connecting to your Mac…   Updated 3 min ago
 *   ● Release notes   agent-manager    Working
 *   ● Docs            website          Waiting
 */
import { useState, type ReactNode } from 'react';
import { readSessionsCache, updatedAgo } from '@/lib/phoneSessionsCache';
import { statusColor, statusLabel } from '@/lib/sessionStatusStyle';
import { ListRow, ListSection } from '../kit';
import styles from '@/styles/modules/mobile/KeptSessionsList.module.css';

export default function KeptSessionsList({ connected, children }: { connected: boolean; children: ReactNode }) {
  // Read once: the copy doesn't change while it is shown.
  const [kept] = useState(() => readSessionsCache());
  const [now] = useState(() => Date.now());
  if (!kept) return <>{children}</>;
  return (
    <div className={styles.kept} aria-busy="true" data-testid="kept-sessions">
      <p className={styles.status} role="status">
        <span>{connected ? 'Loading sessions…' : 'Connecting to your Mac…'}</span>
        <span className={styles.age}>{updatedAgo(kept.at, now)}</span>
      </p>
      <ListSection label="Sessions as last seen">
        {kept.rows.map((r) => (
          <ListRow
            key={r.sessionId}
            title={r.title}
            subtitle={r.projectName || undefined}
            value={statusLabel(r.status)}
            leading={<span className={styles.dot} style={{ background: statusColor(r.status) }} aria-hidden="true" />}
          />
        ))}
      </ListSection>
    </div>
  );
}
