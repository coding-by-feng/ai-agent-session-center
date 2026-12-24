/**
 * fileOps — batch file operations for the Files tab (Dec 16 2026, VPS file management P2).
 *
 *   POST /api/files/move           { root, items: [{ from, to }], exists?: fail|replace|rename } → { results }
 *   POST /api/files/copy           same body
 *   POST /api/files/trash          { root, paths: [...] } → { results }: out of the project into the trash
 *   GET  /api/files/trash?root     → { items: [{ id, path, isDir, size, at }] } this project's trash, newest first
 *   POST /api/files/trash/restore  { root, ids: [...] } → { results }: back where each was ("name (2)" when taken)
 *   POST /api/files/trash/empty    { root, ids?: [...] } → { removed }: gone for good
 *
 * Every path is project-relative and checked twice, by `resolvePath` and on the real path (a symlinked folder inside
 * the project that points out of it is refused), like the upload routes (fileTransfer.ts). One item's failure is that
 * item's result; the others still run. The trash lives in AASC's own data folder, never inside the project, so it
 * shows in no `git status` and no file tree; an entry older than TRASH_KEEP_MS goes by itself. A move across disks
 * (EXDEV) copies, then removes. The remote-device guard (fileRoots.ts) checks the root before any of this runs.
 */
import { Router, type Request, type Response } from 'express';
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { insideRealRoot, keepBothName, MAX_REL_PATH, type ExistsPolicy } from './fileTransfer.js';
import log from './logger.js';

/** A trashed item is kept this long, then removed for good. */
export const TRASH_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** At most this many items in one call. */
export const MAX_BATCH = 1000;

export interface FileOpsDeps {
  isAllowedRoot: (root: string) => boolean;
  resolvePath: (root: string, relPath: string) => string | null;
  onWritten?: (root: string) => void;
  /** AASC's trash folder (created when first used). */
  trashDir: () => string;
  now?: () => number;
}

export interface OpResult { from?: string; to?: string; path?: string; id?: string; ok: boolean; code?: string; error?: string }

const rel = z.string().min(1).max(MAX_REL_PATH);
const policy = z.enum(['fail', 'replace', 'rename']).optional();
const moveBody = z.object({ root: z.string().min(1), items: z.array(z.object({ from: rel, to: rel }).strict()).min(1).max(MAX_BATCH), exists: policy }).strict();
const pathsBody = z.object({ root: z.string().min(1), paths: z.array(rel).min(1).max(MAX_BATCH) }).strict();
const idsBody = z.object({ root: z.string().min(1), ids: z.array(z.string().regex(/^[a-f0-9-]{36}$/)).min(1).max(MAX_BATCH) }).strict();
const emptyBody = z.object({ root: z.string().min(1), ids: z.array(z.string().regex(/^[a-f0-9-]{36}$/)).max(MAX_BATCH).optional() }).strict();

const relFrom = (root: string, full: string): string => '/' + relative(root, full).split(sep).join('/');
const within = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + sep);

class OpError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

async function exists(p: string): Promise<boolean> {
  try { await lstat(p); return true; } catch { return false; }
}

/** Moves `from` to `to`; across disks, copies then removes. */
async function moveAcross(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    await cp(from, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    await rm(from, { recursive: true, force: true });
  }
}

/** The full path of a project-relative path, checked on the real path; never the project itself. */
async function place(deps: FileOpsDeps, root: string, relPath: string): Promise<string> {
  const full = deps.resolvePath(root, relPath);
  if (!full || full === root || !(await insideRealRoot(root, full))) throw new OpError('outside', 'Outside the project');
  return full;
}

/** Where `to` lands under `policy`: itself, "name (2)" for rename, or refused. Replace removes what is there. */
async function landing(to: string, mode: ExistsPolicy): Promise<string> {
  if (!(await exists(to))) return to;
  if (mode === 'fail') throw new OpError('exists', 'Something already has that name');
  if (mode === 'rename') {
    const dir = dirname(to);
    const taken = new Set((await readdir(dir).catch(() => [] as string[])).map((n) => n.toLowerCase()));
    return join(dir, keepBothName(basename(to), (n) => taken.has(n.toLowerCase())));
  }
  await rm(to, { recursive: true, force: true });
  return to;
}

interface TrashEntry { id: string; root: string; path: string; isDir: boolean; size: number; at: number }

export function createFileOpsRouter(deps: FileOpsDeps): Router {
  const router = Router();
  const now = deps.now ?? Date.now;

  const fail = (err: unknown): Pick<OpResult, 'ok' | 'code' | 'error'> => {
    if (err instanceof OpError) return { ok: false, code: err.code, error: err.message };
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { ok: false, code: 'not_found', error: 'Not found' };
    log.warn('files', `A file operation failed: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, code: 'failed', error: 'It could not be done' };
  };

  const transfer = (kind: 'move' | 'copy') => async (req: Request, res: Response) => {
    const body = moveBody.safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: 'The body is { root, items: [{ from, to }], exists? }' }); return; }
    const { root, items } = body.data;
    if (!deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
    const mode: ExistsPolicy = body.data.exists ?? 'fail';
    const results: OpResult[] = [];
    for (const { from, to } of items) {
      try {
        const src = await place(deps, root, from);
        if (!(await exists(src))) throw new OpError('not_found', 'Not found');
        let dst = await place(deps, root, to);
        if (within(dst, src) && dst !== src) throw new OpError('into_itself', 'A folder cannot go inside itself');
        if (kind === 'move' && dst === src) { results.push({ from, to, ok: true }); continue; }
        await mkdir(dirname(dst), { recursive: true });
        // The folder may have been created just now: check it again on its real path.
        if (!(await insideRealRoot(root, dirname(dst)))) throw new OpError('outside', 'Outside the project');
        // Replacing a folder that holds the source would remove the source with it.
        if (mode === 'replace' && dst !== src && within(src, dst)) throw new OpError('into_itself', 'It is inside the folder it would replace');
        dst = await landing(dst, dst === src ? 'rename' : mode);
        if (kind === 'move') await moveAcross(src, dst);
        else await cp(src, dst, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
        results.push({ from, to: relFrom(root, dst), ok: true });
      } catch (err) {
        results.push({ from, to, ...fail(err) });
      }
    }
    if (results.some((r) => r.ok)) deps.onWritten?.(root);
    res.json({ ok: true, results });
  };
  router.post('/files/move', transfer('move'));
  router.post('/files/copy', transfer('copy'));

  // ---- Trash ----

  const readEntries = async (): Promise<TrashEntry[]> => {
    const dir = deps.trashDir();
    const names = await readdir(dir).catch(() => [] as string[]);
    const out: TrashEntry[] = [];
    for (const id of names) {
      try {
        const entry = JSON.parse(await readFile(join(dir, id, 'entry.json'), 'utf8')) as TrashEntry;
        if (entry.id === id) out.push(entry);
      } catch { /* not an entry: left alone */ }
    }
    return out;
  };
  /** Removes entries past TRASH_KEEP_MS; answers the rest. */
  const liveEntries = async (): Promise<TrashEntry[]> => {
    const all = await readEntries();
    const keep: TrashEntry[] = [];
    for (const e of all) {
      if (now() - e.at > TRASH_KEEP_MS) await rm(join(deps.trashDir(), e.id), { recursive: true, force: true }).catch(() => {});
      else keep.push(e);
    }
    return keep;
  };

  const sizeOf = async (p: string): Promise<number> => {
    const info = await lstat(p);
    if (!info.isDirectory()) return info.size;
    let total = 0;
    for (const name of await readdir(p).catch(() => [] as string[])) total += await sizeOf(join(p, name)).catch(() => 0);
    return total;
  };

  router.post('/files/trash', async (req: Request, res: Response) => {
    const body = pathsBody.safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: 'The body is { root, paths: [...] }' }); return; }
    const { root, paths } = body.data;
    if (!deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
    await liveEntries();
    const results: OpResult[] = [];
    for (const path of paths) {
      try {
        const src = await place(deps, root, path);
        const info = await lstat(src).catch(() => null);
        if (!info) throw new OpError('not_found', 'Not found');
        const id = randomUUID();
        const holder = join(deps.trashDir(), id);
        await mkdir(holder, { recursive: true });
        const entry: TrashEntry = { id, root, path: relFrom(root, src), isDir: info.isDirectory(), size: await sizeOf(src), at: now() };
        await writeFile(join(holder, 'entry.json'), JSON.stringify(entry), { mode: 0o600 });
        try {
          await moveAcross(src, join(holder, 'item'));
        } catch (err) {
          await rm(holder, { recursive: true, force: true }).catch(() => {});
          throw err;
        }
        results.push({ path, id, ok: true });
      } catch (err) {
        results.push({ path, ...fail(err) });
      }
    }
    if (results.some((r) => r.ok)) deps.onWritten?.(root);
    res.json({ ok: true, results });
  });

  router.get('/files/trash', async (req: Request, res: Response) => {
    const root = typeof req.query.root === 'string' ? req.query.root : '';
    if (!root || !deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
    const items = (await liveEntries())
      .filter((e) => e.root === root)
      .sort((a, b) => b.at - a.at)
      .map(({ id, path, isDir, size, at }) => ({ id, path, isDir, size, at }));
    res.json({ ok: true, items });
  });

  router.post('/files/trash/restore', async (req: Request, res: Response) => {
    const body = idsBody.safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: 'The body is { root, ids: [...] }' }); return; }
    const { root, ids } = body.data;
    if (!deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
    const entries = new Map((await liveEntries()).filter((e) => e.root === root).map((e) => [e.id, e]));
    const results: OpResult[] = [];
    for (const id of ids) {
      const entry = entries.get(id);
      try {
        if (!entry) throw new OpError('not_found', 'Not in this project’s trash');
        let dst = await place(deps, root, entry.path);
        await mkdir(dirname(dst), { recursive: true });
        if (!(await insideRealRoot(root, dirname(dst)))) throw new OpError('outside', 'Outside the project');
        dst = await landing(dst, 'rename');
        await moveAcross(join(deps.trashDir(), id, 'item'), dst);
        await rm(join(deps.trashDir(), id), { recursive: true, force: true });
        results.push({ id, to: relFrom(root, dst), ok: true });
      } catch (err) {
        results.push({ id, ...fail(err) });
      }
    }
    if (results.some((r) => r.ok)) deps.onWritten?.(root);
    res.json({ ok: true, results });
  });

  router.post('/files/trash/empty', async (req: Request, res: Response) => {
    const body = emptyBody.safeParse(req.body);
    if (!body.success) { res.status(400).json({ error: 'The body is { root, ids? }' }); return; }
    const { root, ids } = body.data;
    if (!deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
    const chosen = ids ? new Set(ids) : null;
    let removed = 0;
    for (const e of await liveEntries()) {
      if (e.root !== root || (chosen && !chosen.has(e.id))) continue;
      await rm(join(deps.trashDir(), e.id), { recursive: true, force: true });
      removed++;
    }
    res.json({ ok: true, removed });
  });

  return router;
}
