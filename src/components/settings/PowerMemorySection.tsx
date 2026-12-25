/**
 * PowerMemorySection — Settings → ADVANCED "Power & memory" (Dec 26 2026): keep this computer awake (AASC-16) and
 * sleep idle sessions (Oct 28 2026), two dropdowns. Both are this computer's server's: any other device gets 404 for
 * each and sees nothing. Applies at once.
 *
 * A sleeping session's CLI is stopped and its card kept; opening it resumes the conversation. Which sessions never
 * sleep: server/sessionSleep.ts.
 */
import { useCallback, useEffect, useState } from 'react';
import Select from '@/components/ui/Select';
import { showToast } from '@/components/ui/ToastContainer';
import { useKeepAwake, type KeepAwakeMode } from '@/hooks/useKeepAwake';
import { SLEEP_CHOICES, sleepChoiceLabel } from '@/lib/sessionSleepChoices';
import styles from '@/styles/modules/Settings.module.css';

const SLEEP_ENDPOINT = '/api/session-sleep-setting';

const AWAKE_OPTIONS: Array<{ value: KeepAwakeMode; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'busy', label: 'While an agent is busy' },
  { value: 'always', label: 'Always, while AASC runs' },
];
const SLEEP_OPTIONS = SLEEP_CHOICES.map((m) => ({ value: String(m), label: sleepChoiceLabel(m) }));

function useSessionSleep() {
  const [minutes, setMinutes] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(SLEEP_ENDPOINT)
      .then((r) => (r.ok ? (r.json() as Promise<{ idleMinutes?: number }>) : null))
      .then((data) => { if (!cancelled && typeof data?.idleMinutes === 'number') setMinutes(data.idleMinutes); })
      .catch(() => { /* an older or unreachable server: show nothing */ });
    return () => { cancelled = true; };
  }, []);

  const choose = useCallback(async (value: string) => {
    const next = Number(value);
    try {
      const res = await fetch(SLEEP_ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idleMinutes: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setMinutes(next);
      showToast(next === 0 ? 'Idle sessions stay awake' : `Idle sessions sleep ${sleepChoiceLabel(next).toLowerCase()}`, 'success');
    } catch {
      showToast('Couldn’t change the sleep setting. Try again.', 'error');
    }
  }, []);

  return { minutes, choose };
}

export default function PowerMemorySection() {
  const awake = useKeepAwake();
  const sleep = useSessionSleep();
  if (awake.mode === null && sleep.minutes === null) return null;
  return (
    <div className={styles.section}>
      <h4>Power &amp; memory</h4>
      {awake.mode !== null && (
        <div className={styles.choiceField} aria-busy={awake.saving || undefined}>
          <span className={styles.choiceLabel}>Keep this computer awake</span>
          <Select
            className={styles.choiceSelect}
            ariaLabel="Keep this computer awake"
            value={awake.mode}
            onChange={(v) => { if (!awake.saving) void awake.choose(v as KeepAwakeMode); }}
            options={AWAKE_OPTIONS}
          />
          <p className={styles.settingsHint}>
            So your phone and other computers can still reach it. The screen can still turn off, and a closed laptop on
            battery may still sleep.
          </p>
          {awake.error && <p className={styles.keepAwakeError} role="alert">{awake.error}</p>}
        </div>
      )}
      {sleep.minutes !== null && (
        <div className={styles.choiceField}>
          <span className={styles.choiceLabel}>Sleep idle sessions</span>
          <Select
            className={styles.choiceSelect}
            ariaLabel="Sleep idle sessions"
            value={String(sleep.minutes)}
            onChange={(v) => void sleep.choose(v)}
            options={SLEEP_OPTIONS}
          />
          <p className={styles.settingsHint}>
            Frees about 250–300 MB for each session. The card stays; open it to resume the conversation. Pinned, busy,
            queued and central sessions never sleep.
          </p>
        </div>
      )}
    </div>
  );
}
