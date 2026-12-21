/**
 * RemoteCardActions — what a person here may do to another computer's shared session, on its strip card (plan Part B,
 * Dec 19 2026): Proceed (the amber P), pin, and kill, each drawn only when that computer's level for people allows it.
 *
 * The action group keeps its own space in the card, even when buttons are hidden on a mouse.
 * On touch all permitted actions stay visible. Kill still asks first and names the computer.
 */
import { useState } from 'react';
import IconButton from '@/components/ui/IconButton';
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
        <IconButton
          size="sm"
          tone="warning"
          className={styles.proceed}
          ariaLabel={`Proceed ${title} on ${computerName}`}
          label="Proceed"
          description="Type “proceed” there"
          aria-busy={busy === 'proceed' || undefined}
          disabled={busy !== null}
          onClick={() => void run('proceed')}
        >
          P
        </IconButton>
      )}
      {canPin && (
        <IconButton
          size="sm"
          className={row.pinned ? undefined : styles.reveal}
          ariaLabel={row.pinned ? `Unpin ${title} on ${computerName}` : `Pin ${title} on ${computerName}`}
          pressed={row.pinned}
          label={row.pinned ? 'Unpin there' : 'Pin there'}
          disabled={busy !== null}
          onClick={() => void run('pin', { pinned: !row.pinned })}
        >
          <PinIcon filled={row.pinned} aria-hidden="true" />
        </IconButton>
      )}
      {canKill && (
        <IconButton
          size="sm"
          tone="danger"
          className={`${styles.reveal} ${styles.kill}`}
          ariaLabel={`Kill ${title} on ${computerName}`}
          label={`Kill on ${computerName}…`}
          disabled={busy !== null}
          onClick={() => onKill({ computerId, computerName, sessionId: row.id, title })}
        >
          <SkullIcon aria-hidden="true" />
        </IconButton>
      )}
    </span>
  );
}
