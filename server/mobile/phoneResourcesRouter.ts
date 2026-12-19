// phoneResourcesRouter.ts — the phone's GETs for More → Resources (Oct 24 2026, plan 16, P1):
//
//   GET /api/phone-resources/library                  the Library: resources it may see, their uses
//   GET /api/phone-resources/item/:id                 one resource: preview body, fields, files
//   GET /api/phone-resources/item/:id/file?path=      one file of it (masked, capped by the catalog)
//   GET /api/phone-resources/sync[?refresh=1]         Cloud sync: each saved resource's state
//   GET /api/phone-resources/projects[?refresh=1]     Projects: GitHub accounts, each project's checkout
//
// And the project actions (plan 16, P2, Dec 7 2026), each naming the connection its read returned:
//
//   POST /api/phone-resources/projects/:uuid/(check|pull|push)   { binding }
//   POST /api/phone-resources/projects/:uuid/clone               { binding, parentPath, directoryName }
//   GET  /api/phone-resources/jobs/:uuid?binding=                a job this phone started
//   POST /api/phone-resources/sync-now                           { binding }  (Dec 19 2026, plan D13)
//
// Mounted inside `/api`, after authMiddleware and the phone profile (which opens exactly these
// to a paired phone). A hidden resource and an unknown one answer the same 404. Every other
// method or sub-path falls through to the API router's 404. A refused action answers the desktop's
// own words and status (409 connection changed, busy, not cloned…) as `{ error, code }`.

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { PathSafetyError } from '../fsSafe.js';
import { ResourceLookupError } from '../resourceCatalog.js';
import { CloudError } from '../cloud/types.js';
import { GetProjectSchema } from '../../src/types/cloudProjects.js';
import log from '../logger.js';
import type { PhoneResources, PhoneViewer } from './phoneResources.js';

const NoQuery = z.object({}).strict();
const RefreshQuery = z.object({ refresh: z.literal('1').optional() }).strict();
const FileQuery = z.object({ path: z.string().min(1).max(4096).refine((p) => !p.includes('\0')) }).strict();
const ResourceId = z.string().regex(/^[a-f0-9]{16}$/);
const Uuid = z.uuid();
const BindingName = z.string().regex(/^[a-f0-9]{32}$/);
const ActionBody = z.object({ binding: BindingName }).strict();
const CloneBody = z.object({
  binding: BindingName,
  parentPath: z.string().min(1).max(4096).refine((p) => !p.includes('\0')),
  directoryName: GetProjectSchema.shape.directoryName,
}).strict();
const JobQuery = z.object({ binding: BindingName }).strict();

const NOT_FOUND = { error: 'Not found' } as const;

function refuse(res: Response): void {
  res.status(400).json({ error: 'Invalid request' });
}

/** A catalog error as the desktop answers it; anything else is a logged, plain 500. */
function failed(res: Response, err: unknown): void {
  if (err instanceof PathSafetyError) {
    res.status(err.reason === 'not-found' ? 404 : 400).json({ error: err.reason === 'not-found' ? 'Not found' : 'Invalid path' });
    return;
  }
  if (err instanceof ResourceLookupError) {
    res.status(err.status).json({ error: err.status === 404 ? 'Not found' : 'Couldn’t read this resource' });
    return;
  }
  log.warn('phone-resources', `read failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
  res.status(500).json({ error: 'Couldn’t read this resource' });
}

/** A refused action in the desktop's words; anything unexpected is a logged, plain 500. */
function actionFailed(res: Response, err: unknown): void {
  if (err instanceof CloudError) {
    res.status(err.status >= 400 && err.status < 600 ? err.status : 502).json({ error: err.message, code: err.code });
    return;
  }
  log.warn('phone-resources', `action failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
  res.status(500).json({ error: 'Your Mac couldn’t do that just now.' });
}

export function createPhoneResourcesRouter(
  resources: PhoneResources,
  isLocal: (req: Request) => boolean,
  /** The paired phone a request comes from, or null (a remote browser, a paired computer…). */
  phoneOf: (req: Request) => string | null = () => null,
): Router {
  const router = Router();
  const viewerOf = (req: Request): PhoneViewer => ({ local: isLocal(req) });
  /**
   * Who may act: a paired phone, or this Mac itself. Any other signed-in client (a remote browser,
   * a paired computer) is refused, as the desktop's own project routes refuse anything but this Mac.
   */
  const actorOf = (req: Request): string | null => phoneOf(req) ?? (isLocal(req) ? 'mac' : null);
  const FORBIDDEN = { error: 'Only this Mac or a paired phone can do this.', code: 'forbidden' } as const;

  router.use('/phone-resources', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/phone-resources/library', (req, res) => {
    if (!NoQuery.safeParse(req.query).success) return refuse(res);
    try {
      res.json(resources.library(viewerOf(req)));
    } catch (err) {
      failed(res, err);
    }
  });

  router.get('/phone-resources/item/:id', async (req, res) => {
    const id = ResourceId.safeParse(req.params.id);
    if (!id.success) return res.status(404).json(NOT_FOUND);
    if (!NoQuery.safeParse(req.query).success) return refuse(res);
    try {
      const detail = await resources.item(viewerOf(req), id.data);
      if (!detail) return res.status(404).json(NOT_FOUND);
      res.json(detail);
    } catch (err) {
      failed(res, err);
    }
  });

  router.get('/phone-resources/item/:id/file', async (req, res) => {
    const id = ResourceId.safeParse(req.params.id);
    if (!id.success) return res.status(404).json(NOT_FOUND);
    const query = FileQuery.safeParse(req.query);
    if (!query.success) return refuse(res);
    try {
      const file = await resources.file(viewerOf(req), id.data, query.data.path);
      if (!file) return res.status(404).json(NOT_FOUND);
      res.json(file);
    } catch (err) {
      failed(res, err);
    }
  });

  router.get('/phone-resources/sync', async (req, res) => {
    const query = RefreshQuery.safeParse(req.query);
    if (!query.success) return refuse(res);
    // Never an error page: a failed read comes back as the state, the problem and the last good list.
    res.json(await resources.sync(viewerOf(req), { refresh: query.data.refresh === '1' }));
  });

  // Sync now (plan D13): the items this viewer may see, no conflict choices and no memory OK (those stay
  // on the desktop and come back as skipped). Same actors as the project actions.
  router.post('/phone-resources/sync-now', async (req, res) => {
    const body = ActionBody.safeParse(req.body);
    if (!body.success || !NoQuery.safeParse(req.query).success) return refuse(res);
    if (!actorOf(req)) return res.status(403).json(FORBIDDEN);
    try {
      res.json(await resources.syncNow(viewerOf(req), body.data.binding));
    } catch (err) {
      actionFailed(res, err);
    }
  });

  router.get('/phone-resources/projects', async (req, res) => {
    const query = RefreshQuery.safeParse(req.query);
    if (!query.success) return refuse(res);
    res.json(await resources.projects({ refresh: query.data.refresh === '1' }));
  });

  // Express 5 routes take no inline patterns: the action is checked here (clone is matched first).
  const ACTIONS: ReadonlySet<string> = new Set(['check', 'pull', 'push']);
  router.post('/phone-resources/projects/:id/:action', async (req, res, next) => {
    if (req.params.action === 'clone') return next();
    const id = Uuid.safeParse(req.params.id);
    if (!id.success || !ACTIONS.has(req.params.action)) return res.status(404).json(NOT_FOUND);
    const body = ActionBody.safeParse(req.body);
    if (!body.success || !NoQuery.safeParse(req.query).success) return refuse(res);
    const action = req.params.action as 'check' | 'pull' | 'push';
    const who = actorOf(req);
    if (!who) return res.status(403).json(FORBIDDEN);
    try {
      res.json(await resources.projectAction(id.data, action, body.data.binding, who));
    } catch (err) {
      actionFailed(res, err);
    }
  });

  router.post('/phone-resources/projects/:id/clone', async (req, res) => {
    const id = Uuid.safeParse(req.params.id);
    if (!id.success) return res.status(404).json(NOT_FOUND);
    const body = CloneBody.safeParse(req.body);
    if (!body.success || !NoQuery.safeParse(req.query).success) return refuse(res);
    const { binding, ...input } = body.data;
    const who = actorOf(req);
    if (!who) return res.status(403).json(FORBIDDEN);
    try {
      res.json(await resources.cloneProject(id.data, input, binding, who));
    } catch (err) {
      actionFailed(res, err);
    }
  });

  router.get('/phone-resources/jobs/:id', async (req, res) => {
    const id = Uuid.safeParse(req.params.id);
    if (!id.success) return res.status(404).json(NOT_FOUND);
    const query = JobQuery.safeParse(req.query);
    if (!query.success) return refuse(res);
    const who = actorOf(req);
    if (!who) return res.status(403).json(FORBIDDEN);
    try {
      const answer = await resources.projectJob(id.data, query.data.binding, who);
      if (!answer) return res.status(404).json(NOT_FOUND);
      res.json(answer);
    } catch (err) {
      actionFailed(res, err);
    }
  });

  return router;
}
