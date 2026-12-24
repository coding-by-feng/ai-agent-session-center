// fullControlDevicesRouter.ts — the Mac's side of Full control (Dec 24 2026), under /api/mobile/devices.
//
//   PUT /devices/:id/full-control { on }   the switch for one phone
//                                          On asks for the desktop window's key where there is one: a program on this
//                                          Mac passes every other this-Mac check, and must not switch it on.
//   GET /devices/:id/full-control          { on, entries }: what that phone did with it, newest first
// Mounted inside mobileRouter.ts behind its this-Mac-only gate and sign-in. A paired computer has no phone limits,
// so it has no switch.

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { hasWindowKey } from '../computersRouter.js';
import log from '../logger.js';
import type { FullControl } from './fullControl.js';

const SwitchBody = z.object({ on: z.boolean() }).strict();
const NOT_A_PHONE = { error: 'No approved phone with that id' } as const;

export interface FullControlDevicesDeps {
  control: Pick<FullControl, 'isOn' | 'setOn' | 'entriesOf'>;
  /** The desktop window's key; null on a server without one (npm, headless). */
  windowKey?: string | null;
  devices(): ReadonlyArray<{ id: string; label: string; platform: string; status: string }>;
}

export function createFullControlDevicesRouter(deps: FullControlDevicesDeps): Router {
  const router = Router();
  const phone = (req: Request) =>
    deps.devices().find((d) => d.id === String(req.params.id) && d.platform !== 'desktop' && d.status === 'active') ?? null;

  router.get('/devices/:id/full-control', (req: Request, res: Response) => {
    const device = phone(req);
    if (!device) { res.status(404).json(NOT_A_PHONE); return; }
    const entries = deps.control.entriesOf(device.id).map(({ at, action, detail }) => ({ at, action, detail }));
    res.json({ success: true, data: { on: deps.control.isOn(device.id), entries } });
  });

  router.put('/devices/:id/full-control', (req: Request, res: Response) => {
    const parsed = SwitchBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'The body is { on }' }); return; }
    const device = phone(req);
    if (!device) { res.status(404).json(NOT_A_PHONE); return; }
    if (parsed.data.on && deps.windowKey && !hasWindowKey(req, deps.windowKey)) {
      res.status(403).json({ error: 'Turn this on in the AASC app’s own window on this computer.', code: 'WINDOW_ONLY' });
      return;
    }
    try {
      deps.control.setOn(device.id, parsed.data.on);
    } catch (err) {
      log.error('mobile', `Saving Full control failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ error: 'Couldn’t save that' });
      return;
    }
    log.info('mobile', `Full control ${parsed.data.on ? 'on' : 'off'}: ${device.label}`);
    res.json({ success: true, data: { on: deps.control.isOn(device.id) } });
  });

  return router;
}
