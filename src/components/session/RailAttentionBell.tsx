/**
 * RailAttentionBell — a copy of the header's 🔔 in the left rail's Sessions header (Dec 23 2026, Full only): the same
 * count and the same "Waiting on you" list, so the rail shows what waits without looking up. The header bell stays and
 * stays the one that acts on a new moment (the hint bubble, an alert's sound and notification: useAttentionInbox);
 * this copy only reads, through the same pure rules (lib/attentionInbox.ts), so nothing sounds or pops up twice.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useInRouterContext, useNavigate } from 'react-router';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore } from '@/stores/roomStore';
import { useUiStore } from '@/stores/uiStore';
import { useAlertConfigStore } from '@/stores/alertConfigStore';
import { useAttentionStore } from '@/stores/attentionStore';
import { alertOf } from '@/lib/sessionAlertLevel';
import { waitingItems, type InboxSession, type WaitItem } from '@/lib/attentionInbox';
import { AttentionList } from '@/components/layout/AttentionPanels';
import headerStyles from '@/styles/modules/Header.module.css';
import bellStyles from '@/styles/modules/AttentionBell.module.css';
import styles from '@/styles/modules/DetailPanel.module.css';

function BellIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

/** What waits on the person, as the header bell counts it, without its side effects. */
function useWaitingItems(): WaitItem[] {
  const sessions = useSessionStore((s) => s.sessions);
  const rooms = useRoomStore((s) => s.rooms);
  const config = useAlertConfigStore((s) => s.config);
  const alerts = useAttentionStore((s) => s.alerts);
  const hidden = useAttentionStore((s) => s.hidden);
  const seenAt = useAttentionStore((s) => s.seenAt);
  return useMemo(
    () =>
      waitingItems(sessions.values() as Iterable<InboxSession>, alerts, {
        alertOf: (s) => {
          const a = alertOf(s, rooms, config);
          return { level: a.level, outputs: a.outputs };
        },
        outputsOf: (level) => config.levels[level],
        seenAt,
      }).filter((i) => !hidden.has(i.key)),
    [sessions, alerts, rooms, config, seenAt, hidden],
  );
}

/** Only inside the app's router: Open goes to LIVE (a bare render of the rail, as in its tests, has none). */
export default function RailAttentionBell() {
  return useInRouterContext() ? <RailBell /> : null;
}

function RailBell() {
  const items = useWaitingItems();
  const count = items.length;
  const [open, setOpen] = useState(false);
  const bellRef = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();

  const openItem = useCallback((item: WaitItem) => {
    useSessionStore.getState().selectSession(item.sessionId);
    useUiStore.getState().restoreDetailPanel();
    navigate('/');
    setOpen(false);
  }, [navigate]);
  const dismiss = useCallback((item: WaitItem) => useAttentionStore.getState().dismiss(item), []);
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) bellRef.current?.focus();
  }, []);

  const label = count === 0 ? 'Nothing waiting on you' : `${count} waiting on you`;
  return (
    <>
      <button
        ref={bellRef}
        type="button"
        className={`${headerStyles.headerIconBtn} ${bellStyles.bell} ${styles.railBell} ${open ? bellStyles.bellOpen : ''}`}
        onClick={() => setOpen((was) => !was)}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={label}
        data-testid="rail-attention-bell"
      >
        <BellIcon />
        {count > 0 && (
          <span className={bellStyles.count} aria-hidden="true">{count > 99 ? '99+' : count}</span>
        )}
      </button>
      {open && <AttentionList anchor={bellRef} items={items} onOpen={openItem} onDismiss={dismiss} onClose={close} />}
    </>
  );
}
