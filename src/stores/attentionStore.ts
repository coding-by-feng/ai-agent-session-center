/**
 * attentionStore — the header bell's state (Nov 26 2026): the alerts centrals raised (from the server: `GET /api/alerts`
 * after each connect, then every `alerts_update`, already cut for this device), the items the person hid with ×, when
 * each item was first seen, and the hint on screen. The rules are src/lib/attentionInbox.ts; useAttentionInbox drives
 * them.
 */
import { create } from 'zustand';
import type { Hint, WaitItem } from '@/lib/attentionInbox';
import { mergeHint, pruneHidden, recordKeyOf } from '@/lib/attentionInbox';
import { dismissNotification, dismissNotifications, fetchOpenNotifications } from '@/lib/notificationsApi';
import type { RaisedAlert } from '@/types';
import type { NotificationRecord } from '@/types/notification';

interface AttentionState {
  alerts: RaisedAlert[];
  /**
   * The Mac's open notification records (Dec 21 2026; `GET /api/notifications` after each connect, then every
   * `notifications_update`, cut for this device): paired computers' waits, and what any device hid with ×.
   */
  records: NotificationRecord[];
  /** Keys of items hidden with × in this window, until the Mac's record says so too (or the moment is over). */
  hidden: ReadonlySet<string>;
  /** When each listed item was first seen in this window. */
  seenAt: ReadonlyMap<string, number>;
  hint: Hint | null;
  setAlerts: (alerts: RaisedAlert[]) => void;
  setRecords: (records: NotificationRecord[]) => void;
  /** × on a row: hidden on every device until that moment is over; a central's alert is dismissed for everyone. */
  dismiss: (item: WaitItem) => void;
  /** Close a central's alert for every device (the bell's ×, the phone Inbox's Dismiss). */
  dismissAlert: (alertId: string) => void;
  /** Finished turns looked at, or cleared with ×: closed for every device. */
  markFinishedSeen: (keys: readonly string[]) => void;
  /** The items listed now: forget hides and first sightings of items that went, note the new ones. */
  track: (items: readonly WaitItem[], now: number) => void;
  showHint: (fresh: readonly WaitItem[], now: number) => void;
  clearHint: () => void;
}

/**
 * Finishes marked seen that the Mac has not heard of yet, each with the record that was looked at: a session's next
 * finish has the same key and a new record, and that one nobody has seen.
 */
const unsentSeen = new Map<string, string | undefined>();
const SEEN_RETRY_MS = 5_000;
const SEEN_RETRY_MAX_MS = 60_000;
let seenRetry: ReturnType<typeof setTimeout> | null = null;
let seenRetryMs = SEEN_RETRY_MS;

const sameSeen = (r: NotificationRecord): boolean => unsentSeen.has(r.key) && unsentSeen.get(r.key) === r.id;

/**
 * Tell the Mac which finishes were seen. Refused: its own list says what is still open. Out of reach: keep them and try
 * again, or they came back at the next reload (Jan 2 2027).
 */
async function sendSeen(keys: readonly string[]): Promise<void> {
  const ok = await dismissNotifications(keys);
  const open = ok ? null : await fetchOpenNotifications();
  if (!ok && !open) {
    retrySeenLater();
    return;
  }
  for (const key of keys) unsentSeen.delete(key);
  seenRetryMs = SEEN_RETRY_MS;
  if (open) useAttentionStore.getState().setRecords(open);
}

/** One timer for everything unsent, slower each time the Mac stays away. */
function retrySeenLater(): void {
  if (seenRetry) return;
  seenRetry = setTimeout(() => { seenRetry = null; void retrySeen(); }, seenRetryMs);
  seenRetryMs = Math.min(seenRetryMs * 2, SEEN_RETRY_MAX_MS);
}

/** Send only what is still open and still the finish that was looked at. */
async function retrySeen(): Promise<void> {
  const open = await fetchOpenNotifications();
  if (!open) {
    retrySeenLater();
    return;
  }
  const still = open.filter(sameSeen).map((r) => r.key);
  for (const key of [...unsentSeen.keys()]) if (!still.includes(key)) unsentSeen.delete(key);
  useAttentionStore.getState().setRecords(open);
  if (still.length > 0) await sendSeen(still);
  else seenRetryMs = SEEN_RETRY_MS;
}

export const useAttentionStore = create<AttentionState>((set, get) => ({
  alerts: [],
  records: [],
  hidden: new Set(),
  seenAt: new Map(),
  hint: null,

  setAlerts: (alerts) => set({ alerts: Array.isArray(alerts) ? alerts : [] }),

  setRecords: (records) => set({ records: Array.isArray(records) ? records.filter((r) => !sameSeen(r)) : [] }),

  dismiss: (item) => {
    const { hint } = get();
    const clearedHint = hint?.item.key === item.key ? { hint: null } : {};
    if (item.alertId) {
      if (clearedHint.hint === null) set(clearedHint);
      get().dismissAlert(item.alertId);
      return;
    }
    set((s) => ({ hidden: new Set([...s.hidden, item.key]), ...clearedHint }));
    // The Mac records it for every device; the next notifications_update confirms it.
    void dismissNotification(recordKeyOf(item));
  },

  dismissAlert: (id) => {
    set((s) => ({ alerts: s.alerts.filter((a) => a.id !== id) }));
    // Through the notifications center, so its History names this device; an alert it has no record of (an older
    // Mac) closes through the alerts route as before.
    void dismissNotification(`alert:${id}`).then((ok) => {
      if (ok) return;
      return fetch(`/api/alerts/${encodeURIComponent(id)}/dismiss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }).then(() => undefined);
    }).catch(() => { /* the next alerts_update says what the server has */ });
  },

  markFinishedSeen: (keys) => {
    if (keys.length === 0) return;
    const gone = new Set(keys);
    const ids = new Map(get().records.map((r) => [r.key, r.id]));
    for (const key of keys) unsentSeen.set(key, ids.get(key));
    set((s) => ({ records: s.records.filter((r) => !gone.has(r.key)) }));
    void sendSeen(keys);
  },

  track: (items, now) => {
    const { hidden, seenAt } = get();
    const nextHidden = pruneHidden(hidden, items);
    const keys = new Set(items.map((i) => i.key));
    let changed = seenAt.size !== keys.size || [...seenAt.keys()].some((k) => !keys.has(k));
    const nextSeen = new Map<string, number>();
    for (const key of keys) {
      const at = seenAt.get(key);
      if (at === undefined) changed = true;
      nextSeen.set(key, at ?? now);
    }
    if (!changed && nextHidden === hidden) return;
    set({ hidden: nextHidden, ...(changed ? { seenAt: nextSeen } : {}) });
  },

  showHint: (fresh, now) => {
    const next = mergeHint(get().hint, fresh, now);
    if (next !== get().hint) set({ hint: next });
  },

  clearHint: () => set({ hint: null }),
}));

/** Read the server's alerts once (after each connect: an `alerts_update` sent while the socket was down is not replayed). */
export async function fetchAlerts(): Promise<void> {
  try {
    const res = await fetch('/api/alerts', { method: 'GET' });
    if (!res.ok) return;
    const body = (await res.json()) as { alerts?: unknown } | null;
    if (body && Array.isArray(body.alerts)) useAttentionStore.getState().setAlerts(body.alerts as RaisedAlert[]);
  } catch {
    /* best-effort: the next alerts_update brings the list */
  }
}

/** Read the Mac's open notification records once (after each connect: an update sent while the socket was down is lost). */
export async function fetchNotificationRecords(): Promise<void> {
  const open = await fetchOpenNotifications();
  if (open) useAttentionStore.getState().setRecords(open);
}
