/**
 * EverySessionToolsSetting — "Give every session AASC tools" (Dec 10 2026), inside Settings → CENTRAL → Central
 * sessions, shown only while central sessions run. On (the default), every plain local session AASC launches gets the
 * `aasc` tools scoped to itself, so it can queue a prompt for itself or read its own card (server/mcp/launch.ts
 * `selfWiringFor`). Applies from the next session launched or restarted: no AASC restart. This Mac only (404 elsewhere).
 *
 * Reach (Dec 15 2026) is how far those tools go past the session's own card: itself, its project (the default) or every
 * session. It applies at once (server/mcp/selfReach.ts); typing into or opening a session still asks on an Allow card.
 *
 * Allow without asking (Dec 28 2026) takes those cards away, for these tools and for centrals, and gives each session
 * the tools that end, rename and file others (server/mcp/freehand.ts). It sets the reach to every session while it is on.
 * Off by default; turned on only on the Mac itself, so a dashboard elsewhere may be refused (its words are shown).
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

interface Answer { enabled?: unknown; reach?: unknown; allowWithoutAsking?: unknown }
const reachOf = (data: Answer): EverySessionReach | null => REACHES.find((r) => r.reach === data.reach)?.reach ?? null;

const FAILED = 'Couldn’t change the setting. Try again.';

async function put(body: { enabled: boolean } | { reach: EverySessionReach } | { allowWithoutAsking: boolean }): Promise<Answer> {
  const res = await fetch(ENDPOINT, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    // Refused for a reason the person can act on (only the Mac turns it on); anything else is the plain retry line.
    const said = res.status === 403 ? ((await res.json().catch(() => null)) as { error?: unknown } | null)?.error : null;
    throw new Error(typeof said === 'string' ? said : FAILED);
  }
  return (await res.json()) as Answer;
}

export default function EverySessionToolsSetting() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [reach, setReach] = useState<EverySessionReach | null>(null);
  const [free, setFree] = useState<boolean | null>(null);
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
          setFree(typeof data.allowWithoutAsking === 'boolean' ? data.allowWithoutAsking : null);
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

  const toggleFree = useCallback(async (next: boolean) => {
    setBusy(true);
    try {
      const data = await put({ allowWithoutAsking: next });
      setFree(data.allowWithoutAsking === true);
      setReach(reachOf(data));
      showToast(next ? 'On. Restart open sessions to give them the new tools.' : 'AASC asks you again', 'success');
    } catch (e) {
      showToast(e instanceof Error ? e.message : FAILED, 'error');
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
                  disabled={busy || free === true}
                  onChange={() => void chooseReach(r.reach)}
                />
                <span>{r.label}</span>
              </label>
            ))}
          </div>
          <p className={styles.settingsHint}>
            Sessions it may read, queue for (paused), prompt or hand work to.
            {free !== true && ' You allow each prompt, task and new session.'}
          </p>
        </fieldset>
      )}
      {free !== null && (
        <>
          <label className={styles.toggleLabel}>
            <input type="checkbox" checked={free} disabled={busy} onChange={(e) => void toggleFree(e.target.checked)} />
            <span className={styles.toggleSwitch} />
            <span>Allow without asking</span>
          </label>
          <p className={styles.settingsHint}>
            Sessions can create, message, rename, close and kill any session on this Mac, and delete notes and history.
            Cloud actions still ask.
          </p>
        </>
      )}
    </>
  );
}
