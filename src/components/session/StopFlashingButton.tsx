/**
 * StopFlashingButton — ✓✓ and a count beside the list's search box while cards flash (Dec 30 2026, Full and phones):
 * one press quiets them all (lib/stopFlashing.ts). Gone when nothing flashes.
 */
import { useCallback, useState, type MouseEvent } from 'react';
import Tooltip from '@/components/ui/Tooltip';
import { stopFlashing } from '@/lib/stopFlashing';
import type { Session } from '@/types';
import chipStyles from '@/styles/modules/Chip.module.css';
import styles from '@/styles/modules/StopFlashingButton.module.css';

interface Props {
  flashing: readonly Session[];
  /** A finished session was marked seen: takes this window's own mark away. */
  onSeen: (session: Session) => void;
  /** After a press from the keyboard, where focus goes: the button is gone. */
  onDone?: () => void;
  className?: string;
}

export default function StopFlashingButton({ flashing, onSeen, onDone, className }: Props) {
  const [said, setSaid] = useState('');
  const count = flashing.length;
  const what = `${count} flashing session${count === 1 ? '' : 's'}`;
  const press = useCallback((e: MouseEvent) => {
    stopFlashing(flashing, onSeen);
    setSaid(`Stopped ${what}`);
    if (e.detail === 0) onDone?.();
  }, [flashing, onSeen, onDone, what]);
  // The button is gone after a press, so a screen reader hears what it did.
  if (count === 0) return said ? <span className={chipStyles.srOnly} role="status">{said}</span> : null;
  const label = `Stop ${what}`;
  return (
    <Tooltip label={label} description="They flash again when they next finish or need you.">
      <button type="button" className={`${styles.button}${className ? ` ${className}` : ''}`} onClick={press} aria-label={label} data-testid="stop-flashing">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12.5l5 5L17 7" />
          <path d="M12.5 17l.5.5L23 7" />
        </svg>
        <span aria-hidden="true">{count > 99 ? '99+' : count}</span>
      </button>
    </Tooltip>
  );
}
