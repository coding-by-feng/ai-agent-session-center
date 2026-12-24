/**
 * FullControlToggle — a paired phone's row: Full control (Dec 24 2026), the switch that lets that one phone run
 * commands, change files and change this computer's settings (server/mobile/fullControl.ts). Off for every phone at
 * first. The phone still has to unlock each time; "What it did" opens this computer's list of what it did.
 */
import { useId, useState } from 'react';
import Button from '@/components/ui/Button';
import { loadFullControl, setFullControl, type FullControlEntry, type PairedPhone } from '@/lib/mobilePairingApi';
import styles from '@/styles/modules/PhonePairing.module.css';

interface Props {
  phone: PairedPhone;
  onChanged: () => void;
  onError: (message: string | null) => void;
}

function when(at: number): string {
  return new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function FullControlToggle({ phone, onChanged, onError }: Props) {
  const [saving, setSaving] = useState(false);
  const [entries, setEntries] = useState<FullControlEntry[] | null>(null);
  const listId = useId();
  const used = phone.fullControlUsed === true;

  const run = async (action: () => Promise<void>) => {
    if (saving) return;
    setSaving(true);
    onError(null);
    try {
      await action();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <span className={styles.accountEnroll}>
      <span className={styles.fullControlHead}>
        <label className={styles.accountEnrollRow}>
          <input
            type="checkbox"
            checked={phone.fullControl === true}
            aria-busy={saving}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              void run(async () => {
                await setFullControl(phone.id, on);
                onChanged();
              });
            }}
          />
          <span>Full control</span>
        </label>
        {used && (
          <Button
            size="sm"
            variant="quiet"
            aria-expanded={entries !== null}
            aria-controls={entries ? listId : undefined}
            onClick={() => (entries ? setEntries(null) : void run(async () => setEntries(await loadFullControl(phone.id))))}
          >
            {entries ? 'Hide what it did' : 'What it did'}
          </Button>
        )}
      </span>
      {entries && (
        <ul id={listId} className={styles.fullControlList} aria-label={`What ${phone.label} did with Full control`} tabIndex={0}>
          {entries.map((entry, i) => (
            <li key={`${entry.at}-${i}`}>
              <time dateTime={new Date(entry.at).toISOString()}>{when(entry.at)}</time>
              <span>{entry.action}{entry.detail && <code>{entry.detail}</code>}</span>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
