/**
 * /api/computers — this computer's window acting on another computer's session (plan Part A, Dec 19 2026).
 *
 *   GET  /                                   the paired computers (no secrets)
 *   GET  /:id/sessions                       its shared sessions (its Peer Control's /sessions)
 *   GET  /:id/sessions/:sid                  one of them, with its queue
 *   POST /:id/sessions/:sid/:action          { args, key }: one act (acts.ts PEER_ACTIONS)
 *
 * Each caller talks only to its own server, which holds the pairing and forwards to that computer's Peer Control as a
 * person (`X-AASC-Actor: person`). That computer applies the level its owner set for people, its activity log and its
 * rate limit, over Tailscale or HTTPS only. Only this computer's own window may call it: anyone else gets 404, so a
 * remote device never gains another computer's reach through this one.
 *
 * "Local" is not enough (security review, Dec 19 2026): any process on this Mac (an agent session, a central, a
 * script with the owner token) passes the loopback checks, and would act on the other computer at the level its owner
 * set for PEOPLE. So every call also carries `X-AASC-Window`, a key Electron's main process makes at launch and gives
 * only to this app's own pages through the preload (`remotes.windowKey()`): it is in no file, environment or log a
 * process here can read. A server with no key (npm, headless) answers 404; a central's client id is refused too.
 */
import { timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { ACT_KEY_RE, PEER_ACTIONS } from './peerControl/acts.js';
import { MEMBER_FILE_MAX_BYTES } from './groups/memberFiles.js';
import type { PeerInfo } from './peers/peerAccess.js';
import type { PeerRefusal, PeerResult } from './peers/peerClient.js';

export interface ComputersRouterDeps {
  isLocal(req: Request): boolean;
  /** The key this app's window sends in `X-AASC-Window`; null where there is no desktop window (nothing answers). */
  windowKey: string | null;
  peers(): PeerInfo[];
  /** One call to that computer's /api/peer-control, as a person. */
  request(peer: PeerInfo, method: 'GET' | 'POST' | 'PUT', path: string, body: unknown): Promise<PeerResult<unknown>>;
}

const str = (v: string | string[] | undefined, fallback = ''): string => (Array.isArray(v) ? (v[0] ?? fallback) : (v ?? fallback));
const ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;
const FileWrite = z.object({ path: z.string().min(1).max(1024), text: z.string().max(MEMBER_FILE_MAX_BYTES) }).strict();
const StartRequest = z.object({ folder: z.string().min(1).max(4096), agent: z.enum(['claude', 'codex']) }).strict();
const ActRequest = z.object({ args: z.record(z.string(), z.unknown()).default({}), key: z.string().regex(ACT_KEY_RE) }).strict();

/** A refusal as an HTTP status: what this window can show and whether trying again may help. */
const STATUS: Readonly<Record<PeerRefusal, number>> = {
  unknown: 404, pending: 409, revoked: 410, offline: 502, insecure: 403, 'not-allowed': 403, 'not-found': 404,
  ambiguous: 409, 'old-version': 501, dialog: 409, busy: 409, 'not-running': 409, 'person-driving': 409,
  'key-reused': 409, refused: 409, 'bad-request': 400, error: 502,
};

function fail(res: Response, status: number, error: string): void {
  res.status(status).json({ success: false, error });
}

/** Does the request carry this launch's window key? Compared in constant time. */
export function hasWindowKey(req: Request, key: string | null): boolean {
  const sent = req.headers['x-aasc-window'];
  if (!key || typeof sent !== 'string' || sent.length !== key.length) return false;
  return timingSafeEqual(Buffer.from(sent), Buffer.from(key));
}

export function createComputersRouter(deps: ComputersRouterDeps): Router {
  const router = Router();
  router.use((req, res, next) => {
    const clientId = req.headers['x-aasc-client-id'];
    const central = typeof clientId === 'string' && clientId.startsWith('mcp:');
    return deps.isLocal(req) && !central && hasWindowKey(req, deps.windowKey) ? next() : fail(res, 404, 'Not found');
  });

  const peerOf = (req: Request, res: Response): PeerInfo | null => {
    const id = str(req.params.id);
    const peer = ID_RE.test(id) ? deps.peers().find((p) => p.id === id) : undefined;
    if (!peer) fail(res, 404, 'unknown');
    return peer ?? null;
  };
  const answer = (res: Response, r: PeerResult<unknown>): void => {
    if (r.ok) res.json({ success: true, data: r.data });
    else fail(res, STATUS[r.reason] ?? 502, r.reason);
  };

  router.get('/', (_req, res) => {
    const computers = deps.peers().map((p) => ({ id: p.id, name: p.name, status: p.status, origin: p.origin, lastSeenAt: p.lastSeenAt }));
    res.json({ success: true, data: { computers } });
  });

  router.get('/:id/sessions', async (req, res) => {
    const peer = peerOf(req, res);
    if (!peer) return;
    const ended = str(req.query.ended as string | undefined) === '1' ? '?ended=1' : '';
    answer(res, await deps.request(peer, 'GET', `/sessions${ended}`, undefined));
  });

  router.get('/:id/sessions/:sid', async (req, res) => {
    const peer = peerOf(req, res);
    if (!peer) return;
    const sid = str(req.params.sid);
    if (!ID_RE.test(sid)) return fail(res, 400, 'bad-request');
    answer(res, await deps.request(peer, 'GET', `/sessions/${encodeURIComponent(sid)}`, undefined));
  });

  router.post('/:id/sessions/:sid/:action', async (req, res) => {
    const peer = peerOf(req, res);
    if (!peer) return;
    const sid = str(req.params.sid);
    const action = str(req.params.action);
    const body = ActRequest.safeParse(req.body ?? {});
    if (!ID_RE.test(sid) || !(PEER_ACTIONS as readonly string[]).includes(action) || !body.success) return fail(res, 400, 'bad-request');
    answer(res, await deps.request(peer, 'POST', `/sessions/${encodeURIComponent(sid)}/act`, { action, args: body.data.args, key: body.data.key }));
  });

  // A team computer's files and new sessions (plan Part E): that computer checks its own grant for this member.
  router.get('/:id/sessions/:sid/files', async (req, res) => {
    const peer = peerOf(req, res);
    if (!peer) return;
    const sid = str(req.params.sid);
    const path = str(req.query.path as string | undefined);
    if (!ID_RE.test(sid) || path.length > 1024) return fail(res, 400, 'bad-request');
    const query = path ? `?path=${encodeURIComponent(path)}` : '';
    answer(res, await deps.request(peer, 'GET', `/sessions/${encodeURIComponent(sid)}/files${query}`, undefined));
  });

  router.put('/:id/sessions/:sid/files', async (req, res) => {
    const peer = peerOf(req, res);
    if (!peer) return;
    const sid = str(req.params.sid);
    const body = FileWrite.safeParse(req.body ?? {});
    if (!ID_RE.test(sid) || !body.success) return fail(res, 400, 'bad-request');
    answer(res, await deps.request(peer, 'PUT', `/sessions/${encodeURIComponent(sid)}/files`, body.data));
  });

  router.post('/:id/start', async (req, res) => {
    const peer = peerOf(req, res);
    if (!peer) return;
    const body = StartRequest.safeParse(req.body ?? {});
    if (!body.success) return fail(res, 400, 'bad-request');
    answer(res, await deps.request(peer, 'POST', '/start', body.data));
  });

  return router;
}

/**
 * The router with this server's real parts: the desktop app's paired computers (`peerAccess`, set by Electron's main
 * process; none on the npm or headless server, which then lists none) and the peer client as a person.
 */
export async function createComputersWiring(windowKey: string | null = null): Promise<Router> {
  const [{ peerAccess }, { peerRequestAsPerson }, { isLocalRequest }] = await Promise.all([
    import('./peers/peerAccess.js'),
    import('./peers/peerClient.js'),
    import('./requestLocality.js'),
  ]);
  return createComputersRouter({
    isLocal: (req) => isLocalRequest(req),
    windowKey: windowKey && windowKey.length >= 32 ? windowKey : null,
    peers: () => peerAccess()?.list() ?? [],
    request: async (peer, method, path, body) => {
      const access = peerAccess();
      if (!access) return { ok: false, reason: 'unknown', message: 'no paired computers here' };
      return peerRequestAsPerson({ access }, peer, method, path, body);
    },
  });
}
