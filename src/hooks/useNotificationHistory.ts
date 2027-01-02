/**
 * useNotificationHistory — the notifications center's History, a page at a time (Dec 21 2026). The bell's History
 * tab and the phone Inbox's History chip read it; each renders it its own way.
 */
import { plainError } from '@/lib/requestJson';
import { useCallback, useEffect, useState } from 'react';
import type { NotificationRecord } from '@/types/notification';
import { fetchNotificationHistory, type HistoryCursor, type HistoryFilter } from '@/lib/notificationsApi';
import { appendPage } from '@/lib/notificationHistory';

interface Loaded {
  /** The filter these records are for: while it differs from the current one, a read is out. */
  forKey: string;
  records: NotificationRecord[];
  more: boolean;
  next: HistoryCursor | null;
  error: string | null;
}

export interface NotificationHistoryView {
  records: NotificationRecord[];
  more: boolean;
  loading: boolean;
  error: string | null;
  loadMore: () => void;
  reload: () => void;
}

const keyOf = (f: HistoryFilter, round: number): string => `${f.kind ?? ''}|${f.computer ?? ''}|${round}`;

export function useNotificationHistory(filter: HistoryFilter): NotificationHistoryView {
  const [round, setRound] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>({ forKey: '', records: [], more: false, next: null, error: null });
  const [paging, setPaging] = useState(false);
  const key = keyOf(filter, round);
  const { kind, computer } = filter;

  useEffect(() => {
    let live = true;
    fetchNotificationHistory({ kind, computer })
      .then((page) => { if (live) setLoaded({ forKey: key, records: page.records, more: page.more, next: page.next, error: null }); })
      .catch((err: unknown) => {
        if (live) setLoaded({ forKey: key, records: [], more: false, next: null, error: plainError(err instanceof Error ? err.message : 'History could not be read') });
      });
    return () => { live = false; };
  }, [key, kind, computer]);

  const loadMore = useCallback(() => {
    const next = loaded.next;
    if (!next || paging) return;
    setPaging(true);
    fetchNotificationHistory({ kind, computer }, next)
      .then((page) => setLoaded((prev) => (prev.forKey === key
        ? { ...prev, records: appendPage(prev.records, page.records), more: page.more, next: page.next }
        : prev)))
      .catch((err: unknown) => setLoaded((prev) => ({ ...prev, error: plainError(err instanceof Error ? err.message : 'History could not be read') })))
      .finally(() => setPaging(false));
  }, [loaded.next, paging, kind, computer, key]);

  const reload = useCallback(() => setRound((r) => r + 1), []);
  const current = loaded.forKey === key;
  return {
    records: current ? loaded.records : [],
    more: current && loaded.more,
    loading: !current || paging,
    error: current ? loaded.error : null,
    loadMore,
    reload,
  };
}
