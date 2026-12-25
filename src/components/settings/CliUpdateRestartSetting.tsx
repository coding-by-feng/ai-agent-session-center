/**
 * CliUpdateRestartSetting — Settings → ADVANCED "Restart after a Claude Code update" (Dec 2 2026, by request).
 * On by default. When a session's terminal prints "Update installed · /restart to apply", AASC restarts
 * it through the toolbar Restart (same card, same conversation) once it is idle (server/cliUpdateRestart.ts).
 * This Mac only: any other device gets 404 and sees nothing. Applies at once.
 */
import { useCallback, useEffect, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import styles from '@/styles/modules/Settings.module.css';

const ENDPOINT = '/api/cli-update-restart-setting';

/** `inSection`: the switch alone, inside ADVANCED ▸ Agents. Lite shows it as its own section under APPEARANCE. */
export default function CliUpdateRestartSetting({ inSection = false }: { inSection?: boolean }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(ENDPOINT)
      .then((r) => (r.ok ? (r.json() as Promise<{ enabled?: boolean }>) : null))
      .then((data) => {
        if (cancelled) return;
        if (data && typeof data.enabled === 'boolean') setEnabled(data.enabled);
        else setHidden(true);
      })
      .catch(() => { if (!cancelled) setHidden(true); });
    return () => { cancelled = true; };
  }, []);

  const toggle = useCallback(async (next: boolean) => {
    setBusy(true);
    try {
      const res = await fetch(ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setEnabled(next);
      showToast(next ? 'Sessions restart after a Claude Code update' : 'Sessions wait for /restart after an update', 'success');
    } catch {
      showToast('Couldn’t change the update-restart setting. Try again.', 'error');
    } finally {
      setBusy(false);
    }
  }, []);

  if (hidden || enabled === null) return null;
  const toggleRow = (
    <label className={styles.toggleLabel}>
      <input
        type="checkbox"
        checked={enabled}
        disabled={busy}
        onChange={(e) => void toggle(e.target.checked)}
      />
      <span className={styles.toggleSwitch} />
      <span>{inSection ? 'Restart idle sessions after a Claude Code update, so they use it' : 'Restart idle sessions to apply an update'}</span>
    </label>
  );
  if (inSection) return toggleRow;
  return (
    <div className={styles.section}>
      <h4>Restart after a Claude Code update</h4>
      <p className={styles.settingsHint}>
        A session keeps the old Claude Code until it restarts. With this on, a session that shows
        “Update installed · /restart to apply” restarts by itself once it is idle, keeping its card and
        conversation.
      </p>
      {toggleRow}
    </div>
  );
}
