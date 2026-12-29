/**
 * RailAttentionBell — a copy of the header's 🔔 in the left rail's Sessions header (Dec 23 2026, Full only): the same
 * count and the same "Waiting on you" list, so the rail shows what waits without looking up. The header bell stays and
 * stays the one that acts on a new moment (the hint bubble, an alert's sound and notification: useAttentionInbox);
 * this copy only reads the same list (useBellList), so nothing sounds or pops up twice.
 */
import { useCallback, useRef, useState } from 'react';
import { useInRouterContext } from 'react-router';
import { useAttentionStore } from '@/stores/attentionStore';
import { bellLabel, useBellList, useOpenFromBell } from '@/hooks/useBellList';
import type { FinishedItem, WaitItem } from '@/lib/attentionInbox';
import { AttentionList, BellCount } from '@/components/layout/AttentionPanels';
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

/** Only inside the app's router: Open goes to LIVE (a bare render of the rail, as in its tests, has none). */
export default function RailAttentionBell() {
  return useInRouterContext() ? <RailBell /> : null;
}

function RailBell() {
  const { visible: items, finished } = useBellList();
  const openSession = useOpenFromBell();
  const [open, setOpen] = useState(false);
  const bellRef = useRef<HTMLButtonElement>(null);

  const openItem = useCallback((item: WaitItem | FinishedItem) => {
    openSession(item);
    setOpen(false);
  }, [openSession]);
  const dismiss = useCallback((item: WaitItem) => useAttentionStore.getState().dismiss(item), []);
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) bellRef.current?.focus();
  }, []);

  const label = bellLabel(items.length, finished.length);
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
        <BellCount waiting={items.length} finished={finished.length} />
      </button>
      {open && <AttentionList anchor={bellRef} items={items} finished={finished} onOpen={openItem} onDismiss={dismiss} onClose={close} />}
    </>
  );
}
