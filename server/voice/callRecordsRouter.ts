// callRecordsRouter.ts — finished calls for review (callRecords.ts, Dec 15 2026):
//
//   GET    /voice/calls[?sessionId=<id>|central]   newest first (`central`: the Voice central's calls)
//   GET    /voice/calls/:id                         one call with its lines
//   POST   /voice/calls/:id/reviewed                mark it reviewed
//   DELETE /voice/calls/:id                         delete it
//
// This Mac sees every call. Another device sees only the calls it made (its sign-in lineage), a session's only while
// that session is still shared with it; anything else is 404, like a missing one.
import { Router, type Request, type Response } from 'express';
import type { CallRecord, CallRecords } from './callRecords.js';

export interface CallRecordsRouterDeps {
  isLocal(req: Request): boolean;
  callerKey(req: Request): string;
  records(): CallRecords;
  /** May another device see this session (sessionVisibility.ts)? */
  sharedSession(sessionId: string): boolean;
}

const ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;

/** What a caller is told of a call: never whose sign-in made it. */
const shown = ({ ownerKey: _owner, ...rest }: CallRecord) => rest;

export function createCallRecordsRouter(deps: CallRecordsRouterDeps): Router {
  const router = Router();
  const fail = (res: Response, status: number, code: string, error: string): void => {
    res.status(status).json({ success: false, code, error });
  };
  // A call's lines were spoken with what its caller could see (the Mac's call names hidden sessions and rooms), so
  // another device reads, marks and deletes only the calls it made itself, and only while that session is shared
  // (security review, Dec 15 2026).
  const mayRead = (req: Request, r: CallRecord): boolean => {
    if (deps.isLocal(req)) return true;
    const key = deps.callerKey(req);
    if (key === '' || r.device !== 'remote' || r.ownerKey !== key) return false;
    return r.sessionId === null || deps.sharedSession(r.sessionId);
  };
  const found = (req: Request, res: Response): CallRecord | null => {
    const id = String(req.params.id ?? '');
    if (!ID_RE.test(id)) { fail(res, 400, 'bad_id', 'Not a call id'); return null; }
    const r = deps.records().get(id);
    if (!r || !mayRead(req, r)) { fail(res, 404, 'not_found', 'No such call'); return null; }
    return r;
  };

  router.get('/voice/calls', (req, res) => {
    const raw = typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
    if (raw !== undefined && raw !== 'central' && !ID_RE.test(raw)) { fail(res, 400, 'bad_id', 'Not a session id'); return; }
    const filter = raw === undefined ? {} : { sessionId: raw === 'central' ? null : raw };
    const calls = deps.records().list(filter).filter((r) => mayRead(req, r)).map(shown);
    res.json({ success: true, data: { calls } });
  });

  router.get('/voice/calls/:id', (req, res) => {
    const r = found(req, res);
    if (r) res.json({ success: true, data: { call: shown(deps.records().get(r.id) ?? r) } });
  });

  router.post('/voice/calls/:id/reviewed', (req, res) => {
    const r = found(req, res);
    if (!r) return;
    deps.records().markReviewed(r.id);
    res.json({ success: true, data: { reviewed: r.id } });
  });

  router.delete('/voice/calls/:id', (req, res) => {
    const r = found(req, res);
    if (!r) return;
    deps.records().remove(r.id);
    res.json({ success: true, data: { deleted: r.id } });
  });

  return router;
}
