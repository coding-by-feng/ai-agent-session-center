// notifications/notificationsRouter.ts — the notifications center's routes (Dec 21 2026).
//
//   GET  /notifications?state=now                 the open records this device may see (dismissed ones carry dismissedAt)
//   GET  /notifications?state=history&before=&limit=&kind=&computer=
//                                                 ended records, newest first
//   POST /notifications/dismiss { key }           × from any device (notificationTracker.ts `dismiss`), or a finished
//                                                 turn someone has seen
//   POST /notifications/dismiss { keys }          the same for several (Clear all); ones already gone are skipped
//
// Every change goes to each device cut for what it may see (`notifications_update`). A remote device (a phone, a
// signed-in browser) sees this Mac's shared sessions only, and never a paired computer's records: those reach this
// Mac's own window alone, as /api/computers does. A record it may not see is "not found".

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { NotificationKind, NotificationRecord, NotificationsUpdatePayload } from '../../src/types/notification.js';
import { NOTIFICATION_HISTORY_MAX, type NotificationStore } from './notificationStore.js';
import type { NotificationTracker } from './notificationTracker.js';

export const NOTIFICATIONS_PUBLISH_DEBOUNCE_MS = 200;

let republisher: (() => void) | null = null;

/** The running service's republish, for routes that change what a remote device may see (server/index.ts sets it). */
export function setNotificationsRepublisher(fn: (() => void) | null): void {
  republisher = fn;
}

/**
 * Re-cut every device's list now. Sharing or hiding a session broadcasts no session_update, so the share routes
 * (apiRouter.ts) call this beside the rooms' and alerts' republish.
 */
export function republishNotifications(): void {
  republisher?.();
}
const KINDS: readonly NotificationKind[] = ['question', 'approval', 'proceed', 'alert', 'finished'];
const ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;

export interface NotificationsServiceDeps {
  store: NotificationStore;
  tracker: NotificationTracker;
  isLocal(req: Request): boolean;
  /** The device a request speaks for, as History shows it: `This Mac`, a phone's name, … */
  deviceOf(req: Request): string;
  /** May a remote device see this session (live and shared, or a shared archived one)? */
  remoteCanSee(sessionId: string, everything: boolean): boolean;
  /** Is this another computer with Full control here (peerControl/fullAccess.ts)? It sees every live session's. Absent: none is. */
  isFull?(req: Request): boolean;
  publish(local: NotificationsUpdatePayload, remote: NotificationsUpdatePayload, full: NotificationsUpdatePayload): void | Promise<void>;
}

export interface NotificationsService {
  router: Router;
  /** Send every device its cut again (a session was shared or hidden, or a record changed). */
  republish(): void;
  dispose(): void;
}

const keySchema = z.string().min(1).max(500);
export const NOTIFICATIONS_DISMISS_MAX = 200;
const dismissSchema = z.union([
  z.object({ key: keySchema }).strict(),
  z.object({ keys: z.array(keySchema).min(1).max(NOTIFICATIONS_DISMISS_MAX) }).strict(),
]);

const str = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');

export function createNotificationsService(deps: NotificationsServiceDeps): NotificationsService {
  const router = Router();
  type Viewer = 'local' | 'full' | 'remote';
  const viewerOf = (req: Request): Viewer => (deps.isLocal(req) ? 'local' : deps.isFull?.(req) ? 'full' : 'remote');
  const visible = (who: Viewer) => (r: NotificationRecord): boolean =>
    who === 'local' || (r.computerId === null && deps.remoteCanSee(r.sessionId, who === 'full'));

  const openFor = (who: Viewer): NotificationRecord[] => deps.store.open().filter(visible(who));

  let timer: ReturnType<typeof setTimeout> | null = null;
  const publishNow = (): void => {
    timer = null;
    void Promise.resolve(
      deps.publish(
        { type: 'notifications_update', open: openFor('local') }, { type: 'notifications_update', open: openFor('remote') },
        { type: 'notifications_update', open: openFor('full') },
      ),
    ).catch(() => { /* the next change, or GET on reconnect, fills the gap */ });
  };
  const republish = (): void => {
    if (timer) return;
    timer = setTimeout(publishNow, NOTIFICATIONS_PUBLISH_DEBOUNCE_MS);
    timer.unref?.();
  };

  router.get('/notifications', (req: Request, res: Response) => {
    const isLocal = deps.isLocal(req);
    if (str(req.query.state) !== 'history') {
      res.json({ ok: true, open: openFor(viewerOf(req)) });
      return;
    }
    const beforeRaw = Number(str(req.query.before));
    const beforeIdRaw = str(req.query.beforeId);
    const limitRaw = Number(str(req.query.limit));
    const kindRaw = str(req.query.kind);
    const computerRaw = str(req.query.computer);
    const kind = (KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as NotificationKind) : undefined;
    const computerId = computerRaw && ID_RE.test(computerRaw) ? computerRaw : undefined;
    if (!isLocal && computerId && computerId !== 'local') {
      res.json({ ok: true, records: [], more: false });
      return;
    }
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), NOTIFICATION_HISTORY_MAX) : 50;
    const before = Number.isFinite(beforeRaw) && beforeRaw > 0
      ? { at: beforeRaw, ...(ID_RE.test(beforeIdRaw) ? { id: beforeIdRaw } : {}) }
      : undefined;
    // A remote device reads this Mac's records only; read past the hidden ones so a page is not short for no reason.
    const want = isLocal ? limit : Math.min(limit * 4, NOTIFICATION_HISTORY_MAX);
    const rows = deps.store.history({ before, limit: want + 1, kind, computerId: isLocal ? computerId : 'local' });
    const scanned = rows.slice(0, want);
    const shown = scanned.filter(visible(viewerOf(req)));
    // The cursor is the last row read, shown or not, so the next page starts where this read stopped.
    const last = scanned.at(-1);
    res.json({
      ok: true,
      records: shown.slice(0, limit),
      more: rows.length > want || shown.length > limit,
      next: shown.length > limit
        ? { at: shown[limit - 1].endedAt, id: shown[limit - 1].id }
        : last ? { at: last.endedAt, id: last.id } : null,
    });
  });

  router.post('/notifications/dismiss', (req: Request, res: Response) => {
    const parsed = dismissSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid request' });
      return;
    }
    const mayTouch = visible(viewerOf(req));
    const body = parsed.data;
    if ('keys' in body) {
      const wanted = new Set(body.keys);
      const mine = deps.store.open().filter((r) => wanted.has(r.key) && mayTouch(r));
      const by = deps.deviceOf(req);
      for (const r of mine) deps.tracker.dismiss(r.key, by);
      res.json({ ok: true, count: mine.length });
      return;
    }
    const rec = deps.store.open().find((r) => r.key === body.key);
    if (!rec || !mayTouch(rec)) {
      res.status(404).json({ ok: false, error: 'Not found' });
      return;
    }
    const updated = deps.tracker.dismiss(rec.key, deps.deviceOf(req));
    res.json({ ok: true, record: updated });
  });

  return {
    router,
    republish,
    dispose: () => { if (timer) clearTimeout(timer); timer = null; },
  };
}
