/**
 * KeepAwakeControl — Settings' "Keep this computer awake" (AASC-16; three choices since Nov 27 2026): Off,
 * While an agent is busy, Always while AASC runs. The choice is the server's, saved in its server-config.json
 * (`GET` / `POST /api/config/keep-awake`), so a server with no window keeps it too; setup asks it first.
 *
 * The route answers this computer only, so a phone, a paired computer or any remote browser gets no answer
 * and this draws nothing. Lite's, under APPEARANCE: "Always" acts on its own, so Lite needs a way to turn it off.
 * Full has the same choice in ADVANCED ▸ POWER & MEMORY (PowerMemorySection).
 */
import { useId } from 'react';
import { useKeepAwake, type KeepAwakeMode } from '@/hooks/useKeepAwake';
import styles from '@/styles/modules/Settings.module.css';

const CHOICES: ReadonlyArray<{ mode: KeepAwakeMode; label: string }> = [
  { mode: 'off', label: 'Off' },
  { mode: 'busy', label: 'While an agent is busy' },
  { mode: 'always', label: 'Always, while AASC runs' },
];

export default function KeepAwakeControl() {
  const { mode, saving, error, choose } = useKeepAwake();
  const name = useId();

  if (mode === null) return null;

  return (
    <fieldset className={styles.keepAwakeSet} aria-busy={saving || undefined}>
      <legend><h4>Keep this computer awake</h4></legend>
      <p className={styles.settingsHint}>
        Stop this computer from sleeping on its own, so your phone and other computers can still reach it and get
        notifications. The screen can still turn off, and a closed laptop on battery may still sleep.
      </p>
      <div className={styles.keepAwakeChoices}>
        {CHOICES.map((c) => (
          <label key={c.mode} className={styles.keepAwakeChoice}>
            <input
              type="radio"
              name={name}
              value={c.mode}
              checked={mode === c.mode}
              disabled={saving}
              onChange={() => { void choose(c.mode); }}
            />
            <span>{c.label}</span>
          </label>
        ))}
      </div>
      {error && <p className={styles.keepAwakeError} role="alert">{error}</p>}
    </fieldset>
  );
}
