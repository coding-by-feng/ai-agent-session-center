/**
 * SessionSwitchOverlay — Cmd+Tab-style session switcher popup.
 * Hold Cmd (macOS) / Ctrl (other), tap E to cycle (or press Up / Down to move
 * either way), release to switch.
 * Escape or a row click cancels/commits without waiting for release.
 *
 * Mounted unconditionally in App.tsx, same pattern as GlobalSearchModal /
 * RestorePickerModal — visibility is entirely owned by useSessionSwitchHold,
 * this component just renders whatever it reports.
 */
import { useEffect, useRef } from 'react';
import { useSessionSwitchHold } from '@/hooks/useSessionSwitchHold';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { isMac } from '@/lib/shortcutKeys';
import { statusColor, statusLabel, statusOrCompacting } from '@/lib/sessionStatusStyle';
import { frameAge } from '@/lib/remoteStrip';
import { isAgentKind } from '@/lib/agentKinds';
import { switchItemKey, type RemoteSwitchItem } from '@/lib/sessionSwitchItems';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import type { Session } from '@/types';
import styles from '@/styles/modules/SessionSwitchOverlay.module.css';

const STATUS_LABELS: Record<string, string> = {
  idle: 'Idle',
  prompting: 'Prompting',
  working: 'Working',
  waiting: 'Waiting',
  approval: 'Approval',
  input: 'Input',
  ended: 'Disconnected',
  connecting: 'Connecting',
  compacting: 'Compacting',
  background: 'Working',
};

function sessionName(s: Session): string {
  return sessionDisplayTitle(s);
}

/** Another computer's shared session: keep its computer visible even between local rows. */
function RemoteRow({ item, now, highlighted, setRef, onCommit }: {
  item: RemoteSwitchItem;
  now: number;
  highlighted: boolean;
  setRef: (el: HTMLButtonElement | null) => void;
  onCommit: () => void;
}) {
  const { session, computerName } = item;
  const mark = launcherForKind(session.agent && isAgentKind(session.agent) ? session.agent : null);
  const separate = !window.electronAPI?.remotes?.relay;
  const age = session.lastActivityAt === null ? null : frameAge(now - session.lastActivityAt);
  const color = statusColor(session.status);
  return (
    <button
      ref={setRef}
      type="button"
      className={`${styles.row}${highlighted ? ` ${styles.rowHighlighted}` : ''}`}
      onClick={onCommit}
      onMouseDown={(e) => e.stopPropagation()}
      aria-label={`Open ${session.title} on ${computerName}${separate ? ' (opens its window)' : ''}`}
      aria-current={highlighted}
    >
      <span className={styles.dot} style={{ background: color, boxShadow: `0 0 5px ${color}` }} aria-hidden="true" />
      {mark && <span className={styles.mark} aria-hidden="true"><mark.Icon size={12} /></span>}
      <span className={styles.title} title={session.title}>{session.title}</span>
      <span className={styles.project} title={computerName}>{computerName}</span>
      {age && <span className={styles.project}>{age}</span>}
      <span className={styles.status}>{statusLabel(session.status)}</span>
      {separate && <span className={styles.opensWindow} aria-hidden="true" title="Opens that computer's window">↗</span>}
    </button>
  );
}

export default function SessionSwitchOverlay() {
  const { open, items, openedAt, highlightedIndex, commit, cancel } = useSessionSwitchHold();
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Keep the highlighted row visible: the list is viewport-capped and
  // scrollable (see .module.css), so cycling past the visible edge must
  // scroll it back into view rather than highlighting an off-screen row.
  useEffect(() => {
    if (!open) return;
    rowRefs.current[highlightedIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightedIndex]);

  if (!open) return null;

  return (
    <div className={styles.overlay} onMouseDown={cancel}>
      <div className={styles.panel} onMouseDown={(e) => e.stopPropagation()}>
        <div className={styles.header}>
          <span>SWITCH SESSION</span>
          <span className={styles.hint}>hold {isMac ? '⌘' : 'Ctrl'} &middot; tap E or ↑↓</span>
        </div>
        <div className={styles.list}>
          {items.map((item, index) => {
            const highlighted = index === highlightedIndex;
            const setRef = (el: HTMLButtonElement | null) => { rowRefs.current[index] = el; };
            if (item.kind === 'remote') {
              return (
                <RemoteRow key={switchItemKey(item)} item={item} now={openedAt} highlighted={highlighted}
                  setRef={setRef} onCommit={() => commit(index)} />
              );
            }
            const session = item.session;
            const shown = statusOrCompacting(session);
            const color = statusColor(shown);
            const name = sessionName(session);
            return (
              <button
                key={switchItemKey(item)}
                ref={setRef}
                type="button"
                className={`${styles.row}${highlighted ? ` ${styles.rowHighlighted}` : ''}`}
                onClick={() => commit(index)}
                // Stop the overlay's own onMouseDown (cancel) from also
                // firing on the way up — otherwise a plain click would close
                // the popup before its own commit ran.
                onMouseDown={(e) => e.stopPropagation()}
                aria-label={`Switch to ${name}`}
                aria-current={highlighted}
              >
                <span
                  className={styles.dot}
                  style={{ background: color, boxShadow: `0 0 5px ${color}` }}
                  aria-hidden="true"
                />
                <span className={styles.title}>{name}</span>
                {session.projectName && session.projectName !== session.title && (
                  <span className={styles.project}>{session.projectName}</span>
                )}
                <span className={styles.status}>
                  {STATUS_LABELS[shown] ?? shown}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
