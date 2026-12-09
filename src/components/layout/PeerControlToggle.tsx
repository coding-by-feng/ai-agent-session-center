/**
 * PeerControlToggle — a paired computer's row: "Its centrals can read shared sessions" (peer control, Dec 8 2026).
 *
 * Off by default. On, a global central (and a voice call) on THAT computer may list the sessions this computer shares
 * with other devices and read one's last prompt, last answer and open request; nothing else, and never a session
 * that is not shared. When one last read here shows under the box. The same checkbox idiom and classes as the
 * account switch above it in this panel.
 */
import { useId, useState } from 'react';
import { setPeerLevel, type PeerComputer } from '@/lib/peerControlApi';
import styles from '@/styles/modules/PhonePairing.module.css';

export const PEER_TOGGLE_LABEL = 'Its centrals can read shared sessions';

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
  const detailId = useId();
  const detail = computer.level === 'read' ? lastRead(computer.lastUsedAt, now) : null;

  const toggle = async (on: boolean) => {
    if (saving) return;
    setSaving(true);
    onError(null);
    try {
      await setPeerLevel(computer.computerId, on ? 'read' : 'off');
      onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <span className={styles.accountEnroll}>
      <label className={styles.accountEnrollRow}>
        <input
          type="checkbox"
          checked={computer.level === 'read'}
          aria-busy={saving}
          disabled={saving}
          aria-describedby={detail ? detailId : undefined}
          onChange={(e) => void toggle(e.currentTarget.checked)}
        />
        <span>{PEER_TOGGLE_LABEL}</span>
      </label>
      {detail && <span id={detailId} className={styles.accountEnrollDetail}>{detail}</span>}
    </span>
  );
}
