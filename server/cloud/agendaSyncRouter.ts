/**
 * @module agendaSyncRouter
 * Agenda cloud sync's local routes (Dec 8 2026), mounted by resourceRouter.ts at `/api/resources/cloud/agenda`, behind
 * its loopback gate and ahead of the generic cloud router:
 *
 *   GET  /          AgendaSyncStatus
 *   POST /enable    { mode: 'merge' | 'account' } → turns it on for the signed-in account and runs the first round
 *   POST /disable   {} → turns it off; this Mac's tasks stay
 *   POST /sync      {} → one round now
 *
 * For this Mac's own dashboard and the owner-token admin CLI: every route must come from the AASC page itself or a
 * non-browser client on this machine, and a write must carry JSON. Answers are `{ success, data | error }`, never
 * cached, and never carry the backend's own words.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { AgendaSyncEnableSchema, type AgendaSync } from './agendaSync.js';
import { CloudError } from './types.js';

function fail(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ success: false, error: { code, message } });
}

/** An Origin naming another host from a client that sent no Sec-Fetch-Site (a tool posing as a page). */
function originMismatch(req: Request): boolean {
  const origin = req.get('origin');
  if (!origin || req.get('sec-fetch-site')) return false;
  try {
    return new URL(origin).host !== req.get('host');
  } catch {
    return true;
  }
}

export function createAgendaSyncRouter(sync: Pick<AgendaSync, 'status' | 'enable' | 'disable' | 'syncNow'>, sameOrigin: (req: Request) => boolean): Router {
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!sameOrigin(req) || originMismatch(req)) {
      fail(res, 403, 'forbidden', 'Same-origin request required');
      return;
    }
    next();
  });
  const jsonOnly = (req: Request, res: Response, next: NextFunction): void => {
    if (!req.is('application/json')) {
      fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json');
      return;
    }
    next();
  };

  router.get('/', (_req, res) => {
    res.json({ success: true, data: sync.status() });
  });

  router.post('/enable', jsonOnly, async (req, res) => {
    const parsed = AgendaSyncEnableSchema.safeParse(req.body);
    if (!parsed.success) {
      fail(res, 400, 'invalid_request', 'Choose how to start: merge or account.');
      return;
    }
    try {
      res.json({ success: true, data: await sync.enable(parsed.data.mode) });
    } catch (err) {
      if (err instanceof CloudError && err.code === 'disconnected') fail(res, 409, 'disconnected', 'Sign in to AASC Cloud first.');
      else fail(res, 500, 'agenda_sync_failed', 'Agenda sync could not be turned on.');
    }
  });

  router.post('/disable', jsonOnly, (_req, res) => {
    try {
      res.json({ success: true, data: sync.disable() });
    } catch {
      fail(res, 500, 'agenda_sync_failed', 'Agenda sync could not be turned off.');
    }
  });

  router.post('/sync', jsonOnly, async (_req, res) => {
    res.json({ success: true, data: await sync.syncNow() });
  });

  return router;
}
