/**
 * DeviceSwitcher — the phone app's computers as a row at the top of Sessions (Dec 9 2026), instead of a button that
 * left for the app's "Your computers" page. The computer in use is first, marked, with the bar's old dot (green
 * online, amber reconnecting); another one's chip asks the app to open it (`?tap=1&open=<id>`). Only the phone app
 * hands this page the list (src/lib/chat/shellComputers.ts), so a phone browser never draws it.
 */
import { useState } from 'react';
import { useWsStore } from '@/stores/wsStore';
import { shellOpenComputerUrl, type ShellComputer } from '@/lib/chat/shellComputers';
import { useMoreToTheRight } from '@/hooks/useMoreToTheRight';
import styles from '@/styles/modules/mobile/DeviceSwitcher.module.css';

export interface DeviceSwitcherProps {
  computers: readonly ShellComputer[];
}

export default function DeviceSwitcher({ computers }: DeviceSwitcherProps) {
  const connected = useWsStore((s) => s.connected);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [rowRef, more] = useMoreToTheRight<HTMLDivElement>();
  const ordered = [...computers.filter((c) => c.current), ...computers.filter((c) => !c.current)];

  const open = (c: ShellComputer) => {
    const url = shellOpenComputerUrl(c.id);
    if (!url || leaving) return;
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
          aria-label={`Switch to ${c.name}`}
          aria-busy={leaving === c.id ? true : undefined}
          onClick={() => open(c)}
        >
          <span className={styles.pill}>
            <span className={styles.name}>{leaving === c.id ? `Opening ${c.name}…` : c.name}</span>
          </span>
        </button>
      )))}
    </div>
  );
}
