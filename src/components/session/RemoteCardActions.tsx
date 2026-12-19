/**
 * RemoteCardActions — what a person here may do to another computer's shared session, on its strip card (plan Part B,
 * Dec 19 2026): Proceed (the amber P), pin, and kill, each drawn only when that computer's level for people allows it.
 *
 *   ┌ ● Build fix ········ [P] 📌 ┊ ☠ ┐   P: Proceed flag (ask) · 📌 pin (act) · ☠ kill (manage), set 8px apart
 *   └ 4m ─────────────────────────────┘
 *
 * Laid over the card's corner (absolute), so a revealed control never moves anything (a touch reflow once deleted a
 * prompt). Pin and kill show on hover or focus; a pinned card keeps its filled pin, a card asking to proceed keeps P.
 * Kill asks first, naming the computer, and that computer ends only the card's own terminal.
 */
import { useState } from 'react';
import { PinIcon, SkullIcon } from '@/components/ui/icons';
import { levelAllows, type ComputerAction, type ComputerLevel, type ComputerSessionRow } from '@/lib/computersApi';
import { useComputerControlStore } from '@/stores/computerControlStore';
import { runRemoteAct } from './runRemoteAct';
import styles from '@/styles/modules/RemoteComputerFrames.module.css';

export interface KillTarget {
  computerId: string;
  computerName: string;
  sessionId: string;
  title: string;
}

interface Props {
  computerId: string;
  computerName: string;
  title: string;
  row: ComputerSessionRow;
  level: ComputerLevel;
  onKill: (target: KillTarget) => void;
}

export default function RemoteCardActions({ computerId, computerName, title, row, level, onKill }: Props) {
  const [busy, setBusy] = useState<ComputerAction | null>(null);
  const patchRow = useComputerControlStore((s) => s.patchRow);
  const canProceed = row.proceed && levelAllows(level, 'ask');
  const canPin = levelAllows(level, 'act');
  const canKill = levelAllows(level, 'manage');
  if (!canProceed && !canPin && !canKill) return null;

  const run = async (action: ComputerAction, args: Record<string, unknown> = {}) => {
    if (busy) return;
    setBusy(action);
    if (action === 'pin') patchRow(computerId, row.id, { pinned: args.pinned === true });
    if (action === 'proceed') patchRow(computerId, row.id, { proceed: false });
    const ok = await runRemoteAct(computerId, row.id, action, args);
    if (!ok && action === 'pin') patchRow(computerId, row.id, { pinned: !(args.pinned === true) });
    setBusy(null);
  };

  return (
    <span className={styles.cardActions} data-testid={`remote-actions-${row.id}`}>
      {canProceed && (
        <button
          type="button"
          className={`${styles.cardAction} ${styles.proceed}`}
          aria-label={`Proceed ${title} on ${computerName}`}
          title="Proceed: type “proceed” there"
          aria-busy={busy === 'proceed' || undefined}
          disabled={busy !== null}
          onClick={() => void run('proceed')}
        >
          P
        </button>
      )}
      {canPin && (
        <button
          type="button"
          className={`${styles.cardAction}${row.pinned ? ` ${styles.kept}` : ''}`}
          aria-label={row.pinned ? `Unpin ${title} on ${computerName}` : `Pin ${title} on ${computerName}`}
          aria-pressed={row.pinned}
          title={row.pinned ? 'Unpin there' : 'Pin there'}
          disabled={busy !== null}
          onClick={() => void run('pin', { pinned: !row.pinned })}
        >
          <PinIcon filled={row.pinned} aria-hidden="true" />
        </button>
      )}
      {canKill && (
        <button
          type="button"
          className={`${styles.cardAction} ${styles.kill}`}
          aria-label={`Kill ${title} on ${computerName}`}
          title={`Kill on ${computerName}…`}
          disabled={busy !== null}
          onClick={() => onKill({ computerId, computerName, sessionId: row.id, title })}
        >
          <SkullIcon aria-hidden="true" />
        </button>
      )}
    </span>
  );
}
