/**
 * DeviceSwitcher — the phone app's computers as a row at the top of Sessions (Dec 9 2026), instead of a button that
 * left for the app's "Your computers" page. The computer in use is first, marked, with the bar's old dot (green
 * online, amber reconnecting); another one's chip asks the app to open it (`?tap=1&open=<id>`). Only the phone app
 * hands this page the list (src/lib/chat/shellComputers.ts), so a phone browser never draws it.
 */
import { useEffect, useState } from 'react';
import { useWsStore } from '@/stores/wsStore';
import { shellOpenComputerUrl, type ShellComputer } from '@/lib/chat/shellComputers';
import { useMoreToTheRight } from '@/hooks/useMoreToTheRight';
import styles from '@/styles/modules/mobile/DeviceSwitcher.module.css';

/**
 * Dec 17 2026: since each computer's page stays loaded in its own view (Dec 16), a tap no longer unloads this page, so
 * "Opening X…" must let go by itself: when the page is shown again, or after OPEN_WAIT_MS with nothing having happened
 * (then "X didn't open" for OPEN_FAILED_MS). Before, it stayed forever and every chip ignored taps.
 */
export const OPEN_WAIT_MS = 8_000;
export const OPEN_FAILED_MS = 4_000;

export interface DeviceSwitcherProps {
  computers: readonly ShellComputer[];
}

export default function DeviceSwitcher({ computers }: DeviceSwitcherProps) {
  const connected = useWsStore((s) => s.connected);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  // Shown again (back from another computer's view, or the switch never left): the chip lets go.
  useEffect(() => {
    if (leaving === null) return undefined;
    const back = () => { if (document.visibilityState === 'visible') setLeaving(null); };
    const gone = window.setTimeout(() => {
      setFailed(leaving);
      setLeaving(null);
    }, OPEN_WAIT_MS);
    document.addEventListener('visibilitychange', back);
    window.addEventListener('pageshow', back);
    return () => {
      window.clearTimeout(gone);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('pageshow', back);
    };
  }, [leaving]);

  useEffect(() => {
    if (failed === null) return undefined;
    const t = window.setTimeout(() => setFailed(null), OPEN_FAILED_MS);
    return () => window.clearTimeout(t);
  }, [failed]);
  const [rowRef, more] = useMoreToTheRight<HTMLDivElement>();
  const ordered = [...computers.filter((c) => c.current), ...computers.filter((c) => !c.current)];

  const open = (c: ShellComputer) => {
    const url = shellOpenComputerUrl(c.id);
    if (!url || leaving === c.id) return;
    setFailed(null);
    setLeaving(c.id);
    window.location.assign(url);
  };

  return (
    <div ref={rowRef} className={styles.row} data-more={more ? '' : undefined} role="group" aria-label="Computers" data-testid="device-switcher">
      {ordered.map((c) => (c.current ? (
        <span
          key={c.id}
          className={styles.chip}
          aria-current="true"
          aria-label={`${c.name}, in use, ${connected ? 'online' : 'reconnecting'}`}
        >
          <span className={styles.pill}>
            <span className={styles.dot} data-online={connected ? '' : undefined} aria-hidden="true" />
            <span className={styles.name}>{c.name}</span>
          </span>
        </span>
      ) : (
        <button
          key={c.id}
          type="button"
          className={styles.chip}
          aria-label={c.needsYou ? `Switch to ${c.name}, ${c.needsYou} need you` : `Switch to ${c.name}`}
          aria-busy={leaving === c.id ? true : undefined}
          onClick={() => open(c)}
        >
          <span className={styles.pill}>
            <span className={styles.name}>
              {leaving === c.id ? `Opening ${c.name}…` : failed === c.id ? `${c.name} didn’t open` : c.name}
            </span>
            {!!c.needsYou && leaving !== c.id && failed !== c.id && (
              <span className={styles.count} aria-hidden="true">{c.needsYou}</span>
            )}
          </span>
        </button>
      )))}
      <span className={styles.srOnly} role="status" aria-live="polite">
        {failed === null ? '' : `${computers.find((c) => c.id === failed)?.name ?? 'The computer'} didn’t open`}
      </span>
    </div>
  );
}
