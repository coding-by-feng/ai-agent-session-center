/**
 * @module phoneAgendaSync
 * A paired phone's read of Agenda Cloud Sync (Dec 19 2026, plan D11): `GET /api/phone-agenda-sync`.
 *
 * The Mac's own status route (`/api/resources/cloud/agenda`) stays Mac-only behind RESOURCES' loopback gate. This one
 * answers the same state without the account: no backend origin, no account id. Read only; rounds run on their own on
 * the Mac, so there is nothing for a phone to start. A Mac with no cloud connection answers `state: 'off'` ("the agenda stays on this Mac").
 *
 *   { success: true, data: { state, lastSyncAt, pending, unsendable, message, signedIn } }
 */
import { Router } from 'express';
import type { AgendaSyncStatus } from '../../src/types/agendaSync.js';

export type PhoneAgendaSyncStatus = Omit<AgendaSyncStatus, 'account' | 'accountChanged'>;

/** The status a phone may see: everything but which account. */
export function phoneAgendaSyncView(status: AgendaSyncStatus): PhoneAgendaSyncStatus {
  const { account: _account, accountChanged: _changed, ...rest } = status;
  return rest;
}

export function createPhoneAgendaSyncRouter(getSync: () => { status(): AgendaSyncStatus } | null): Router {
  const router = Router();
  router.get('/phone-agenda-sync', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const sync = getSync();
    if (!sync) {
      const none: PhoneAgendaSyncStatus = { state: 'off', lastSyncAt: null, pending: 0, unsendable: 0, message: null };
      res.json({ success: true, data: none });
      return;
    }
    res.json({ success: true, data: phoneAgendaSyncView(sync.status()) });
  });
  return router;
}
