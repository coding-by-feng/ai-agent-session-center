/**
 * CentralChipRow — the rail's CENTRAL frame while every central is quiet (Dec 22 2026): one row of chips
 * (star + name) in place of a three-line card each. A central that works, waits on you, finished unseen
 * or is the one open goes back to cards for the whole frame, so nothing that needs you is ever a chip.
 *
 *   CENTRAL                     ▾  +
 *   [★ Agenda] [★ Cleaner] [★ Global]
 */
import type { Session } from '@/types';
import Tooltip from '@/components/ui/Tooltip';
import CentralBadge from './CentralBadge';
import styles from '@/styles/modules/DetailPanel.module.css';

export default function CentralChipRow({ sessions, onSwitch }: {
  sessions: readonly Session[];
  onSwitch: (id: string) => void;
}) {
  return (
    <div className={styles.centralChipRow} data-testid="central-chip-row">
      {sessions.map((s) => {
        const name = s.title || s.projectName || '(untitled)';
        return (
          <Tooltip key={s.sessionId} label={name} description="Idle. Click to open it." placement="right">
            <button type="button" className={styles.centralChip} onClick={() => onSwitch(s.sessionId)}>
              {s.central && <CentralBadge central={s.central} bare className={styles.sessionTabCentral} />}
              <span className={styles.centralChipName}>{name}</span>
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
