// notifications/notificationTracker.ts — turns what happens into notification records (Dec 21 2026).
//
//   observeSession   every session_update broadcast: a wait (question / approval / proceed) opens a record; when the
//                    session moves off it the record closes as `answered` (an answer route named the device within
//                    ANSWER_WINDOW_MS) or `cleared`. A turn that finishes opens a `finished` record, which stands until
//                    someone has seen it on any device, or the session is busy again, asks, goes Silent or ends
//                    (Dec 29 2026). It closes as `finished`, dated by when the turn ended, not when it was seen.
//   observeAlert     a central's alert (alertStore): raised opens or refreshes, dismissed closes.
//   observeComputer  a paired computer's shared sessions (computerWatch.ts) by the same wait rule; a computer that
//                    can't be read for COMPUTER_STALE_MS, or is no longer paired, closes its records as `expired`.
//   dismiss          × from any device: an alert closes for everyone; a session's wait is hidden from every device's
//                    live list until it ends, and its record keeps who dismissed it; a finished turn is seen, so over.
//   sweep            auto-idle decays are not broadcast: re-read each open local record's session and close what no
//                    longer stands (the session went: `expired`).
//
// A session whose alert level does not hint (Silent) is not recorded, as the bell does not list it.

import { randomUUID } from 'node:crypto';
import { completionStillApplies } from '../../src/lib/sessionAttention.js';
import { sessionDisplayTitle } from '../../src/lib/sessionDisplayTitle.js';
import { isTurnFinish, remoteWaitSession, waitDetailOf, waitKindOf, type RemoteWaitRow, type SessionWaitKind } from '../../src/lib/waitKind.js';
import type { NotificationEnd, NotificationKind, NotificationRecord } from '../../src/types/notification.js';
import type { RaisedAlert } from '../../src/types/alert.js';
import type { NotificationStore } from './notificationStore.js';

/** How soon after an answer route the wait must clear to count as answered by that device. */
export const ANSWER_WINDOW_MS = 60_000;
/** How long a paired computer may go unread before its open records close. */
export const COMPUTER_STALE_MS = 2 * 60_000;
export const NOTIFICATION_DETAIL_MAX = 300;
export const LOCAL_DEVICE = 'This Mac';

/** What a session must offer the tracker (a server Session satisfies it). */
export interface TrackedSession {
  sessionId: string;
  status: string;
  title?: string | null;
  projectName?: string | null;
  isFloating?: boolean;
  pendingProceedAt?: number | null;
  pendingTool?: string | null;
  pendingRequest?: { kind: 'permission' | 'question' | 'plan'; tool: string } | null;
}

export interface ComputerRow extends RemoteWaitRow {
  id: string;
  title: string;
}

export interface TrackerDeps {
  store: NotificationStore;
  /** A session by any id it has gone by, or null. */
  getSession(sessionId: string): TrackedSession | null;
  /** Does the session's alert level list it in the bell? */
  shouldRecord(session: TrackedSession): boolean;
  /** Close a central's alert (alertStore.dismiss): its `dismissed` change then closes the record. */
  dismissAlert(alertId: string): void;
  /** The ids of the alerts still open. */
  openAlertIds(): ReadonlySet<string>;
  /** Something changed: tell the devices. */
  onChange(): void;
  now?: () => number;
  newId?: () => string;
}

export interface NotificationTracker {
  observeSession(session: TrackedSession, replacesId?: string | null): void;
  observeAlert(change: { type: 'raised'; alert: RaisedAlert; created: boolean } | { type: 'dismissed'; alert: RaisedAlert } | { type: 'expired' }): void;
  /** An answer route answered this session's dialog for `device`. */
  noteAnswer(sessionId: string, device: string): void;
  observeComputer(computer: { id: string; name: string }, rows: readonly ComputerRow[] | null): void;
  /** The paired computers now: any other computer's open records close. */
  keepComputers(ids: ReadonlySet<string>): void;
  /** × on a live item (or a finished turn someone has seen), by its record key. The record, or null when no open record has that key. */
  dismiss(key: string, by: string): NotificationRecord | null;
  sweep(): void;
}

const clip = (text: string): string => (text.length > NOTIFICATION_DETAIL_MAX ? `${text.slice(0, NOTIFICATION_DETAIL_MAX - 1)}…` : text);

export function waitKey(computerId: string | null, sessionId: string, kind: NotificationKind): string {
  return `${computerId ?? 'local'}|${sessionId}:${kind}`;
}

export function createNotificationTracker(deps: TrackerDeps): NotificationTracker {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  const lastStatus = new Map<string, string>();
  const answers = new Map<string, { device: string; at: number }>();
  const pendingDismiss = new Map<string, string>();
  const computerSeen = new Map<string, number>();

  const openByKey = (): Map<string, NotificationRecord> => new Map(deps.store.open().map((r) => [r.key, r]));

  function insert(rec: Omit<NotificationRecord, 'id' | 'endedAt' | 'end' | 'endedBy' | 'dismissedAt' | 'dismissedBy'> & Partial<NotificationRecord>): void {
    deps.store.insert({
      endedAt: null, end: null, endedBy: null, dismissedAt: null, dismissedBy: null, ...rec, id: newId(),
    } as NotificationRecord);
  }

  function close(rec: NotificationRecord, end: NotificationEnd, endedBy: string | null): void {
    // Whatever ended its stay in the list, a finished turn finished when it did.
    if (rec.kind === 'finished') deps.store.update(rec.id, { endedAt: rec.raisedAt, end: 'finished', endedBy });
    else deps.store.update(rec.id, { endedAt: now(), end, endedBy });
  }

  /** Close the session's open finished turn unless it is still unseen news. */
  function settleFinish(computerId: string | null, sessionId: string, stands: boolean, open: ReadonlyMap<string, NotificationRecord>): boolean {
    const rec = stands ? undefined : open.get(waitKey(computerId, sessionId, 'finished'));
    if (!rec) return false;
    close(rec, 'finished', null);
    return true;
  }

  /** Bring one session's (or one remote row's) open waits in line with the kind it stands on now. */
  function reconcile(
    computer: { id: string; name: string } | null,
    sessionId: string,
    kind: SessionWaitKind | null,
    title: string,
    detail: string,
    open: Map<string, NotificationRecord>,
  ): boolean {
    let changed = false;
    const computerId = computer?.id ?? null;
    for (const rec of open.values()) {
      if (rec.computerId !== computerId || rec.sessionId !== sessionId || rec.kind === 'alert' || rec.kind === 'finished' || rec.kind === kind) continue;
      const answer = computer ? undefined : answers.get(sessionId);
      const answered = answer && now() - answer.at <= ANSWER_WINDOW_MS;
      close(rec, answered ? 'answered' : 'cleared', answered ? answer.device : null);
      if (answered) answers.delete(sessionId);
      changed = true;
    }
    if (kind) {
      const key = waitKey(computerId, sessionId, kind);
      const had = open.get(key);
      if (!had) {
        insert({ key, kind, sessionId, computerId, computer: computer?.name ?? null, title, detail: clip(detail), raisedAt: now(), alertId: null });
        changed = true;
      } else if (had.title !== title || had.detail !== clip(detail)) {
        deps.store.update(had.id, { title, detail: clip(detail) });
        changed = true;
      }
    }
    return changed;
  }

  function recordFinish(computer: { id: string; name: string } | null, sessionId: string, title: string): void {
    const key = waitKey(computer?.id ?? null, sessionId, 'finished');
    // One per session: an earlier turn still unseen (the busy moment between was never broadcast) moves to History.
    const earlier = openByKey().get(key);
    if (earlier) close(earlier, 'finished', null);
    insert({
      key, kind: 'finished', sessionId, computerId: computer?.id ?? null, computer: computer?.name ?? null, title,
      detail: 'finished — ready for review', raisedAt: now(), alertId: null,
    });
  }

  return {
    observeSession(session, replacesId) {
      if (session.isFloating) return;
      const open = openByKey();
      let changed = false;
      // A re-keyed session (term-* → the CLI's id): its open records follow it.
      if (replacesId && replacesId !== session.sessionId) {
        for (const rec of open.values()) {
          if (rec.computerId !== null || rec.sessionId !== replacesId || rec.kind === 'alert') continue;
          const key = waitKey(null, session.sessionId, rec.kind);
          // The new id already has this moment open (its own broadcast came first): one record per key.
          if (open.has(key)) { close(rec, 'cleared', null); open.delete(rec.key); changed = true; continue; }
          const moved = deps.store.update(rec.id, { sessionId: session.sessionId, key });
          if (moved) { open.delete(rec.key); open.set(moved.key, moved); }
          changed = true;
        }
        const prev = lastStatus.get(replacesId);
        if (prev !== undefined) lastStatus.set(session.sessionId, prev);
        lastStatus.delete(replacesId);
      }
      const record = deps.shouldRecord(session);
      let kind = record ? waitKindOf(session) : null;
      // An answered question leaves the card in `approval` with no request until the next hook: not a new approval.
      const answer = answers.get(session.sessionId);
      if (kind === 'approval' && !session.pendingRequest && answer && now() - answer.at <= ANSWER_WINDOW_MS
        && open.has(waitKey(null, session.sessionId, 'question'))) kind = null;
      const title = sessionDisplayTitle(session);
      changed = reconcile(null, session.sessionId, kind, title, kind ? waitDetailOf(kind, session) : '', open) || changed;
      changed = settleFinish(null, session.sessionId, record && completionStillApplies(session.status), open) || changed;
      const prev = lastStatus.get(session.sessionId);
      lastStatus.set(session.sessionId, session.status);
      if (record && isTurnFinish(prev, session.status)) {
        recordFinish(null, session.sessionId, title);
        changed = true;
      }
      if (session.status === 'ended') lastStatus.delete(session.sessionId);
      if (changed) deps.onChange();
    },

    observeAlert(change) {
      if (change.type === 'expired') {
        this.sweep();
        return;
      }
      const alert = change.alert;
      const key = `alert:${alert.id}`;
      const rec = openByKey().get(key);
      if (change.type === 'dismissed') {
        if (rec) {
          const by = pendingDismiss.get(alert.id) ?? null;
          pendingDismiss.delete(alert.id);
          deps.store.update(rec.id, { endedAt: now(), end: 'dismissed', endedBy: by, dismissedAt: now(), dismissedBy: by });
          deps.onChange();
        }
        return;
      }
      const session = deps.getSession(alert.sessionId);
      const title = session ? sessionDisplayTitle(session) : alert.sessionId.slice(0, 8);
      // Raised again, possibly about another session: the record follows it, so the per-device cut follows too.
      if (rec) deps.store.update(rec.id, { sessionId: alert.sessionId, detail: clip(alert.message), title });
      else insert({ key, kind: 'alert', sessionId: alert.sessionId, computerId: null, computer: null, title, detail: clip(alert.message), raisedAt: alert.raisedAt, alertId: alert.id });
      deps.onChange();
    },

    noteAnswer(sessionId, device) {
      const session = deps.getSession(sessionId);
      answers.set(session?.sessionId ?? sessionId, { device, at: now() });
    },

    observeComputer(computer, rows) {
      const open = openByKey();
      let changed = false;
      if (rows === null) {
        const seen = computerSeen.get(computer.id);
        if (seen !== undefined && now() - seen < COMPUTER_STALE_MS) return;
        for (const rec of open.values()) {
          if (rec.computerId !== computer.id) continue;
          close(rec, 'expired', null);
          changed = true;
        }
        if (changed) deps.onChange();
        return;
      }
      computerSeen.set(computer.id, now());
      const live = new Set<string>();
      for (const row of rows) {
        live.add(row.id);
        const s = remoteWaitSession(row);
        const kind = waitKindOf(s);
        changed = reconcile(computer, row.id, kind, row.title, kind ? waitDetailOf(kind, s) : '', open) || changed;
        changed = settleFinish(computer.id, row.id, completionStillApplies(row.status), open) || changed;
        const statusKey = `${computer.id}|${row.id}`;
        const prev = lastStatus.get(statusKey);
        lastStatus.set(statusKey, row.status);
        if (isTurnFinish(prev, row.status)) {
          recordFinish(computer, row.id, row.title);
          changed = true;
        }
      }
      // A session no longer shared (or ended there): its waits are over, as far as this Mac can tell.
      for (const rec of open.values()) {
        if (rec.computerId !== computer.id || live.has(rec.sessionId)) continue;
        close(rec, 'expired', null);
        changed = true;
      }
      if (changed) deps.onChange();
    },

    keepComputers(ids) {
      let changed = false;
      for (const rec of deps.store.open()) {
        if (rec.computerId === null || ids.has(rec.computerId)) continue;
        close(rec, 'expired', null);
        changed = true;
      }
      for (const id of [...computerSeen.keys()]) if (!ids.has(id)) computerSeen.delete(id);
      if (changed) deps.onChange();
    },

    dismiss(key, by) {
      const rec = openByKey().get(key);
      if (!rec) return null;
      if (rec.kind === 'alert' && rec.alertId) {
        pendingDismiss.set(rec.alertId, by);
        deps.dismissAlert(rec.alertId);
        // The store's `dismissed` change closed it; an alert already gone there is closed here.
        const after = deps.store.get(rec.id);
        if (after && after.endedAt === null) {
          pendingDismiss.delete(rec.alertId);
          deps.store.update(rec.id, { endedAt: now(), end: 'dismissed', endedBy: by, dismissedAt: now(), dismissedBy: by });
          deps.onChange();
        }
        return deps.store.get(rec.id);
      }
      if (rec.kind === 'finished') close(rec, 'finished', by);
      else deps.store.update(rec.id, { dismissedAt: now(), dismissedBy: by });
      deps.onChange();
      return deps.store.get(rec.id);
    },

    sweep() {
      for (const [id, a] of [...answers]) if (now() - a.at > ANSWER_WINDOW_MS) answers.delete(id);
      const alertIds = deps.openAlertIds();
      let changed = false;
      for (const rec of deps.store.open()) {
        if (rec.computerId !== null) continue;
        if (rec.kind === 'alert') {
          if (rec.alertId && alertIds.has(rec.alertId)) continue;
          close(rec, 'expired', null);
          changed = true;
          continue;
        }
        const session = deps.getSession(rec.sessionId);
        if (!session || session.status === 'ended') {
          close(rec, 'expired', null);
          changed = true;
          continue;
        }
        if (rec.kind === 'finished') {
          if (deps.shouldRecord(session) && completionStillApplies(session.status)) continue;
          close(rec, 'finished', null);
          changed = true;
          continue;
        }
        const kind = deps.shouldRecord(session) ? waitKindOf(session) : null;
        if (kind !== rec.kind) {
          const answer = answers.get(rec.sessionId);
          const answered = answer && now() - answer.at <= ANSWER_WINDOW_MS;
          close(rec, answered ? 'answered' : 'cleared', answered ? answer.device : null);
          answers.delete(rec.sessionId);
          changed = true;
        }
      }
      if (changed) deps.onChange();
    },
  };
}
