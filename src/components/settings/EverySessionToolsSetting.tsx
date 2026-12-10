/**
 * EverySessionToolsSetting — "Give every session AASC tools" (Dec 10 2026), inside Settings → ADVANCED → Central
 * sessions, shown only while central sessions run. On (the default), every plain local session AASC launches gets the
 * `aasc` tools scoped to itself, so it can queue a prompt for itself or read its own card (server/mcp/launch.ts
 * `selfWiringFor`). Applies from the next session launched or restarted: no AASC restart. This Mac only (404 elsewhere).
 */
import { useCallback, useEffect, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import styles from '@/styles/modules/Settings.module.css';

const ENDPOINT = '/api/every-session-setting';

export default function EverySessionToolsSetting() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(ENDPOINT)
      .then((r) => (r.ok ? (r.json() as Promise<{ enabled?: unknown }>) : null))
      .then((data) => {
        if (cancelled) return;
        if (data) setEnabled(data.enabled === true);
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
      const data = (await res.json()) as { enabled?: unknown };
      setEnabled(data.enabled === true);
      showToast(next ? 'New sessions get AASC tools' : 'New sessions start without AASC tools', 'success');
    } catch {
      showToast('Couldn’t change the setting. Try again.', 'error');
    } finally {
      setBusy(false);
    }
  }, []);

  if (hidden) return null;
  return (
    <>
      <label className={styles.toggleLabel}>
        <input
          type="checkbox"
          checked={enabled === true}
          disabled={enabled === null || busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        <span className={styles.toggleSwitch} />
        <span>Give every session AASC tools</span>
      </label>
      <p className={styles.settingsHint}>
        Each session can queue prompts for itself and see the other sessions. From the next session you start.
      </p>
    </>
  );
}
