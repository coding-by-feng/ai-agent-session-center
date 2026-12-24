/**
 * @module notificationHistory
 * The notifications center's History (Dec 21 2026): how each record reads, grouped by day. The records come from the
 * Mac (server/notifications/, GET /api/notifications?state=history); the desktop bell and the phone Inbox both show
 * them through NotificationHistory.
 */
import type { NotificationKind, NotificationRecord } from '@/types/notification';
import { waitAge } from './attentionInbox';

export const KIND_LABEL: Readonly<Record<NotificationKind, string>> = {
  question: 'Question',
  approval: 'Approval',
  proceed: 'Proceed ask',
  alert: 'Alert',
  finished: 'Finished turn',
};

/** How it ended, in a few words: "answered on Pixel 9 after 2m", "moved on after 4m"; empty for a finished turn (its detail says it). */
export function endLabel(r: NotificationRecord): string {
  const after = r.endedAt !== null && r.kind !== 'finished' ? ` after ${waitAge(r.raisedAt, r.endedAt)}` : '';
  const on = (who: string | null) => (who ? ` on ${who}` : '');
  let text: string;
  switch (r.end) {
    case 'finished': text = ''; break;
    case 'answered': text = `answered${on(r.endedBy)}${after}`; break;
    case 'dismissed': text = `dismissed${on(r.endedBy ?? r.dismissedBy)}${after}`; break;
    case 'expired': text = `expired${after}`; break;
    case 'cleared': text = `moved on${after}`; break;
    default: text = r.endedAt === null ? 'still waiting' : 'ended';
  }
  // A wait hidden with × that ended later: who hid it is part of its trace.
  if (r.dismissedAt !== null && r.end !== 'dismissed' && r.dismissedBy) text += ` · hidden on ${r.dismissedBy}`;
  return text;
}

const startOfDay = (at: number): number => {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** "Today", "Yesterday", else the local date ("Mon 14 Dec"). */
export function dayLabel(at: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

/** "14:02": the local time a record ended. */
export function clockLabel(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export interface HistoryDay {
  label: string;
  records: NotificationRecord[];
}

/** Records (newest first) in runs of one local day each, in order. */
export function groupByDay(records: readonly NotificationRecord[], now: number): HistoryDay[] {
  const days: HistoryDay[] = [];
  for (const r of records) {
    const label = dayLabel(r.endedAt ?? r.raisedAt, now);
    const last = days.at(-1);
    if (last && last.label === label) days[days.length - 1] = { label, records: [...last.records, r] };
    else days.push({ label, records: [r] });
  }
  return days;
}

/** Add a page to what is shown, skipping any record already there (a page boundary can repeat one). */
export function appendPage(shown: readonly NotificationRecord[], page: readonly NotificationRecord[]): NotificationRecord[] {
  const seen = new Set(shown.map((r) => r.id));
  return [...shown, ...page.filter((r) => !seen.has(r.id))];
}
