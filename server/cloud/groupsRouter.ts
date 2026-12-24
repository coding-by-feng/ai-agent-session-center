/**
 * @module groupsRouter
 * Team accounts (Dec 19 2026, device-parity plan Part E): the local routes of the Team panel, mounted by
 * resourceRouter.ts at `/api/resources/cloud/groups`, behind its local gate (this computer's own page or a
 * non-browser client on it; 404 to every other device) and ahead of the generic cloud routes.
 *
 *   GET    /                                  { groups, invites, deviceId }: this account's teams and invitations
 *   POST   /                                  { name } → make a team
 *   POST   /invites/:inviteId/accept          join a team
 *   GET    /:id                               the team, with `sharedHere` (this computer is shared with it)
 *   DELETE /:id                               delete it (owner)
 *   POST   /:id/invites                       { email } (admins)
 *   DELETE /:id/invites/:inviteId             (admins)
 *   PUT    /:id/members/:ownerId              { role: admin | member } (owner)
 *   DELETE /:id/members/:ownerId              remove someone, or leave (this account)
 *   POST   /:id/leave                         leave (this account, not the owner)
 *   PUT    /:id/share                         { shared }: share THIS computer with the team, or stop
 *   POST   /:id/machines/:deviceId/ticket     { clientKey } → a member ticket to that team computer
 *
 * What members may reach here is not in the cloud: it is this computer's grants (/api/group-grants). Stopping the
 * share, leaving or deleting a team ends that team's member devices here at once (`onTeamClosed`).
 * Every answer is `{ success, data | error: { code, message } }`, never cached, in AASC's words.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { hasFullControl } from '../mobile/fullControlGrant.js';
import { z } from 'zod';
import {
  acceptInvite, createGroup, deleteGroup, getGroup, inviteMember, listGroups, listInvites, removeMember,
  requestGroupTicket, setMachineShared, setMemberRole, withdrawInvite,
} from './groups.js';
import { CloudError, type CloudConnector } from './types.js';

export interface GroupsRoutesDeps {
  cloud: Pick<CloudConnector, 'client' | 'status'>;
  /** This computer no longer serves the team (unshared, left, deleted): end its member devices here now. */
  onTeamClosed?: (groupId: string) => void;
}

const Uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

function fail(res: Response, status: number, code: string, message: string, extra: Record<string, unknown> = {}): void {
  res.status(status).json({ success: false, error: { code, message, ...extra } });
}

function cloudFailure(res: Response, error: unknown): void {
  const safe = error instanceof CloudError ? error : new CloudError('cloud_error', 'Cloud action failed. Check the backend and try again.');
  fail(res, safe.status, safe.code, safe.message, safe.retryAfterMs ? { retryAfter: Math.ceil(safe.retryAfterMs / 1000) } : {});
}

export function createGroupsRouter(deps: GroupsRoutesDeps, sameOrigin: (req: Request) => boolean): Router {
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!sameOrigin(req)) return fail(res, 403, 'forbidden', 'Same-origin request required');
    next();
  });
  const jsonOnly = (req: Request, res: Response, next: NextFunction): void => {
    if (!req.is('application/json')) return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json');
    next();
  };
  /** This computer's backend device id with a usable connection; null (409 sent) otherwise. */
  const connected = (res: Response): string | null => {
    const status = deps.cloud.status();
    const id = status.connection?.deviceId ?? null;
    if (id && status.state !== 'revoked' && status.state !== 'disconnected') return id;
    fail(res, 409, 'disconnected', 'This computer isn’t signed in to AASC Cloud.');
    return null;
  };
  const param = (req: Request, res: Response, name: string): string | null => {
    const value = req.params[name];
    if (typeof value === 'string' && Uuid.safeParse(value).success) return value;
    fail(res, 400, 'invalid_input', 'Invalid id.');
    return null;
  };
  /** One cloud call as an answer. */
  const run = async (res: Response, work: () => Promise<unknown>): Promise<void> => {
    try {
      res.json({ success: true, data: (await work()) ?? {} });
    } catch (error) {
      cloudFailure(res, error);
    }
  };

  router.get('/', async (_req, res) => {
    const deviceId = connected(res);
    if (!deviceId) return;
    await run(res, async () => {
      const [groups, invites] = await Promise.all([listGroups(deps.cloud.client), listInvites(deps.cloud.client)]);
      return { groups, invites, deviceId };
    });
  });

  router.post('/', jsonOnly, async (req, res) => {
    const body = z.object({ name: z.string() }).strict().safeParse(req.body);
    if (!body.success) return fail(res, 400, 'invalid_input', 'Send { name }.');
    if (!connected(res)) return;
    await run(res, () => createGroup(deps.cloud.client, body.data.name));
  });

  router.post('/invites/:inviteId/accept', jsonOnly, async (req, res) => {
    const inviteId = param(req, res, 'inviteId');
    if (!inviteId || !connected(res)) return;
    await run(res, () => acceptInvite(deps.cloud.client, inviteId));
  });

  router.get('/:id', async (req, res) => {
    const id = param(req, res, 'id');
    const deviceId = id ? connected(res) : null;
    if (!id || !deviceId) return;
    await run(res, async () => {
      const group = await getGroup(deps.cloud.client, id);
      // A phone with Full control reads the team, not the addresses of its computers: only this Mac connects to them.
      const machines = hasFullControl(req) ? group.machines.map((m) => ({ ...m, paths: null })) : group.machines;
      return { ...group, machines, deviceId, sharedHere: group.machines.some((m) => m.deviceId === deviceId) };
    });
  });

  router.delete('/:id', async (req, res) => {
    const id = param(req, res, 'id');
    if (!id || !connected(res)) return;
    await run(res, async () => {
      await deleteGroup(deps.cloud.client, id);
      deps.onTeamClosed?.(id);
    });
  });

  router.post('/:id/invites', jsonOnly, async (req, res) => {
    const id = param(req, res, 'id');
    const body = z.object({ email: z.string().max(320) }).strict().safeParse(req.body);
    if (!id) return;
    if (!body.success) return fail(res, 400, 'invalid_input', 'Send { email }.');
    if (!connected(res)) return;
    await run(res, () => inviteMember(deps.cloud.client, id, body.data.email));
  });

  router.delete('/:id/invites/:inviteId', async (req, res) => {
    const id = param(req, res, 'id');
    const inviteId = id ? param(req, res, 'inviteId') : null;
    if (!id || !inviteId || !connected(res)) return;
    await run(res, () => withdrawInvite(deps.cloud.client, id, inviteId));
  });

  router.put('/:id/members/:ownerId', jsonOnly, async (req, res) => {
    const id = param(req, res, 'id');
    const ownerId = id ? param(req, res, 'ownerId') : null;
    const body = z.object({ role: z.enum(['admin', 'member']) }).strict().safeParse(req.body);
    if (!id || !ownerId) return;
    if (!body.success) return fail(res, 400, 'invalid_input', 'Send { role: admin | member }.');
    if (!connected(res)) return;
    await run(res, () => setMemberRole(deps.cloud.client, id, ownerId, body.data.role));
  });

  router.delete('/:id/members/:ownerId', async (req, res) => {
    const id = param(req, res, 'id');
    const ownerId = id ? param(req, res, 'ownerId') : null;
    if (!id || !ownerId || !connected(res)) return;
    await run(res, async () => {
      await removeMember(deps.cloud.client, id, ownerId);
      // This account left (the team is no longer in its list): its computers are off the team in the cloud, so end
      // that team's member devices here too. Removing someone else changes nothing here until the reconcile.
      if ((await listGroups(deps.cloud.client)).every((g) => g.id !== id)) deps.onTeamClosed?.(id);
    });
  });

  // Leaving names nobody: a phone with Full control may leave a team, never remove someone else from one.
  router.post('/:id/leave', jsonOnly, async (req, res) => {
    const id = param(req, res, 'id');
    if (!id || !connected(res)) return;
    try {
      const { you, role } = await getGroup(deps.cloud.client, id);
      if (role === 'owner') return fail(res, 409, 'owner', 'You own this team. Delete it on the Mac instead.');
      if (!you) return fail(res, 409, 'unsupported', 'Leave this team on the computer that runs AASC.');
      await removeMember(deps.cloud.client, id, you);
      deps.onTeamClosed?.(id);
      res.json({ success: true, data: {} });
    } catch (error) {
      cloudFailure(res, error);
    }
  });

  router.put('/:id/share', jsonOnly, async (req, res) => {
    const id = param(req, res, 'id');
    const body = z.object({ shared: z.boolean() }).strict().safeParse(req.body);
    if (!id) return;
    if (!body.success) return fail(res, 400, 'invalid_input', 'Send { shared }.');
    const deviceId = connected(res);
    if (!deviceId) return;
    await run(res, async () => {
      await setMachineShared(deps.cloud.client, id, deviceId, body.data.shared);
      if (!body.data.shared) deps.onTeamClosed?.(id);
      return { shared: body.data.shared };
    });
  });

  router.post('/:id/machines/:deviceId/ticket', jsonOnly, async (req, res) => {
    const id = param(req, res, 'id');
    const machineId = id ? param(req, res, 'deviceId') : null;
    const body = z.object({ clientKey: z.string().max(200) }).strict().safeParse(req.body);
    if (!id || !machineId) return;
    if (!body.success) return fail(res, 400, 'invalid_input', 'Send { clientKey }.');
    if (!connected(res)) return;
    await run(res, () => requestGroupTicket(deps.cloud.client, id, { machineId, clientKey: body.data.clientKey }));
  });

  return router;
}
