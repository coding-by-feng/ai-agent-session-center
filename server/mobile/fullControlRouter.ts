// fullControlRouter.ts — the phone's half of Full control: is it on, and the unlock (fullControl.ts).
//
//   GET  /phone-control            { state, openForMs, encrypted }
//   POST /phone-control/challenge  { nonce, device }              409 while off; `device`: this phone's id, for its app
//   POST /phone-control/unlock     { nonce, proof } → { openForMs }   401 when the proof isn't this phone's
//   POST /phone-control/lock       lock it now
// A paired phone only: 404 to anyone else, this Mac included (its switch is in the devices panel, mobileRouter.ts).

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { FullControl } from './fullControl.js';

const UnlockBody = z.object({ nonce: z.string().min(1).max(64), proof: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
/** Wrong answers one phone may send in a minute. */
export const UNLOCK_TRIES_PER_MINUTE = 10;

export interface FullControlRouterDeps {
  control: FullControl;
  phoneOf(req: Request): string | null;
  isEncrypted(req: Request): boolean;
  now?: () => number;
}

const PLAIN = { error: 'Full control needs an encrypted connection. Pair this phone again, or use Tailscale.', code: 'FULL_CONTROL_PLAIN' } as const;

export function createFullControlRouter(deps: FullControlRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? Date.now;
  const tries = new Map<string, { from: number; count: number }>();

  function overTries(phone: string): boolean {
    const t = now();
    const bucket = tries.get(phone);
    if (!bucket || t - bucket.from >= 60_000) {
      tries.set(phone, { from: t, count: 1 });
      return false;
    }
    tries.set(phone, { ...bucket, count: bucket.count + 1 });
    return bucket.count + 1 > UNLOCK_TRIES_PER_MINUTE;
  }

  const forPhone = (handler: (phone: string, req: Request, res: Response) => void) => (req: Request, res: Response): void => {
    const phone = deps.phoneOf(req);
    if (!phone) { res.status(404).json({ error: 'Not found' }); return; }
    handler(phone, req, res);
  };

  router.get('/phone-control', forPhone((phone, req, res) => {
    res.json({ success: true, data: { state: deps.control.stateOf(phone), openForMs: Math.max(0, (deps.control.openUntil(phone) ?? 0) - now()), encrypted: deps.isEncrypted(req) } });
  }));

  router.post('/phone-control/challenge', forPhone((phone, req, res) => {
    if (!deps.isEncrypted(req)) { res.status(403).json(PLAIN); return; }
    const nonce = deps.control.challenge(phone);
    if (!nonce) { res.status(409).json({ error: 'Full control is off for this phone', code: 'FULL_CONTROL_OFF' }); return; }
    res.json({ success: true, data: { nonce, device: phone } });
  }));

  router.post('/phone-control/unlock', forPhone((phone, req, res) => {
    if (!deps.isEncrypted(req)) { res.status(403).json(PLAIN); return; }
    const parsed = UnlockBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid request' }); return; }
    if (overTries(phone)) { res.status(429).json({ error: 'Too many tries. Wait a minute and try again.', code: 'PHONE_RATE_LIMITED' }); return; }
    const until = deps.control.unlock(phone, parsed.data.nonce, parsed.data.proof);
    if (until === null) { res.status(401).json({ error: 'That didn’t unlock. Try again.', code: 'FULL_CONTROL_REFUSED' }); return; }
    res.json({ success: true, data: { openForMs: Math.max(0, until - now()) } });
  }));

  router.post('/phone-control/lock', forPhone((phone, _req, res) => {
    deps.control.lock(phone);
    res.json({ success: true });
  }));

  return router;
}
