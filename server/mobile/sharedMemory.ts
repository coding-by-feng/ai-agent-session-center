/**
 * @module sharedMemory
 * More → Memory on a phone (Dec 24 2026): `GET /api/shared-session-memory?quietMinutes=60`.
 *
 * `/session-memory` and `/session-close-suggestions` answer this Mac only, over every session. This one lists only the
 * sessions the asker may see: what each uses, and which the same rule (closeSuggestions.ts) would close. No total of
 * the Mac's own: the difference would show how much the hidden sessions use. Closing goes through the usual kill.
 *
 *   { ok: true, at, bySession: { id: bytes }, suggestions: [{ sessionId, reason, quietMs }] }
 */
import { Router } from 'express';
import { listCloseSuggestions, readQuietMinutes, type CloseSession } from '../closeSuggestions.js';
import type { MemorySample } from '../sessionMemory.js';
import log from '../logger.js';

export interface SharedMemoryDeps {
  sample: () => Promise<MemorySample>;
  /** Only sessions a remote device may see. */
  sharedSessions: () => CloseSession[];
  hasArmedQueue: (sessionId: string) => boolean;
  now?: () => number;
}

export function createSharedMemoryRouter(deps: SharedMemoryDeps): Router {
  const router = Router();
  router.get('/shared-session-memory', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const quietMinutes = readQuietMinutes(req.query.quietMinutes);
    if (quietMinutes === null) { res.status(400).json({ ok: false, error: 'Pick a quiet time from the list' }); return; }
    try {
      const { bySession } = await deps.sample();
      const sessions = deps.sharedSessions().filter((s) => s.status !== 'ended');
      const now = (deps.now ?? Date.now)();
      res.json({
        ok: true,
        at: now,
        bySession: Object.fromEntries(sessions.flatMap((s) => (bySession[s.sessionId] ? [[s.sessionId, bySession[s.sessionId]]] : []))),
        suggestions: listCloseSuggestions(sessions, { now, quietMinutes, hasArmedQueue: deps.hasArmedQueue }),
      });
    } catch (err) {
      log.warn('memory', `Reading shared sessions' memory failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(503).json({ ok: false, error: 'Couldn’t read memory use. Try again.' });
    }
  });
  return router;
}
