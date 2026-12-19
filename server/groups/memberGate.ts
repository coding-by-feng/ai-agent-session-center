/**
 * @module memberGate
 * The wall around a team member's device (Dec 19 2026, plan Part E). Mounted on `/api` before every other /api
 * route: a request carrying a member device's sign-in (groupMembers.ts), in any position, may reach only the
 * Peer Control session routes, where its team's grants decide what it sees and may do. Everything else (sharing,
 * settings, RESOURCES, hooks, pairing, centrals, terminals, files, the session list a password sign-in reads) is 404,
 * the same answer as a missing route, so nothing is learned about what exists.
 *
 * A member never gets a WebSocket either: the upgrade refuses its token (index.ts).
 */
import type { IncomingMessage } from 'http';
import type { NextFunction, Request, Response } from 'express';
import { getTokenComputerId, parseCookieToken, validateToken } from '../authManager.js';

/** Paths relative to the `/api` mount. Method and shape both must match. */
const MEMBER_ROUTES: ReadonlyArray<{ method: string; path: RegExp }> = [
  // Is this sign-in still good? The member's app asks before it reads anything (remoteSessionState); it answers
  // only { passwordRequired, authenticated }.
  { method: 'GET', path: /^\/auth\/status\/?$/ },
  { method: 'GET', path: /^\/peer-control\/sessions\/?$/ },
  { method: 'GET', path: /^\/peer-control\/sessions\/[A-Za-z0-9_-]{1,128}\/?$/ },
  { method: 'POST', path: /^\/peer-control\/sessions\/[A-Za-z0-9_-]{1,128}\/(ask|act)\/?$/ },
  { method: 'GET', path: /^\/peer-control\/asks\/[A-Za-z0-9_-]{1,128}\/?$/ },
  // Its grant's `files` and `canStart` switches (server/peerControl/memberRoutes.ts), each checked there.
  { method: 'GET', path: /^\/peer-control\/sessions\/[A-Za-z0-9_-]{1,128}\/files\/?$/ },
  { method: 'PUT', path: /^\/peer-control\/sessions\/[A-Za-z0-9_-]{1,128}\/files\/?$/ },
  { method: 'POST', path: /^\/peer-control\/start\/?$/ },
];

export function memberMayReach(method: string, path: string): boolean {
  const m = method === 'HEAD' ? 'GET' : method;
  return MEMBER_ROUTES.some((r) => r.method === m && r.path.test(path));
}

/**
 * Every sign-in token the request carries, wherever it sits (cookie, Bearer, `?token=`): authMiddleware accepts the
 * first it finds, so a member's token must be caught in any of them, or a member could move it to a cookie and pass.
 */
function tokensOf(req: IncomingMessage): string[] {
  const out: string[] = [];
  const cookie = parseCookieToken(req.headers.cookie);
  if (cookie) out.push(cookie);
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) out.push(header.slice(7));
  if (req.url?.includes('token=')) {
    try {
      const query = new URL(req.url, 'http://localhost').searchParams.get('token');
      if (query) out.push(query);
    } catch { /* a malformed URL carries no token */ }
  }
  return out;
}

/** The member device behind any valid token on this request, or null. */
export function memberDeviceOfRequest(req: IncomingMessage, isMember: (computerId: string) => boolean): string | null {
  for (const token of tokensOf(req)) {
    const id = validateToken(token) ? getTokenComputerId(token) : null;
    if (id && isMember(id)) return id;
  }
  return null;
}

export interface MemberGateDeps {
  /** The member device id behind any sign-in this request carries (`memberDeviceOfRequest`), or null. */
  memberDeviceOf(req: Request): string | null;
}

/**
 * For a member's request, only the routes above; for anyone else, untouched. Mounted at `/api`, so `req.path` is
 * relative to it; a router mounted at `/api/peer-control` sees the original URL, which this checks as well.
 */
export function createMemberGate(deps: MemberGateDeps) {
  return function memberGate(req: Request, res: Response, next: NextFunction): void {
    if (!deps.memberDeviceOf(req)) return next();
    const path = `${req.baseUrl.replace(/^\/api/, '')}${req.path}`;
    if (memberMayReach(req.method, path)) return next();
    res.status(404).json({ success: false, error: 'Not found' });
  };
}
