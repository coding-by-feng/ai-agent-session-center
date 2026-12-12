/**
 * The live "Compacting context · auto · 0:23" row (Dec 12 2026): sits at the end of the
 * conversation, before queued prompts, while the session compacts; the transcript's
 * "Context compacted" divider takes its place once compaction ends.
 */
import type { Session } from '@/types';
import { useWorkingStatus } from '../useWorkingStatus';
import styles from '@/styles/modules/mobile/ChatItems.module.css';

export default function CompactingRow({ session }: { session: Session }) {
  const status = useWorkingStatus(session);
  const label = [status.label, status.elapsed].filter(Boolean).join(' · ');
  return (
    <div className={styles.divider} role="status" aria-live="polite" data-testid="chat-compacting">
      <span className={styles.dividerLabel}>
        <span className={styles.compactingSpinner} aria-hidden="true" />
        {label}
      </span>
    </div>
  );
}
