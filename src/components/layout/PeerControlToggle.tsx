/**
 * PeerControlToggle — a paired computer's row: what that computer may do to the sessions this computer shares
 * (peer control, Dec 8 2026; people and Manage, plan Part A, Dec 19 2026).
 *
 * Two choices on one ladder (decision D9), each level including the ones before it:
 *   People there   — a person at that computer's window, acting on a remote card in place
 *   Its centrals   — a global central (or a voice call) on that computer
 * The ladder: nothing → watch (read) → send prompts (ask) → change them: pin, rename, queue, answer, Esc (act) →
 * end, archive, restart or switch agent (manage). A computer paired through this account starts at people act,
 * centrals read; one paired by link at people read, centrals nothing (D4). Manage is never a default. "Last read"
 * shows when one last used it here. Never a session that is not shared.
 */
import { useId, useState } from 'react';
import NativeSelect, { type NativeSelectOption } from '@/components/ui/NativeSelect';
import { setPeerLevel, type PeerComputer, type PeerLevel } from '@/lib/peerControlApi';
import styles from '@/styles/modules/PhonePairing.module.css';

export const PEER_PEOPLE_LABEL = 'People there can';
export const PEER_CENTRALS_LABEL = 'Its centrals can';

const LADDER: readonly NativeSelectOption<PeerLevel>[] = [
  { value: 'off', label: 'Do nothing here' },
  { value: 'read', label: 'Watch shared sessions' },
  // Security review (L2): a prompt can be a command (`!…`, `/…`) that runs on this computer.
  { value: 'ask', label: '…and send prompts and commands' },
  { value: 'act', label: '…and pin, rename, queue, answer' },
  { value: 'manage', label: '…and end or restart them' },
];

function lastRead(at: number | null, now: number): string | null {
  if (at === null) return null;
  const min = Math.round((now - at) / 60_000);
  if (min < 1) return 'Last read just now';
  if (min < 60) return `Last read ${min} min ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `Last read ${h} h ago` : `Last read ${Math.round(h / 24)} d ago`;
}

interface Props {
  computer: PeerComputer;
  now: number;
  onChanged: () => void;
  onError: (message: string | null) => void;
}

export default function PeerControlToggle({ computer, now, onChanged, onError }: Props) {
  const [saving, setSaving] = useState(false);
  const peopleId = useId();
  const centralsId = useId();
  const detailId = useId();
  const people = computer.people ?? 'off';
  const used = computer.level !== 'off' || people !== 'off';
  const detail = used ? lastRead(computer.lastUsedAt, now) : null;

  const save = async (change: { level?: PeerLevel; people?: PeerLevel }) => {
    if (saving) return;
    setSaving(true);
    onError(null);
    try {
      await setPeerLevel(computer.computerId, change);
      onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <span className={styles.accountEnroll}>
      {/* An older server sends no people level: only the centrals' choice is drawn. */}
      {computer.people !== undefined && (
        <span className={styles.accountEnrollRow}>
          <label htmlFor={peopleId}>{PEER_PEOPLE_LABEL}</label>
          <NativeSelect
            id={peopleId}
            value={people}
            options={LADDER}
            disabled={saving}
            aria-busy={saving}
            onChange={(level) => void save({ people: level })}
          />
        </span>
      )}
      <span className={styles.accountEnrollRow}>
        <label htmlFor={centralsId}>{PEER_CENTRALS_LABEL}</label>
        <NativeSelect
          id={centralsId}
          value={computer.level}
          options={LADDER}
          disabled={saving}
          aria-busy={saving}
          aria-describedby={detail ? detailId : undefined}
          onChange={(level) => void save({ level })}
        />
      </span>
      {detail && <span id={detailId} className={styles.accountEnrollDetail}>{detail}</span>}
    </span>
  );
}
