/**
 * The notifications center's record (Dec 21 2026): one row per moment that asked for the person, kept on the Mac
 * (server/notifications/) so every device lists the same thing and History can say how each one ended.
 */

/** What asked: a session's own wait, an alert a central raised, or a finished turn (open until someone has seen it). */
export type NotificationKind = 'question' | 'approval' | 'proceed' | 'alert' | 'finished';

/**
 * How it ended. `answered`: an answer route cleared it (with the device that answered). `cleared`: the session
 * moved on by itself, or was answered in its terminal. `dismissed`: an alert closed with ×. `expired`: the session or
 * the computer went away, or the alert timed out. `finished`: a finished turn, once seen; `endedAt` is when the turn finished.
 */
export type NotificationEnd = 'answered' | 'cleared' | 'dismissed' | 'expired' | 'finished';

export interface NotificationRecord {
  id: string;
  /**
   * Which moment this is, unique among the open ones: `<computer>|<sessionId>:<kind>` for a wait (`local` is this
   * Mac), `alert:<alertId>` for a central's alert.
   */
  key: string;
  kind: NotificationKind;
  sessionId: string;
  /** A paired computer's record id, or null for this Mac. */
  computerId: string | null;
  /** That computer's name, or null for this Mac. */
  computer: string | null;
  title: string;
  detail: string;
  raisedAt: number;
  endedAt: number | null;
  end: NotificationEnd | null;
  /** The device that ended it (`This Mac`, a phone's name), when known. */
  endedBy: string | null;
  /** × from any device: hidden from every device's live list until the moment ends. */
  dismissedAt: number | null;
  dismissedBy: string | null;
  alertId: string | null;
}

export interface NotificationsUpdatePayload {
  type: 'notifications_update';
  /** The open, not dismissed-and-hidden records this device may see; dismissed ones carry `dismissedAt`. */
  open: NotificationRecord[];
}

/** The live list's key for a record: the bell's WaitItem key (src/lib/attentionInbox.ts). */
export function waitItemKeyOf(r: Pick<NotificationRecord, 'kind' | 'sessionId' | 'computerId' | 'alertId'>): string {
  if (r.kind === 'alert' && r.alertId) return `alert:${r.alertId}`;
  return r.computerId ? `${r.computerId}|${r.sessionId}:${r.kind}` : `${r.sessionId}:${r.kind}`;
}
