/**
 * groupGrantsRouter.ts — the owner's team grants on this computer (Dec 19 2026, plan Part E). This Mac only:
 * a member, a paired phone or any remote sign-in gets a 404, as for every route members never reach (sharing,
 * settings, RESOURCES, hooks, pairing, centrals).
 *
 *   GET    /api/group-grants                          { grants }
 *   PUT    /api/group-grants   { groupId, scope, level, files, canStart }   add or replace that team-and-scope slot
 *   DELETE /api/group-grants   { groupId, scope }
 *   POST   /api/sessions-private/:id { private }      mark a session Private: no team ever sees it
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { GroupGrantSchema, GroupScopeSchema, type GroupGrantStore } from './groupGrants.js';

const RemoveBody = z.object({ groupId: GroupGrantSchema.shape.groupId, scope: GroupScopeSchema }).strict();
const PrivateBody = z.object({ private: z.boolean() }).strict();

export function createGroupGrantsRouter(deps: {
  store: GroupGrantStore;
  isLocal: (req: Request) => boolean;
  /** Mark a session Private (false when there is no such session). */
  setPrivate: (sessionId: string, value: boolean) => boolean;
}): Router {
  const router = Router();
  const localOnly = (req: Request, res: Response): boolean => {
    if (deps.isLocal(req)) return true;
    res.status(404).json({ success: false, error: 'Not found' });
    return false;
  };
  router.get('/group-grants', (req, res) => {
    if (!localOnly(req, res)) return;
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: { grants: deps.store.list() } });
  });
  router.put('/group-grants', (req, res) => {
    if (!localOnly(req, res)) return;
    const parsed = GroupGrantSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: 'A grant is { groupId, scope, level, files, canStart }' }); return; }
    try {
      res.json({ success: true, data: { grants: deps.store.put(parsed.data) } });
    } catch (err) {
      res.status(409).json({ success: false, error: err instanceof Error ? err.message : 'Could not save the grant' });
    }
  });
  router.delete('/group-grants', (req, res) => {
    if (!localOnly(req, res)) return;
    const parsed = RemoveBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: 'Name the team and the scope' }); return; }
    const removed = deps.store.remove(parsed.data.groupId, parsed.data.scope);
    res.status(removed ? 200 : 404).json(removed ? { success: true } : { success: false, error: 'No such grant' });
  });
  router.post('/sessions-private/:id', (req, res) => {
    if (!localOnly(req, res)) return;
    const parsed = PrivateBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ success: false, error: 'private is true or false' }); return; }
    const ok = deps.setPrivate(String(req.params.id), parsed.data.private);
    res.status(ok ? 200 : 404).json(ok ? { success: true } : { success: false, error: 'Session not found' });
  });
  return router;
}
