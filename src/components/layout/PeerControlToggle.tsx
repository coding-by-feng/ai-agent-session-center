/**
 * PeerControlToggle — a paired computer's row: "Its centrals can read shared sessions" (peer control, Dec 8 2026).
 *
 * Off by default. On, a global central (and a voice call) on THAT computer may list the sessions this computer shares
 * with other devices and read one's last prompt, last answer and open request; nothing else, and never a session
 * that is not shared. When one last read here shows under the box. The same checkbox idiom and classes as the
 * account switch above it in this panel.
 *
 * R2 (Dec 10 2026): with reading on, a second box, "…and ask them questions" (level `ask`): those centrals may also send
 * a shared session here a question or instruction, typed by this computer's own prompt rules, and read its answer.
 * Hidden while reading is off (it needs it); turning reading off turns asking off too.
 */
import { useId, useState } from 'react';
import { setPeerLevel, type PeerComputer, type PeerLevel } from '@/lib/peerControlApi';
import styles from '@/styles/modules/PhonePairing.module.css';

export const PEER_TOGGLE_LABEL = 'Its centrals can read shared sessions';
export const PEER_ASK_LABEL = '…and ask them questions';
/** R3 (Dec 15 2026): queue, Esc, title, remark, alert level and room of a shared session; never its dialogs. */
export const PEER_ACT_LABEL = '…and act on their sessions';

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
  const reads = computer.level !== 'off';
  const detail = reads ? lastRead(computer.lastUsedAt, now) : null;

  const save = async (level: PeerLevel) => {
    if (saving) return;
    setSaving(true);
    onError(null);
    try {
      await setPeerLevel(computer.computerId, level);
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
          checked={reads}
          aria-busy={saving}
          disabled={saving}
          aria-describedby={detail ? detailId : undefined}
          onChange={(e) => void save(e.currentTarget.checked ? 'read' : 'off')}
        />
        <span>{PEER_TOGGLE_LABEL}</span>
      </label>
      {reads && (
        <label className={styles.accountEnrollRow}>
          <input
            type="checkbox"
            checked={computer.level === 'ask' || computer.level === 'act'}
            aria-busy={saving}
            disabled={saving}
            onChange={(e) => void save(e.currentTarget.checked ? 'ask' : 'read')}
          />
          <span>{PEER_ASK_LABEL}</span>
        </label>
      )}
      {(computer.level === 'ask' || computer.level === 'act') && (
        <label className={styles.accountEnrollRow}>
          <input
            type="checkbox"
            checked={computer.level === 'act'}
            aria-busy={saving}
            disabled={saving}
            onChange={(e) => void save(e.currentTarget.checked ? 'act' : 'ask')}
          />
          <span>{PEER_ACT_LABEL}</span>
        </label>
      )}
      {detail && <span id={detailId} className={styles.accountEnrollDetail}>{detail}</span>}
    </span>
  );
}
