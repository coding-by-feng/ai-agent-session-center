/**
 * @module memberRoutes
 * A team member's file and start routes on Peer Control (Dec 20 2026, device-parity plan Part E), and since Dec 31 2026
 * a paired computer's with Full control (FULL_GRANT). Any other paired computer or a phone gets 404. They reach only as far as the grant's `files` and `canStart`
 * switches say: the level ladder (`read`/`act`/`manage`) is checked by the router as for every other call.
 *
 *   GET  /sessions/:id/files?path=   a folder's entries or a text file, under that session's project folder (files ≥ read)
 *   PUT  /sessions/:id/files         { path, text }: replace or create one text file there (files = write)
 *   POST /start                      { folder, agent }: a new Claude or Codex session in a folder the grant lets it start in
 *
 * Every refusal for something the member may not see is 404, as everywhere else on the member path.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import log from '../logger.js';
import type { Session } from '../../src/types/index.js';
import { MEMBER_AGENTS, MEMBER_FILE_MAX_BYTES, MemberFileError, memberRead, memberStartFolder, memberWrite } from '../groups/memberFiles.js';
import type { NewPeerActivity, PeerLevel } from './records.js';
import type { PeerActDeps } from './router.js';

export type MemberFiles = 'none' | 'read' | 'write';

/** What one member device's grant allows beyond the level: built per call from the live grants. */
export interface MemberGrantView {
  files(session: Session): MemberFiles;
  /** May it start a session in this real (symlink-free) folder? */
  mayStart(realFolder: string): boolean;
  /** Where it may start sessions: the granted project folders, 'any' for a whole-computer grant, [] for none. */
  startFolders(): string[] | 'any';
  /** Full control: the home folder itself may be a session's folder too, as in this computer's own window. */
  home?: boolean;
  startsPerHour?: number;
}

/** Full control (records.ts `full`): every session's project files and any folder. Secret files stay out (memberFiles.ts). */
export const FULL_GRANT: MemberGrantView = {
  files: () => 'write', mayStart: () => true, startFolders: () => 'any', home: true, startsPerHour: 60,
};

/** A member may start at most this many sessions an hour on this computer. */
export const MEMBER_STARTS_PER_HOUR = 10;

export interface MemberRouteContext {
  /** The caller, or null once answered (not found, over the rate limit). */
  peerOf(req: Request, res: Response): { id: string; member: unknown } | null;
  allowed(req: Request, res: Response, p: { id: string }, action: NewPeerActivity['action'], sessionId: string | null,
    needed: Exclude<PeerLevel, 'off'>, act: string): boolean;
  record(p: { id: string }, action: NewPeerActivity['action'], sessionId: string | null, outcome: 'ok' | 'not-found' | 'not-allowed' | 'refused', act: string): void;
  /** The sessions this caller sees (its grants). */
  visible(p: { id: string; member: unknown }): Session[];
  grantOf(p: { id: string; member: unknown }): MemberGrantView | null;
  acts?: PeerActDeps;
  fail(res: Response, status: number, error: string): void;
}

const ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;
const WriteBody = z.object({ path: z.string().min(1).max(1024), text: z.string().max(MEMBER_FILE_MAX_BYTES) }).strict();
const StartBody = z.object({ folder: z.string().min(1).max(4096), agent: z.enum(MEMBER_AGENTS) }).strict();
/** Status and the refusal code the member's own server understands (peers/peerClient.ts REFUSALS). */
const FILE_ANSWER: Readonly<Record<MemberFileError['reason'], [number, string]>> = {
  invalid: [400, 'bad-request'], 'not-found': [404, 'not-found'], secret: [404, 'not-found'],
  'too-large': [413, 'refused'], binary: [415, 'refused'], 'not-a-file': [409, 'refused'],
};

export function mountMemberRoutes(router: Router, ctx: MemberRouteContext): void {
  /** The member, its grant and the session it named, or null once answered. */
  const sessionFor = (req: Request, res: Response): { p: { id: string; member: unknown }; grant: MemberGrantView; session: Session } | null => {
    const p = ctx.peerOf(req, res);
    if (!p) return null;
    const grant = ctx.grantOf(p);
    const ref = String(req.params.id ?? '');
    const session = grant && ID_RE.test(ref) ? ctx.visible(p).find((s) => s.sessionId === ref) ?? null : null;
    if (!grant || !session || !session.projectPath) {
      ctx.fail(res, 404, 'not-found');
      return null;
    }
    return { p, grant, session };
  };
  const fileFail = (res: Response, err: unknown): void => {
    if (err instanceof MemberFileError) return ctx.fail(res, ...FILE_ANSWER[err.reason]);
    log.warn('peer-control', `member file call failed: ${err instanceof Error ? err.message : String(err)}`);
    ctx.fail(res, 404, 'not-found');
  };

  router.get('/sessions/:id/files', async (req, res) => {
    const found = sessionFor(req, res);
    if (!found) return;
    const { p, grant, session } = found;
    if (!ctx.allowed(req, res, p, 'get', session.sessionId, 'read', 'files-read')) return;
    if (grant.files(session) === 'none') {
      ctx.record(p, 'get', session.sessionId, 'not-allowed', 'files-read');
      return ctx.fail(res, 403, 'not-allowed');
    }
    try {
      const view = await memberRead(session.projectPath as string, req.query.path);
      ctx.record(p, 'get', session.sessionId, 'ok', 'files-read');
      res.json({ success: true, data: { ...view, canWrite: grant.files(session) === 'write' } });
    } catch (err) {
      fileFail(res, err);
    }
  });

  router.put('/sessions/:id/files', async (req, res) => {
    const found = sessionFor(req, res);
    if (!found) return;
    const { p, grant, session } = found;
    const body = WriteBody.safeParse(req.body);
    if (!body.success) return ctx.fail(res, 400, 'bad-request');
    if (!ctx.allowed(req, res, p, 'act', session.sessionId, 'read', 'files-write')) return;
    if (grant.files(session) !== 'write') {
      ctx.record(p, 'act', session.sessionId, 'not-allowed', 'files-write');
      return ctx.fail(res, 403, 'not-allowed');
    }
    try {
      const written = await memberWrite(session.projectPath as string, body.data.path, body.data.text);
      ctx.record(p, 'act', session.sessionId, 'ok', 'files-write');
      res.json({ success: true, data: written });
    } catch (err) {
      fileFail(res, err);
    }
  });

  const starts = new Map<string, number[]>();
  router.post('/start', async (req, res) => {
    const p = ctx.peerOf(req, res);
    if (!p) return;
    const grant = ctx.grantOf(p);
    if (!grant || !ctx.acts) return ctx.fail(res, 404, 'not-found');
    const body = StartBody.safeParse(req.body);
    if (!body.success) return ctx.fail(res, 400, 'bad-request');
    if (!ctx.allowed(req, res, p, 'act', null, 'read', 'start')) return;
    const real = await memberStartFolder(body.data.folder, (f) => grant.mayStart(f), grant.home === true);
    if (!real) {
      ctx.record(p, 'act', null, 'not-allowed', 'start');
      return ctx.fail(res, 403, 'not-allowed');
    }
    const now = Date.now();
    const recent = (starts.get(p.id) ?? []).filter((t) => now - t < 3_600_000);
    if (recent.length >= (grant.startsPerHour ?? MEMBER_STARTS_PER_HOUR)) {
      starts.set(p.id, recent);
      return ctx.fail(res, 429, 'busy');
    }
    starts.set(p.id, [...recent, now]);
    try {
      // A fixed command in a checked folder: no startup command, flags or resume, and Claude's folder-trust prompt
      // is left for whoever opens the session (never confirmed for the member).
      const r = await ctx.acts.call(p.id, {
        method: 'POST', path: '/terminals',
        body: { host: 'localhost', workingDir: real, command: body.data.agent, forceNew: true, requireExistingDir: true, autoConfirmTrust: false },
      }, 'person');
      const data = r.data as { ok?: boolean; terminalId?: string } | null;
      if (r.status >= 300 || !data?.terminalId) {
        ctx.record(p, 'act', null, 'refused', 'start');
        return ctx.fail(res, 409, 'refused');
      }
      ctx.record(p, 'act', data.terminalId, 'ok', 'start');
      res.json({ success: true, data: { sessionId: data.terminalId, folder: real } });
    } catch (err) {
      log.warn('peer-control', `member start failed: ${err instanceof Error ? err.message : String(err)}`);
      ctx.record(p, 'act', null, 'refused', 'start');
      ctx.fail(res, 409, 'refused');
    }
  });
}
