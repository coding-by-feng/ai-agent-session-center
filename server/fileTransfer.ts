/**
 * fileTransfer — moving files to and from a computer's projects (Dec 9 2026): the Files tab on any
 * device that may write (this computer, a Client, a browser on a VPS's `aasc-server`) and `aasc cp`.
 *
 *   PUT /api/files/upload?root=<project>&path=<relative>[&exists=fail|replace|rename]
 *       The raw bytes as the body (`application/octet-stream`), so a file is never base64 in JSON
 *       and the global 50 MB JSON limit never applies (express.json skips other content types).
 *       Written to a hidden temp file beside the target and renamed into place, so a cancelled or
 *       failed upload leaves nothing behind and a reader never sees half a file. Up to
 *       MAX_UPLOAD_BYTES; refused when it would leave less than MIN_FREE_AFTER_BYTES on the disk.
 *       An existing file is kept unless `exists=replace`: `fail` (the default) answers 409
 *       `{ code: 'exists', size }`, `rename` saves as "name (2).ext".
 *   GET /api/files/archive?root=<project>&path=<relative folder>
 *       The folder as a streamed .zip. Symbolic links are left out, so a link can't carry a file
 *       from outside the project into the archive.
 *
 * Both stay inside the project root, checked on the real path too (a symlinked folder inside the
 * project that points outside it is refused). Accepted gap: something that can already write in the
 * project (an agent) could swap a checked folder for a symlink between the check and the write; closing
 * that needs openat-style calls Node doesn't offer. A paired phone reaches neither: they are not on its
 * route allow-list (`phoneProfile.ts`).
 */
import { Router, type Request, type Response } from 'express';
import { createWriteStream, type Dirent } from 'node:fs';
import { lstat, mkdir, readdir, realpath, rename, rm, stat, statfs } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ZipFile } from 'yazl';
import { attachmentDisposition } from './fileStreamPolicy.js';
import log from './logger.js';

export const MAX_UPLOAD_BYTES = 2 * 1024 ** 3;
export const MIN_FREE_AFTER_BYTES = 1024 ** 3;
/** A folder with more entries than this is refused before anything is sent. */
export const MAX_ARCHIVE_ENTRIES = 200_000;
export const MAX_REL_PATH = 1024;
const TEMP_MARK = '.aasc-upload-';

export type ExistsPolicy = 'fail' | 'replace' | 'rename';

export interface FileTransferDeps {
  isAllowedRoot: (root: string) => boolean;
  resolvePath: (root: string, relPath: string) => string | null;
  /** After a write: refresh the project's file index. */
  onWritten?: (root: string) => void;
  /** Free bytes on the disk holding `dir`; null when unknown. Injected by tests. */
  freeBytes?: (dir: string) => Promise<number | null>;
  maxUploadBytes?: number;
}

const str = (v: unknown): string => (Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '');

/** Pure: "name (2).ext", "name (3).ext", … — the first one `taken` says is free. */
export function keepBothName(name: string, taken: (candidate: string) => boolean): string {
  const ext = extname(name);
  const stem = ext && ext !== name ? name.slice(0, -ext.length) : name;
  const bare = ext === name ? '' : ext;
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${stem} (${n})${bare}`;
    if (!taken(candidate)) return candidate;
  }
  return `${stem} (${randomUUID().slice(0, 8)})${bare}`;
}

/** The nearest part of `target` that exists (the target itself, or a parent). */
async function nearestExisting(target: string): Promise<string> {
  let p = target;
  for (;;) {
    try {
      await lstat(p);
      return p;
    } catch {
      const up = dirname(p);
      if (up === p) return p;
      p = up;
    }
  }
}

/** True when `target`, through every symlink that already exists on its way, stays inside `root`. */
export async function insideRealRoot(root: string, target: string): Promise<boolean> {
  try {
    const realRoot = await realpath(root);
    const real = await realpath(await nearestExisting(target));
    return real === realRoot || real.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep);
  } catch {
    return false;
  }
}

async function defaultFreeBytes(dir: string): Promise<number | null> {
  try {
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

class TooLarge extends Error {}
class NoSpace extends Error {}

/** Counts the bytes going through and fails past `max`. */
function byteLimit(max: number, onBytes: (n: number) => void): Transform {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      total += chunk.length;
      onBytes(total);
      if (total > max) cb(new TooLarge());
      else cb(null, chunk);
    },
  });
}

/** The project-relative path of `full`, with forward slashes and a leading '/'. */
function relFrom(root: string, full: string): string {
  return '/' + relative(root, full).split(sep).join('/');
}

async function handleUpload(req: Request, res: Response, deps: FileTransferDeps): Promise<void> {
  const root = str(req.query.root);
  const relPath = str(req.query.path);
  const policyRaw = str(req.query.exists) || 'fail';
  if (!root || !deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
  if (!relPath || relPath.length > MAX_REL_PATH || relPath.endsWith('/')) { res.status(400).json({ error: 'Invalid path' }); return; }
  if (policyRaw !== 'fail' && policyRaw !== 'replace' && policyRaw !== 'rename') { res.status(400).json({ error: 'Invalid exists' }); return; }
  const policy: ExistsPolicy = policyRaw;
  // A JSON body was already read by express.json: there is nothing left to save.
  if (req.is('application/json')) { res.status(415).json({ error: 'Send the file as application/octet-stream' }); return; }
  const max = deps.maxUploadBytes ?? MAX_UPLOAD_BYTES;
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > max) {
    res.status(413).json({ error: `Larger than the ${Math.round(max / 1024 ** 2)} MB upload limit`, code: 'too_large' });
    return;
  }

  let full = deps.resolvePath(root, relPath);
  if (!full || full === root) { res.status(400).json({ error: 'Path outside project root' }); return; }
  if (!(await insideRealRoot(root, full))) { res.status(400).json({ error: 'Path outside project root' }); return; }

  const current = await stat(full).catch(() => null);
  if (current?.isDirectory()) { res.status(409).json({ error: 'A folder has that name', code: 'is_directory' }); return; }
  if (current && policy === 'fail') { res.status(409).json({ error: 'A file has that name', code: 'exists', size: current.size }); return; }
  if (current && policy === 'rename') {
    const dir = dirname(full);
    const taken = new Set((await readdir(dir).catch(() => [] as string[])).map((n) => n.toLowerCase()));
    full = join(dir, keepBothName(basename(full), (n) => taken.has(n.toLowerCase())));
  }

  const free = await (deps.freeBytes ?? defaultFreeBytes)(await nearestExisting(dirname(full)));
  if (free !== null && Number.isFinite(declared) && free - declared < MIN_FREE_AFTER_BYTES) {
    res.status(507).json({ error: 'Not enough free disk space on this computer', code: 'no_space' });
    return;
  }

  const dir = dirname(full);
  const temp = join(dir, `.${basename(full)}${TEMP_MARK}${randomUUID().slice(0, 8)}`);
  let size = 0;
  try {
    await mkdir(dir, { recursive: true });
    // The folder may have been created just now: check it again on its real path.
    if (!(await insideRealRoot(root, dir))) { res.status(400).json({ error: 'Path outside project root' }); return; }
    let written = 0;
    await pipeline(req, byteLimit(max, (n) => { written = n; }), createWriteStream(temp, { flags: 'wx' }));
    // A chunked upload had no size to check up front: check the disk once it is in.
    if (!Number.isFinite(declared) && free !== null && free - written < MIN_FREE_AFTER_BYTES) throw new NoSpace();
    await rename(temp, full);
    size = written;
  } catch (err) {
    await rm(temp, { force: true }).catch(() => {});
    if (res.headersSent) return;
    if (err instanceof NoSpace) {
      res.status(507).json({ error: 'Not enough free disk space on this computer', code: 'no_space' });
      return;
    }
    if (err instanceof TooLarge) {
      res.status(413).json({ error: `Larger than the ${Math.round(max / 1024 ** 2)} MB upload limit`, code: 'too_large' });
      return;
    }
    if (req.destroyed || req.aborted) return; // the sender cancelled: nobody is listening
    log.error('files', `Upload failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ error: 'Failed to save the file' });
    return;
  }
  deps.onWritten?.(root);
  res.json({ ok: true, path: relFrom(root, full), size });
}

interface ArchiveEntry { abs: string; name: string; dir: boolean }

/** Every file and empty folder under `top` (symlinks left out), or null past `cap` entries. */
export async function listArchiveEntries(top: string, cap = MAX_ARCHIVE_ENTRIES): Promise<ArchiveEntry[] | null> {
  const out: ArchiveEntry[] = [];
  const walk = async (absDir: string, rel: string): Promise<boolean> => {
    let items: Dirent[];
    try {
      items = await readdir(absDir, { withFileTypes: true });
    } catch {
      return true; // unreadable: left out
    }
    if (items.length === 0 && rel) out.push({ abs: absDir, name: rel + '/', dir: true });
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      const abs = join(absDir, item.name);
      const name = rel ? `${rel}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (!(await walk(abs, name))) return false;
      } else if (item.isFile()) {
        out.push({ abs, name, dir: false });
      }
      if (out.length > cap) return false;
    }
    return true;
  };
  return (await walk(top, '')) ? out : null;
}

async function handleArchive(req: Request, res: Response, deps: FileTransferDeps): Promise<void> {
  const root = str(req.query.root);
  const relPath = str(req.query.path) || '/';
  if (!root || !deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
  if (relPath.length > MAX_REL_PATH) { res.status(400).json({ error: 'Invalid path' }); return; }
  const full = deps.resolvePath(root, relPath);
  if (!full || !(await insideRealRoot(root, full))) { res.status(400).json({ error: 'Path outside project root' }); return; }
  const info = await stat(full).catch(() => null);
  if (!info) { res.status(404).json({ error: 'Folder not found' }); return; }
  if (!info.isDirectory()) { res.status(400).json({ error: 'Not a folder' }); return; }

  const entries = await listArchiveEntries(full);
  if (!entries) { res.status(413).json({ error: `More than ${MAX_ARCHIVE_ENTRIES} files in this folder`, code: 'too_many' }); return; }

  const zip = new ZipFile();
  // yazl reports a file it can't stat or open (unreadable, deleted mid-zip) on the ZipFile, not on its
  // stream: unheard, that is an uncaught exception, which quits the desktop app (crashLogger).
  zip.on('error', (err: Error) => {
    log.warn('files', `Archive of ${relPath} stopped: ${err.message}`);
    res.destroy();
  });
  try {
    for (const e of entries) {
      if (e.dir) zip.addEmptyDirectory(e.name);
      else zip.addFile(e.abs, e.name);
    }
  } catch (err) {
    // yazl refuses some names (one holding "\..\" reads as a way up): say so instead of hanging.
    res.status(400).json({ error: `This folder holds a file name a .zip can't carry: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) });
    return;
  }
  zip.end();
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', attachmentDisposition(`${basename(full) || 'project'}.zip`));
  res.setHeader('Cache-Control', 'no-store');
  try {
    await pipeline(zip.outputStream, res);
  } catch (err) {
    // A file vanished or the receiver went away: the zip is cut short and the download fails.
    log.warn('files', `Archive of ${relPath} stopped: ${err instanceof Error ? err.message : String(err)}`);
    res.destroy();
  }
}

export function createFileTransferRouter(deps: FileTransferDeps): Router {
  const router = Router();
  router.put('/files/upload', (req, res) => { void handleUpload(req, res, deps); });
  router.get('/files/archive', (req, res) => { void handleArchive(req, res, deps); });
  return router;
}
