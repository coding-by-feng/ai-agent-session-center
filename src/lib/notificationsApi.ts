/**
 * The notifications center's calls (Dec 21 2026, server/notifications/notificationsRouter.ts). The live list also
 * arrives on every `notifications_update`; History is read a page at a time.
 */
import type { NotificationKind, NotificationRecord } from '@/types/notification';

export const HISTORY_PAGE = 50;

/** Where the next page starts: the last row the Mac read (shown or not), time then id. */
export interface HistoryCursor {
  at: number;
  id: string;
}

export interface HistoryPage {
  records: NotificationRecord[];
  more: boolean;
  next: HistoryCursor | null;
}

const isCursor = (v: unknown): v is HistoryCursor =>
  !!v && typeof (v as HistoryCursor).at === 'number' && typeof (v as HistoryCursor).id === 'string';

export interface HistoryFilter {
  kind?: NotificationKind;
  /** A paired computer's id, or `local` for this Mac. */
  computer?: string;
}

const isRecordList = (v: unknown): v is NotificationRecord[] => Array.isArray(v);

/** The open records this device may see; null when the read failed. */
export async function fetchOpenNotifications(): Promise<NotificationRecord[] | null> {
  try {
    const res = await fetch('/api/notifications', { method: 'GET' });
    if (!res.ok) return null;
    const body = (await res.json()) as { open?: unknown } | null;
    return body && isRecordList(body.open) ? body.open : null;
  } catch {
    return null;
  }
}

/** One page of History from `before` back (newest first). Throws when the Mac can't be read. */
export async function fetchNotificationHistory(filter: HistoryFilter, before?: HistoryCursor | null): Promise<HistoryPage> {
  const q = new URLSearchParams({ state: 'history', limit: String(HISTORY_PAGE) });
  if (before) { q.set('before', String(before.at)); q.set('beforeId', before.id); }
  if (filter.kind) q.set('kind', filter.kind);
  if (filter.computer) q.set('computer', filter.computer);
  const res = await fetch(`/api/notifications?${q.toString()}`, { method: 'GET' });
  if (!res.ok) throw new Error(`History could not be read (${res.status})`);
  const body = (await res.json()) as { records?: unknown; more?: unknown; next?: unknown } | null;
  const records = body && isRecordList(body.records) ? body.records : [];
  const last = records.at(-1);
  // An older Mac sends no cursor: fall back to the last shown row.
  const next = isCursor(body?.next) ? body.next : last ? { at: last.endedAt ?? last.raisedAt, id: last.id } : null;
  return { records, more: body?.more === true, next };
}

/** × from this device, for every device. False when the Mac has no open record by that key. */
export const dismissNotification = (key: string): Promise<boolean> => postDismiss({ key });

/** The most keys one call takes (server NOTIFICATIONS_DISMISS_MAX). */
const DISMISS_BATCH = 200;

/** Finished turns seen, or the list's Clear all: closed for every device. False when any of it failed. */
export async function dismissNotifications(keys: readonly string[]): Promise<boolean> {
  let ok = true;
  for (let i = 0; i < keys.length; i += DISMISS_BATCH) {
    ok = (await postDismiss({ keys: keys.slice(i, i + DISMISS_BATCH) })) && ok;
  }
  return ok;
}

async function postDismiss(body: { key: string } | { keys: readonly string[] }): Promise<boolean> {
  try {
    const res = await fetch('/api/notifications/dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch {
    return false;
  }
}
