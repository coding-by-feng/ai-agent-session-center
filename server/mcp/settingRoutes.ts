// settingRoutes.ts — Settings → CENTRAL "Central sessions (MCP)" switch (Oct 28 2026, by request).
//
//   GET /api/central-sessions-setting  → { ok, enabled, nextStart }
//   PUT /api/central-sessions-setting  { enabled: boolean } → the same
//   GET /api/every-session-setting     → { ok, enabled, reach }     "Give every session AASC tools" (Dec 10 2026)
//   PUT /api/every-session-setting     { enabled?: boolean, reach?: 'self'|'project'|'all' } → the same; `enabled`
//                                      applies at the next session launched, `reach` (Dec 15 2026) at the next call
//
//   … also { allowWithoutAsking: boolean } (Dec 28 2026, freehand.ts): applies at the next call. While it is on, the
//                                      answer's `reach` is 'all' and a new reach is refused (409)
//
// This Mac only: any other device is told 404, like the sharing default. The choice is saved at once and
// applies the next time AASC starts (runtime.ts), so `enabled` (this run) and `nextStart` can differ.

import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { EVERY_SESSION_REACHES, type EverySessionReach } from '../../src/types/central.js';
import log from '../logger.js';
import { isLocalRequest } from '../requestLocality.js';
import {
  centralSessionsSetting, everySessionSetting, setAllowWithoutAsking, setCentralSessionsEnabled, setEverySessionEnabled, setEverySessionReach,
} from './runtime.js';

const bodySchema = z.object({ enabled: z.boolean() });
const everySchema = z
  .object({ enabled: z.boolean().optional(), reach: z.enum(EVERY_SESSION_REACHES).optional(), allowWithoutAsking: z.boolean().optional() })
  .refine((b) => b.enabled !== undefined || b.reach !== undefined || b.allowWithoutAsking !== undefined)
  // One at a time: the switch decides the reach while it is on.
  .refine((b) => b.reach === undefined || b.allowWithoutAsking === undefined);

export interface CentralSettingRouterDeps {
  isLocal?: (req: Request) => boolean;
  read?: () => { enabled: boolean; nextStart: boolean };
  save?: (on: boolean) => void;
  readEverySession?: () => { enabled: boolean; reach?: EverySessionReach; allowWithoutAsking?: boolean };
  saveEverySession?: (on: boolean) => void;
  saveReach?: (reach: EverySessionReach) => void;
  saveAllowWithoutAsking?: (on: boolean) => void;
  /** Is the caller this Mac itself (not a phone with Full control)? */
  isThisMac?: (req: Request) => boolean;
}

export function createCentralSettingRouter(deps: CentralSettingRouterDeps = {}): Router {
  const isLocal = deps.isLocal ?? ((req: Request) => isLocalRequest(req));
  const read = deps.read ?? centralSessionsSetting;
  const save = deps.save ?? setCentralSessionsEnabled;
  const readEvery = deps.readEverySession ?? everySessionSetting;
  const saveEvery = deps.saveEverySession ?? setEverySessionEnabled;
  const saveReach = deps.saveReach ?? setEverySessionReach;
  const saveAllow = deps.saveAllowWithoutAsking ?? setAllowWithoutAsking;
  const isThisMac = deps.isThisMac ?? ((req: Request) => isLocalRequest(req));
  const router = Router();

  router.get('/central-sessions-setting', (req: Request, res: Response) => {
    if (!isLocal(req)) { res.status(404).json({ ok: false, error: 'Not found' }); return; }
    res.json({ ok: true, ...read() });
  });

  router.put('/central-sessions-setting', (req: Request, res: Response) => {
    if (!isLocal(req)) { res.status(404).json({ ok: false, error: 'Not found' }); return; }
    const parsed = bodySchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ ok: false, error: 'enabled must be true or false' }); return; }
    try {
      save(parsed.data.enabled);
    } catch (err) {
      log.error('mcp', `Saving the central-sessions setting failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ ok: false, error: 'Could not save the setting' });
      return;
    }
    log.info('mcp', `Central sessions after the next start: ${parsed.data.enabled ? 'on' : 'off'}`);
    res.json({ ok: true, ...read() });
  });

  router.get('/every-session-setting', (req: Request, res: Response) => {
    if (!isLocal(req)) { res.status(404).json({ ok: false, error: 'Not found' }); return; }
    res.json({ ok: true, ...readEvery() });
  });

  router.put('/every-session-setting', (req: Request, res: Response) => {
    if (!isLocal(req)) { res.status(404).json({ ok: false, error: 'Not found' }); return; }
    const parsed = everySchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ ok: false, error: 'Send enabled (true or false), reach (self, project or all) or allowWithoutAsking (true or false)' }); return; }
    const { enabled, reach, allowWithoutAsking } = parsed.data;
    // Turning it on lets a session kill and delete with nobody asked: the Mac's own window only. Any device may turn it off.
    if (allowWithoutAsking === true && !isThisMac(req)) {
      res.status(403).json({ ok: false, error: 'Turn on “Allow without asking” on the Mac' });
      return;
    }
    // Checked before the reach rule below, which compares with the reach in force ('all' while the switch is on).
    if (reach !== undefined && readEvery().allowWithoutAsking === true) {
      res.status(409).json({ ok: false, error: 'Turn off “Allow without asking” to change the reach' });
      return;
    }
    // The switch may still be on from before the tools were turned off: giving them back would act without asking.
    if (enabled === true && !isThisMac(req) && !readEvery().enabled && readEvery().allowWithoutAsking === true) {
      res.status(403).json({ ok: false, error: 'Turn off “Allow without asking” first, or turn this on on the Mac' });
      return;
    }
    // A wider reach lets any session a phone can prompt read ones that aren't shared, long after Full control locks
    // again. Showing unshared sessions stays on the Mac; a phone may only narrow it.
    if (reach !== undefined && !isThisMac(req) && EVERY_SESSION_REACHES.indexOf(reach) > EVERY_SESSION_REACHES.indexOf(readEvery().reach ?? 'self')) {
      res.status(403).json({ ok: false, error: 'Sessions can be given a wider reach only on the Mac' });
      return;
    }
    try {
      if (enabled !== undefined) saveEvery(enabled);
      if (reach !== undefined) saveReach(reach);
      if (allowWithoutAsking !== undefined) saveAllow(allowWithoutAsking);
    } catch (err) {
      log.error('mcp', `Saving the every-session setting failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ ok: false, error: 'Could not save the setting' });
      return;
    }
    if (enabled !== undefined) log.info('mcp', `AASC tools for every session: ${enabled ? 'on' : 'off'} (from the next launch)`);
    if (reach !== undefined) log.info('mcp', `Every session's AASC tools reach: ${reach}`);
    if (allowWithoutAsking !== undefined) log.info('mcp', `Allow without asking: ${allowWithoutAsking ? 'on' : 'off'}`);
    res.json({ ok: true, ...readEvery() });
  });

  return router;
}
