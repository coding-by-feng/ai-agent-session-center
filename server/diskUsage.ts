// diskUsage.ts — how much room is left on the disk a session works on (Nov 26 2026), for the disk chip in the
// session panel's top-left usage line (src/components/session/DiskChip.tsx).
//
//   GET /api/sessions/:id/disk → { ok, freeBytes, totalBytes, path }
//
// The server resolves the folder from the session (its project folder, else the home folder), so a caller never
// names a path to probe. Since Dec 11 2026 a signed-in device that can see the session (`canSeeSession`: this Mac,
// or a session shared with remote devices) gets it too, so a connected computer's window shows that computer's own
// disk. Another device gets 404 for a hidden session exactly as for an unknown id, and never the home-folder path
// (the reply leaves `path` out). A phone's profile has no rule for the route, so a phone still gets 404. A session running over SSH on another host gets 404 too: this Mac's disk says nothing
// about that host's. Free space is what `statfs` calls available to this user (`bavail`); on APFS that leaves out
// purgeable space, so Finder can show more. Readings are cached per folder for DISK_CACHE_MS.

import { promises as fs } from 'fs';
import { homedir } from 'os';
import { Router, type Request, type Response } from 'express';
import log from './logger.js';
import { isLocalRequest } from './requestLocality.js';
import { remoteSeesSession } from './sessionVisibility.js';
import { hasFullComputer } from './peerControl/fullAccess.js';

export const DISK_CACHE_MS = 30_000;

export interface DiskSessionRef {
  projectPath?: string | null;
  sshHost?: string | null;
  /** Shared with remote devices (session-visibility); absent = hidden. */
  remoteVisible?: boolean | null;
}

export interface DiskReading {
  freeBytes: number;
  totalBytes: number;
}

export interface DiskUsageDeps {
  getSession: (sessionId: string) => DiskSessionRef | null | undefined;
  /** Whether an SSH host is this machine (sshManager `isLocalSshHost`). */
  isLocalHost: (host: string | undefined) => boolean;
  isLocal?: (req: Request) => boolean;
  statfs?: (path: string) => Promise<DiskReading>;
  now?: () => number;
  home?: string;
}

async function statfsReading(path: string): Promise<DiskReading> {
  const s = await fs.statfs(path);
  return { freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize };
}

export function createDiskUsageRouter(deps: DiskUsageDeps): Router {
  const isLocal = deps.isLocal ?? isLocalRequest;
  const read = deps.statfs ?? statfsReading;
  const now = deps.now ?? Date.now;
  const home = deps.home ?? homedir();
  const cache = new Map<string, { at: number; reading: DiskReading }>();

  async function reading(path: string): Promise<DiskReading> {
    const hit = cache.get(path);
    if (hit && now() - hit.at < DISK_CACHE_MS) return hit.reading;
    const fresh = await read(path);
    if (cache.size > 200) cache.clear();
    cache.set(path, { at: now(), reading: fresh });
    return fresh;
  }

  const router = Router();
  router.get('/sessions/:id/disk', async (req: Request, res: Response) => {
    const local = isLocal(req);
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    const session = deps.getSession(id);
    // One answer for "hidden" and "no such session" off this Mac, or the route lists which ids exist.
    if (!local && !remoteSeesSession(hasFullComputer(req), session)) { res.status(404).json({ ok: false, error: 'Not found' }); return; }
    if (!session) { res.status(404).json({ ok: false, error: 'Session not found' }); return; }
    if (!deps.isLocalHost(session.sshHost ?? undefined)) {
      res.status(404).json({ ok: false, error: 'The session runs on another host', reason: 'remote-host' });
      return;
    }
    const ownFolder = Boolean(session.projectPath && session.projectPath.startsWith('/'));
    const path = ownFolder ? (session.projectPath as string) : home;
    try {
      const { freeBytes, totalBytes } = await reading(path);
      // Another device already sees a shared session's project folder; the home folder it doesn't.
      res.json(local || ownFolder ? { ok: true, freeBytes, totalBytes, path } : { ok: true, freeBytes, totalBytes });
    } catch (err) {
      log.debug('disk', `statfs ${path} failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(404).json({ ok: false, error: 'Disk reading unavailable', reason: 'unreadable' });
    }
  });
  return router;
}
