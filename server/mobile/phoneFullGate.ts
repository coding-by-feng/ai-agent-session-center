// phoneFullGate.ts — opens a Full-control route for one phone request, or says why not (Dec 24 2026).
//
// Asked by the phone gate (phoneProfile.ts) and by the RESOURCES mount, before anything else looks at the request:
//   normal    not a Full-control route: the normal phone rule decides
//   answered  refused, and the answer is sent. A phone can tell the three reasons apart and says what to do:
//             FULL_CONTROL_OFF (turn it on at the Mac), FULL_CONTROL_LOCKED (Face ID), FULL_CONTROL_PLAIN (encrypt)
//   open      go on: the request carries the Full-control mark (fullControlGrant.ts), and once it succeeded the
//             Mac's list says what was done

import type { Request, RequestHandler, Response } from 'express';
import log from '../logger.js';
import { isSameOriginWrite } from '../resourceRouter.js';
import type { FullControl } from './fullControl.js';
import { grantFullControl, holdWhileOpen } from './fullControlGrant.js';
import { fullRouteFor, type FullRoute, type FullRouteDeps } from './phoneFullRoutes.js';

export type FullGateResult = 'normal' | 'answered' | 'open';
/** `path` is the route under /api; `req.path` when the gate is mounted there. */
export type PhoneFullGate = (phone: string, req: Request, res: Response, path?: string) => FullGateResult;

export interface PhoneFullGateDeps extends FullRouteDeps {
  control: Pick<FullControl, 'stateOf' | 'record'>;
  isEncrypted(req: Request): boolean;
}

const OFF = { ok: false, error: 'This needs Full control. Turn it on for this phone in the devices list on your Mac.', code: 'FULL_CONTROL_OFF' } as const;
const LOCKED = { ok: false, error: 'Unlock Full control on this phone first.', code: 'FULL_CONTROL_LOCKED' } as const;
const PLAIN = { ok: false, error: 'Full control needs an encrypted connection. Pair this phone again, or use Tailscale.', code: 'FULL_CONTROL_PLAIN' } as const;

/** The Origin a browser sent must be this very server; the app's own requests send none. */
function sameOrigin(req: Request): boolean {
  if (!isSameOriginWrite(req)) return false;
  const { origin } = req.headers;
  if (origin === undefined) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

export function createPhoneFullGate(deps: PhoneFullGateDeps): PhoneFullGate {
  /** Listed once it worked: what failed was not done. A phone that hung up may still have had it done, so that is listed too. */
  function listWhenDone(phone: string, route: FullRoute, req: Request, res: Response, path: string): void {
    const { action } = route;
    if (!action) return;
    // Read now: a route may change the body while it works.
    const detail = route.detail?.(req, path) ?? '';
    let listed = false;
    const list = (what: string) => { if (!listed) { listed = true; deps.control.record(phone, action, what); } };
    res.on('finish', () => { if (res.statusCode < 400) list(detail); else listed = true; });
    res.on('close', () => { if (!res.writableFinished) list(`${detail} (hung up before the answer)`.trim()); });
  }

  return (phone, req, res, path = req.path) => {
    let route: FullRoute | null;
    try {
      route = fullRouteFor(req, path, deps);
    } catch {
      return 'normal';
    }
    if (!route) return 'normal';
    const refuse = (body: object, why: string): FullGateResult => {
      log.warn('mobile', `Paired phone ${phone.slice(0, 8)} refused: ${req.method} ${path} (${why})`);
      res.status(403).json(body);
      return 'answered';
    };
    const state = deps.control.stateOf(phone);
    if (route.extra && (state !== 'open' || !deps.isEncrypted(req))) return 'normal';
    if (state === 'off') return refuse(OFF, 'Full control is off');
    if (!deps.isEncrypted(req)) return refuse(PLAIN, 'Full control over a plain connection');
    if (state === 'locked') return refuse(LOCKED, 'Full control is locked');
    if (req.method !== 'GET' && !sameOrigin(req)) return refuse({ ok: false, error: 'Not allowed from this page', code: 'PHONE_NOT_ALLOWED' }, 'another page');
    let reason: string | null;
    try {
      reason = route.check?.(req, path, deps) ?? null;
    } catch {
      reason = 'malformed request';
    }
    if (reason !== null) return refuse({ ok: false, error: `A phone can’t do that: ${reason}`, code: 'PHONE_NOT_ALLOWED' }, reason);
    listWhenDone(phone, route, req, res, path);
    route.prepare?.(req);
    grantFullControl(req);
    holdWhileOpen(phone, req, res);
    return 'open';
  };
}

/** The gate for a router mounted beside the phone's own (`/api<prefix>`): a phone's other requests get that router's own refusal. */
export function createPhoneFullMount(gate: PhoneFullGate, phoneOf: (req: Request) => string | null) {
  return (prefix: string): RequestHandler => (req, res, next) => {
    const phone = phoneOf(req);
    if (phone && gate(phone, req, res, `${prefix}${req.path === '/' ? '' : req.path}`) === 'answered') return;
    next();
  };
}
