/**
 * useAttentionInbox — the header bell's list, and what a new moment does (Nov 26 2026). Used once, by AttentionBell in
 * the main window's header (Full only; a pop-out has no header, the phone its own screens).
 *
 * The list is useBellList, shared with the rail's copy of the bell. A finished turn never hints or sounds here: its
 * session's sound, notification and card effect say it. A moment that is new since the last look and still stands
 * after HINT_SETTLE_MS shows a hint, unless the person is looking at that session. A central's new alert also sounds
 * and notifies as its level says (src/lib/raisedAlerts.ts caps it by the session's own level): a session's own
 * question, approval and proceed ask already sound through the alarm engine and notify through
 * useAlertNotifications / useProceedNotifications, so they only hint here.
 */
import { useEffect, useRef } from 'react';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useAlertConfigStore } from '@/stores/alertConfigStore';
import { useAttentionStore } from '@/stores/attentionStore';
import { HINT_SETTLE_MS, newMoments, type WaitItem } from '@/lib/attentionInbox';
import { useBellList, type BellList } from './useBellList';
import { soundEngine } from '@/lib/soundEngine';
import type { AlertConfig } from '@/lib/attention';

/** The person is looking at this session now: the window has focus and its panel is open. */
function lookingAt(sessionId: string): boolean {
  if (typeof document === 'undefined' || !document.hasFocus()) return false;
  const selected = useSessionStore.getState().selectedSessionId;
  return selected === sessionId && !useUiStore.getState().detailPanelMinimized;
}

/** A central's new alert: its level's sound, and a desktop notification when the level notifies every moment. */
function announceAlert(item: WaitItem, config: AlertConfig): void {
  const outputs = config.levels[item.level];
  if (outputs.sound === 'loud') soundEngine.playLoud('bells');
  else if (outputs.sound === 'normal') soundEngine.play('inputNeeded');
  if (outputs.notify === 'all') {
    window.electronAPI?.notify?.({ sessionId: item.sessionId, title: item.title, body: item.detail })
      .catch(() => { /* no notification is not worth a toast */ });
  }
}

export function useAttentionInbox(): BellList {
  const list = useBellList();
  const { items, visible } = list;

  const latest = useRef<WaitItem[]>(visible);
  const prevKeys = useRef<ReadonlySet<string> | null>(null);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    latest.current = visible;
  }, [visible]);

  useEffect(() => {
    useAttentionStore.getState().track(items, Date.now());
    const fresh = newMoments(prevKeys.current, items);
    prevKeys.current = new Set(items.map((i) => i.key));
    if (fresh.length === 0) return;
    const keys = new Set(fresh.map((i) => i.key));
    const t = setTimeout(() => {
      timers.current.delete(t);
      const standing = latest.current.filter((i) => keys.has(i.key));
      const shown = standing.filter((i) => !lookingAt(i.sessionId));
      if (shown.length > 0) useAttentionStore.getState().showHint(shown, Date.now());
      const cfg = useAlertConfigStore.getState().config;
      for (const item of standing) if (item.kind === 'alert') announceAlert(item, cfg);
    }, HINT_SETTLE_MS);
    timers.current.add(t);
  }, [items]);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const t of pending) clearTimeout(t);
      pending.clear();
    };
  }, []);

  return list;
}
