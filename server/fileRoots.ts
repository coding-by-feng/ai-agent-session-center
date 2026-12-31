/**
 * fileRoots — which folders a remote device may use in the Files tab (Dec 16 2026, VPS file management P1).
 *
 * The Files routes take any absolute project root at least two folders deep (`isAllowedProjectRoot`). That suits this
 * computer, which can read its own disk anyway. A browser or Client reaching an internet-facing `aasc-server` should
 * reach less: only folders AASC already knows as projects (a live session's folder, a Claude project, a folder a
 * session ran in), and folders inside them. Never the home folder, a folder above it, or a folder under a home
 * dot-folder (`~/.ssh`, `~/.aws`, `~/.config`…), even when a session once ran there. A paired phone reaches none of
 * these routes at all (`phoneProfile.ts`). Nor AASC's own data or `~/Library`, wherever the project is: that is asked of
 * the disk, for the root and every path a request names (`protectedPaths.ts`, Dec 31 2026).
 */
import { homedir } from 'node:os';
import { isAbsolute, normalize, resolve, sep } from 'node:path';
import { aascDataInside, protectedPlaceOf } from './protectedPaths.js';

export interface FileRootDeps {
  home?: string;
  /** Every project folder AASC knows of, absolute. */
  knownRoots: () => readonly string[];
}

export type FileAccess = { ok: true } | { ok: false; reason: string };

const trimSep = (p: string): string => (p.length > 1 && p.endsWith(sep) ? p.slice(0, -1) : p);
const within = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** Whether a remote device may use `target` (a project root, or an absolute path inside one). */
export function remoteFileAccess(target: string, deps: FileRootDeps): FileAccess {
  if (!target || !isAbsolute(target)) return { ok: false, reason: 'Not an absolute folder' };
  const path = trimSep(normalize(target));
  const home = trimSep(normalize(deps.home ?? homedir()));
  if (within(home, path)) return { ok: false, reason: 'Not the home folder or a folder above it' };
  if (within(path, home)) {
    const first = path.slice(home.length + 1).split(sep)[0] ?? '';
    if (first.startsWith('.')) return { ok: false, reason: 'Not a hidden folder of the home folder' };
  }
  const roots = deps.knownRoots()
    .filter((r) => typeof r === 'string' && isAbsolute(r))
    .map((r) => trimSep(normalize(r)))
    .filter((r) => !within(home, r));
  if (!roots.some((r) => within(path, r))) return { ok: false, reason: 'Only the folders of known projects can be opened from another device' };
  return { ok: true };
}

interface RootRequest { query: Record<string, unknown>; body: unknown; path: string }

const first = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');

/**
 * The folder a Files request works in: `root` from the query or the body; `/files/resolve` names an absolute path.
 * '' (refused by every check) when the two name different folders: some routes read one, some the other, so a check
 * of either alone could be led past (security review, Dec 24 2026).
 */
export function rootFromRequest(req: RootRequest): string {
  const fromQuery = first(req.query.root);
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const fromBody = first(body.root);
  // It looks up its absolute `path`, whatever root comes with it.
  if (/^\/files\/resolve\/?$/i.test(req.path)) return first(req.query.path);
  if (fromQuery && fromBody && fromQuery !== fromBody) return '';
  return fromQuery || fromBody;
}

const strings = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];

/** Every path inside the root a Files request names: `path`, `paths`, and both ends of each of a move's `items`. */
export function pathsFromRequest(req: RootRequest): string[] {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  return [req.query.path, req.query.paths, body.path, body.paths, body.items].flatMap(strings);
}

/** Routes that take a whole folder with what is in it: not one that holds AASC's data. */
const WHOLE_FOLDER_ROUTES = /^\/files\/(archive|move|copy|trash|delete)\/?$/i;

/** Does this request reach a protected place under `root`, which `remoteFileAccess` allowed? */
export async function reachesProtected(root: string, req: RootRequest): Promise<boolean> {
  const named = /^\/files\/resolve\/?$/i.test(req.path) ? [] : pathsFromRequest(req);
  const targets = [root, ...named.map((p) => resolve(root, p.replace(/^[\\/]+/, '')))];
  for (const t of targets) if (await protectedPlaceOf(t)) return true;
  if (!WHOLE_FOLDER_ROUTES.test(req.path)) return false;
  for (const t of named.length > 0 ? targets.slice(1) : targets) if ((await aascDataInside(t)) !== null) return true;
  return false;
}

export interface RemoteFileGuardDeps extends FileRootDeps {
  isLocal: (req: import('express').Request) => boolean;
  /** Each refusal, for server.log. */
  onRefused?: (target: string, reason: string) => void;
}

/**
 * Express middleware for `/files/*`: this computer passes untouched; a remote request passes only for a folder
 * `remoteFileAccess` allows, else 403 `{ code: 'root_not_allowed' }`. Mounted before every Files route, so a route
 * added later is covered too.
 */
export function createRemoteFileGuard(deps: RemoteFileGuardDeps): import('express').RequestHandler {
  return (req, res, next) => {
    if (deps.isLocal(req)) { next(); return; }
    const asked: RootRequest = { query: req.query as Record<string, unknown>, body: req.body, path: req.path.startsWith('/files') ? req.path : `/files${req.path}` };
    const target = rootFromRequest(asked);
    const refuse = (reason: string): void => {
      deps.onRefused?.(target, reason);
      res.status(403).json({ error: reason, code: 'root_not_allowed' });
    };
    const access = remoteFileAccess(target, deps);
    if (!access.ok) { refuse(access.reason); return; }
    void reachesProtected(target, asked).then(
      (yes) => { if (yes) refuse('That folder is never opened from another device'); else next(); },
      () => refuse('That folder could not be checked'),
    );
  };
}
