/**
 * focusParts — pieces every view of the calls focus panel shares (Dec 24 2026, voice-ui-spec Part 5): the groups hook,
 * an entry's state line and actions ([Handle], [📞 Call]), and the descendant tree with its "+N more" folds.
 */
import { useMemo, type KeyboardEvent } from 'react';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useCardOfCentral } from '@/hooks/useCardOfCentral';
import { buildFocusGroups, type FocusEntry, type FocusGroups, type FocusRow } from '@/lib/voice/callFocusTree';
import { callRowState } from '@/lib/voice/callPresence';
import { openCallSession } from '@/lib/voice/openCallSession';
import { sessionCallBlocker } from '@/lib/voice/sessionCall';
import { pageCanCall } from '@/lib/voice/desktopCall';
import { statusLabel } from '@/lib/sessionStatusStyle';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { PALETTE } from '@/lib/robotPalette';
import { PhoneIcon, TerminalIcon } from '@/components/ui/icons';
import type { Session } from '@/types';
import styles from '@/styles/modules/CallFocus.module.css';

export function useFocusGroups(): FocusGroups {
  const sessions = useSessionStore((s) => s.sessions);
  const calls = useVoiceCallStore((s) => s.calls);
  const expanded = useUiStore((s) => s.callFocusExpanded);
  const cardOfCentral = useCardOfCentral();
  return useMemo(() => buildFocusGroups({ sessions, calls, cardOfCentral, expanded }), [sessions, calls, cardOfCentral, expanded]);
}

/** A session's robot colour, as the 3D scene and the panel header paint it. */
export function robotColor(session: Session | null): string {
  if (!session) return PALETTE[0];
  return session.accentColor || PALETTE[(session.colorIndex ?? 0) % PALETTE.length];
}

export type EntryLook = 'live' | 'paused' | 'waiting' | 'starting' | 'idle';

/** What an entry shows under its title, and how its avatar looks. */
export function entryState(entry: FocusEntry, now: number): { look: EntryLook; text: string } {
  if (entry.call) {
    const row = callRowState(entry.call, now);
    if (row.kind === 'approval' || row.kind === 'input') return { look: 'waiting', text: row.text };
    if (row.kind === 'paused') return { look: 'paused', text: row.text };
    if (row.kind === 'starting') return { look: 'starting', text: row.text };
    return { look: 'live', text: row.text };
  }
  const s = entry.session;
  if (s && (s.status === 'approval' || s.status === 'input' || s.pendingRequest)) {
    return { look: 'waiting', text: s.status === 'approval' ? 'Needs your OK' : 'Waiting for you' };
  }
  return { look: 'idle', text: s ? statusLabel(s.status) : '' };
}

/** A click on an entry: a call becomes the live one (the panel stays); anything else opens its session. */
export function activateEntry(entry: FocusEntry): void {
  if (entry.call) {
    void useVoiceCallStore.getState().switchTo(entry.call.key);
    return;
  }
  if (entry.sessionId) openCallSession(entry.sessionId);
}

/** [Handle] for a waiting entry, [📞 Call] for a pinned one not in a call, and [Terminal] on every other entry with a
 *  session: it jumps to that session's TERMINAL tab without switching the live call (asked on a call, Dec 24 2026).
 *  A waiting entry's Handle already goes there, so it gets no second terminal button. */
export function EntryActions({ entry, look }: { entry: FocusEntry; look: EntryLook }) {
  const waiting = look === 'waiting' && entry.sessionId;
  const session = entry.session;
  const blocker = !entry.call && session ? (pageCanCall() ? sessionCallBlocker(session) : 'This page can’t use the microphone.') : null;
  return (
    <span className={styles.entryActions}>
      {waiting && (
        <button type="button" className={styles.handle} onClick={() => openCallSession(entry.sessionId as string, 'terminal')}
          aria-label={`Handle what ${entry.title} asks`}>
          Handle
        </button>
      )}
      {!waiting && entry.sessionId && (
        <button type="button" className={styles.termBtn} onClick={() => openCallSession(entry.sessionId as string, 'terminal')}
          aria-label={`Open ${entry.title}’s terminal`} title={`Open ${entry.title}’s terminal`}>
          <TerminalIcon width={13} height={13} /> Terminal
        </button>
      )}
      {!entry.call && session && (
        <button
          type="button"
          className={styles.callBtn}
          disabled={blocker !== null}
          title={blocker ?? `Call ${entry.title}. The live call pauses.`}
          aria-label={`Call ${entry.title}`}
          onClick={() => void useVoiceCallStore.getState().start({ sessionId: session.sessionId, title: sessionDisplayTitle(session) })}
        >
          <PhoneIcon width={13} height={13} /> Call
        </button>
      )}
    </span>
  );
}

/** The sessions below an entry: indented by depth, finished ones dimmed, "+N more" opens the fold (remembered). */
export function DescendantTree({ entry, compact = false }: { entry: FocusEntry; compact?: boolean }) {
  if (entry.rows.length === 0 && entry.hiddenFinished === 0) return null;
  return (
    <ul className={`${styles.tree}${compact ? ` ${styles.treeCompact}` : ''}`} aria-label={`Sessions under ${entry.title}`}>
      {entry.rows.map((row) => <TreeRow key={row.type === 'session' ? row.session.sessionId : `more:${row.parentId}`} row={row} />)}
      {entry.hiddenFinished > 0 && (
        <li className={styles.treeNote} style={{ '--depth': 1 } as React.CSSProperties}>
          +{entry.hiddenFinished} finished not shown
        </li>
      )}
    </ul>
  );
}

function TreeRow({ row }: { row: FocusRow }) {
  if (row.type === 'more') {
    return (
      <li className={styles.treeRow} style={{ '--depth': row.depth } as React.CSSProperties}>
        <button type="button" className={styles.more} data-focus-entry="" onClick={() => useUiStore.getState().toggleCallFocusExpanded(row.parentId)}>
          +{row.count} more
        </button>
      </li>
    );
  }
  const { session, depth, dimmed } = row;
  const title = sessionDisplayTitle(session);
  return (
    <li className={styles.treeRow} style={{ '--depth': depth } as React.CSSProperties} data-dimmed={dimmed || undefined}>
      <button type="button" className={styles.treeBtn} data-focus-entry="" onClick={() => openCallSession(session.sessionId)}
        aria-label={`${title}, ${statusLabel(session.status)}. Open it`} title={title}>
        <span className={styles.treeDot} style={{ background: robotColor(session) }} aria-hidden="true" />
        <span className={styles.treeTitle}>{title}</span>
        <span className={styles.treeState}>{statusLabel(session.status)}</span>
      </button>
    </li>
  );
}

/** Arrow keys move between the panel's entries (and their tree rows); Enter or Space activates the focused one. */
export function onEntryKeys(e: KeyboardEvent<HTMLElement>): void {
  const keys = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-focus-entry]:not(:disabled)'));
  if (items.length === 0) return;
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'Home' ? 0
    : e.key === 'End' ? items.length - 1
    : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? Math.min(items.length - 1, at + 1)
    : Math.max(0, at - 1);
  e.preventDefault();
  items[next]?.focus();
}
