/**
 * EverySessionToolsSetting — "Give every session AASC tools" (Dec 10 2026), inside Settings → ADVANCED → Central
 * sessions, shown only while central sessions run. On (the default), every plain local session AASC launches gets the
 * `aasc` tools scoped to itself, so it can queue a prompt for itself or read its own card (server/mcp/launch.ts
 * `selfWiringFor`). Applies from the next session launched or restarted: no AASC restart. This Mac only (404 elsewhere).
 *
 * Reach (Dec 15 2026) is how far those tools go past the session's own card: itself, its project (the default) or every
 * session. It applies at once (server/mcp/selfReach.ts); typing into or opening a session still asks on an Allow card.
 */
import { useCallback, useEffect, useId, useState } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import styles from '@/styles/modules/Settings.module.css';
import type { EverySessionReach } from '@/types/central';

const ENDPOINT = '/api/every-session-setting';

const REACHES: readonly { reach: EverySessionReach; label: string }[] = [
  { reach: 'self', label: 'Itself' },
  { reach: 'project', label: 'Its project' },
  { reach: 'all', label: 'Every session' },
];

interface Answer { enabled?: unknown; reach?: unknown }
const reachOf = (data: Answer): EverySessionReach | null => REACHES.find((r) => r.reach === data.reach)?.reach ?? null;

async function put(body: { enabled: boolean } | { reach: EverySessionReach }): Promise<Answer> {
  const res = await fetch(ENDPOINT, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as Answer;
}

export default function EverySessionToolsSetting() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [reach, setReach] = useState<EverySessionReach | null>(null);
  const radioName = useId();
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(ENDPOINT)
      .then((r) => (r.ok ? (r.json() as Promise<Answer>) : null))
      .then((data) => {
        if (cancelled) return;
        if (data) {
          setEnabled(data.enabled === true);
          setReach(reachOf(data));
        } else setHidden(true);
      })
      .catch(() => { if (!cancelled) setHidden(true); });
    return () => { cancelled = true; };
  }, []);

  const toggle = useCallback(async (next: boolean) => {
    setBusy(true);
    try {
      const data = await put({ enabled: next });
      setEnabled(data.enabled === true);
      showToast(next ? 'New sessions get AASC tools' : 'New sessions start without AASC tools', 'success');
    } catch {
      showToast('Couldn’t change the setting. Try again.', 'error');
    } finally {
      setBusy(false);
    }
  }, []);

  const chooseReach = useCallback(async (next: EverySessionReach) => {
    setBusy(true);
    try {
      setReach(reachOf(await put({ reach: next })));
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
      {enabled && reach && (
        <fieldset className={styles.reachSet} aria-busy={busy || undefined}>
          <legend>Reach</legend>
          <div className={styles.reachChoices}>
            {REACHES.map((r) => (
              <label key={r.reach} className={styles.keepAwakeChoice}>
                <input
                  type="radio"
                  name={radioName}
                  value={r.reach}
                  checked={reach === r.reach}
                  disabled={busy}
                  onChange={() => void chooseReach(r.reach)}
                />
                <span>{r.label}</span>
              </label>
            ))}
          </div>
          <p className={styles.settingsHint}>
            Sessions it may read, queue for (paused), prompt or hand work to. You allow each prompt, task and new session.
          </p>
        </fieldset>
      )}
    </>
  );
}
