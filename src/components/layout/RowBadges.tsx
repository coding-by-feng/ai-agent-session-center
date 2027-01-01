/**
 * RowBadges — the second line of a devices switcher row (Nov 27 2026): pills for state, connection and counts, then
 * the one reason they can't say. The row's sentence ("Online · Tailscale · 4 shared · 1 needs you") stays in the
 * markup for screen readers, and the pills are hidden from them, so nothing is read twice. A lone pill (or reason) that says
 * the whole sentence is the text itself.
 *
 * `detail` (Jan 2 2027) is why the state is what it is ("No address answered"): one status shows, and the pill is a
 * button that gives the rest on hover, and under the row when pressed.
 */
import { useId, useState } from 'react';
import Tooltip from '@/components/ui/Tooltip';
import type { RowBadge } from '@/lib/remoteComputerBadges';
import styles from '@/styles/modules/RowBadges.module.css';

export interface RowBadgesProps {
  badges: readonly RowBadge[];
  reason?: string | null;
  detail?: string | null;
  /** What the line says, read by screen readers in place of the pills. */
  sentence: string;
}

export default function RowBadges({ badges, reason = null, detail = null, sentence }: RowBadgesProps) {
  if (badges.length === 0 && !reason) return null;
  if (detail && badges.length === 1) return <StateWithDetail badge={badges[0]} detail={detail} />;
  // One piece that says the whole sentence ("Offline", "2 sessions", or only the words) is the text itself: no
  // hidden copy beside it.
  const pieces = [...badges.map((b) => b.label), ...(reason ? [reason] : [])];
  const pillIsSentence = pieces.length === 1 && pieces[0] === sentence;
  return (
    <span className={styles.line} data-testid="row-badges">
      {!pillIsSentence && <span className={styles.srOnly}>{sentence}</span>}
      <span className={styles.pills} aria-hidden={pillIsSentence ? undefined : true}>
        {badges.map((b) => (
          <span key={b.id} className={`${styles.pill} ${styles[b.tone] ?? ''}`} data-tone={b.tone}>{b.label}</span>
        ))}
        {reason && <span className={styles.reason}>{reason}</span>}
      </span>
    </span>
  );
}

function StateWithDetail({ badge, detail }: { badge: RowBadge; detail: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className={styles.line} data-testid="row-badges">
      <Tooltip label={badge.label} description={detail} disabled={open}>
        <button
          type="button"
          className={`${styles.pill} ${styles.pillButton} ${styles[badge.tone] ?? ''}`}
          data-tone={badge.tone}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={`${badge.label}: why`}
          onClick={() => setOpen((o) => !o)}
        >
          {badge.label}
        </button>
      </Tooltip>
      {open && <span id={id} className={`${styles.reason} ${styles.detail}`}>{detail}</span>}
    </span>
  );
}
