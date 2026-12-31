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
import { lstat, mkdir, readdir, realpath, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { z } from 'zod';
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
/** A chunked upload's pieces: small enough for every proxy in front of a VPS (Cloudflare and many nginx set-ups stop at 100 MB). */
export const CHUNK_BYTES = 8 * 1024 ** 2;
/** A chunked upload nobody has sent to for this long is dropped with its temp file. */
export const UPLOAD_IDLE_MS = 24 * 60 * 60 * 1000;
/** At most this many chunked uploads open at once. */
export const MAX_OPEN_UPLOADS = 200;

export type ExistsPolicy = 'fail' | 'replace' | 'rename';

export interface FileTransferDeps {
  isAllowedRoot: (root: string) => boolean;
  resolvePath: (root: string, relPath: string) => string | null;
  /** What a .zip for this request leaves out (false). Absent: nothing. */
  zipKeep?: (req: Request) => ((abs: string) => boolean) | undefined;
  /** After a write: refresh the project's file index. */
  onWritten?: (root: string) => void;
  /** Free bytes on the disk holding `dir`; null when unknown. Injected by tests. */
  freeBytes?: (dir: string) => Promise<number | null>;
  maxUploadBytes?: number;
  /** The largest piece of a chunked upload (CHUNK_BYTES); tests set a few bytes. */
  chunkBytes?: number;
  /** The clock for idle chunked uploads; tests move it. */
  now?: () => number;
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

/** Every file and empty folder under `top` (symlinks and what `keep` refuses left out), or null past `cap` entries. */
export async function listArchiveEntries(
  top: string, cap = MAX_ARCHIVE_ENTRIES, keep: (abs: string) => boolean = () => true,
): Promise<ArchiveEntry[] | null> {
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
      if (!keep(abs)) continue;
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

/**
 * Dec 16 2026: `paths` (repeated) zips a selection, each file or folder under its own name, as
 * "<project>-selection.zip"; the same symlink and size rules as a folder.
 */
async function handleSelectionArchive(req: Request, res: Response, deps: FileTransferDeps, paths: string[]): Promise<void> {
  const root = str(req.query.root);
  if (!root || !deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
  if (paths.length > 1000 || paths.some((p) => !p || p.length > MAX_REL_PATH)) { res.status(400).json({ error: 'Invalid path' }); return; }
  const entries: ArchiveEntry[] = [];
  const names = new Set<string>();
  for (const relPath of paths) {
    const full = deps.resolvePath(root, relPath);
    if (!full || full === root || !(await insideRealRoot(root, full))) { res.status(400).json({ error: 'Path outside project root' }); return; }
    const info = await lstat(full).catch(() => null);
    if (!info || info.isSymbolicLink()) continue;
    // Two chosen items with one name (a/x and b/x) would collide at the top of the zip: number the later one.
    const top = names.has(basename(full).toLowerCase())
      ? keepBothName(basename(full), (n) => names.has(n.toLowerCase()))
      : basename(full);
    names.add(top.toLowerCase());
    if (info.isDirectory()) {
      const inner = await listArchiveEntries(full, MAX_ARCHIVE_ENTRIES - entries.length, deps.zipKeep?.(req));
      if (!inner) { res.status(413).json({ error: `More than ${MAX_ARCHIVE_ENTRIES} files chosen`, code: 'too_many' }); return; }
      if (inner.length === 0) entries.push({ abs: full, name: `${top}/`, dir: true });
      for (const e of inner) entries.push({ ...e, name: `${top}/${e.name}` });
    } else if (info.isFile()) {
      entries.push({ abs: full, name: top, dir: false });
    }
  }
  await sendZip(res, entries, `${basename(root) || 'project'}-selection.zip`, 'a selection');
}

async function handleArchive(req: Request, res: Response, deps: FileTransferDeps): Promise<void> {
  const many = req.query.paths;
  if (many !== undefined) {
    await handleSelectionArchive(req, res, deps, (Array.isArray(many) ? many : [many]).map((p) => String(p)));
    return;
  }
  const root = str(req.query.root);
  const relPath = str(req.query.path) || '/';
  if (!root || !deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
  if (relPath.length > MAX_REL_PATH) { res.status(400).json({ error: 'Invalid path' }); return; }
  const full = deps.resolvePath(root, relPath);
  if (!full || !(await insideRealRoot(root, full))) { res.status(400).json({ error: 'Path outside project root' }); return; }
  const info = await stat(full).catch(() => null);
  if (!info) { res.status(404).json({ error: 'Folder not found' }); return; }
  if (!info.isDirectory()) { res.status(400).json({ error: 'Not a folder' }); return; }

  await sendFolderZip(res, full, relPath, deps.zipKeep?.(req));
}

/** One folder as "<name>.zip". `keep`: a phone's zip leaves out what it may not read (phoneFolderKeep). */
export async function sendFolderZip(res: Response, full: string, what: string, keep?: (abs: string) => boolean): Promise<void> {
  const entries = await listArchiveEntries(full, MAX_ARCHIVE_ENTRIES, keep);
  if (!entries) { res.status(413).json({ error: `More than ${MAX_ARCHIVE_ENTRIES} files in this folder`, code: 'too_many' }); return; }
  await sendZip(res, entries, `${basename(full) || 'project'}.zip`, what);
}

/** Streams `entries` as a .zip named `fileName`; `what` names it in the log. */
async function sendZip(res: Response, entries: ArchiveEntry[], fileName: string, what: string): Promise<void> {
  const zip = new ZipFile();
  // yazl reports a file it can't stat or open (unreadable, deleted mid-zip) on the ZipFile, not on its
  // stream: unheard, that is an uncaught exception, which quits the desktop app (crashLogger).
  zip.on('error', (err: Error) => {
    log.warn('files', `Archive of ${what} stopped: ${err.message}`);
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
  res.setHeader('Content-Disposition', attachmentDisposition(fileName));
  res.setHeader('Cache-Control', 'no-store');
  try {
    await pipeline(zip.outputStream, res);
  } catch (err) {
    // A file vanished or the receiver went away: the zip is cut short and the download fails.
    log.warn('files', `Archive of ${what} stopped: ${err instanceof Error ? err.message : String(err)}`);
    res.destroy();
  }
}

// ---------------------------------------------------------------------------
// Chunked, resumable uploads (Dec 16 2026, VPS file management P1)
//
//   POST   /api/files/uploads                 { root, path, size, exists? } → { id, chunkSize }
//   PUT    /api/files/uploads/:id?root&offset  raw bytes, at most chunkSize, inside [0, size)
//   GET    /api/files/uploads/:id?root         { size, received: [[from, to)…], missing: […] }
//   POST   /api/files/uploads/:id/complete?root → { path, size } once every byte is in
//   DELETE /api/files/uploads/:id?root         cancel: the temp file goes
//
// No size cap but the disk (MIN_FREE_AFTER_BYTES stays free). Pieces may come in any order and twice (a retry after a
// dropped connection). The file is written to a hidden temp file beside the target and renamed into place only when
// complete, after the exists policy is checked again. Every call names the project root, which must be the upload's
// own: the remote-device guard (fileRoots.ts) checks that root before any of these run. Uploads live in memory: one
// cut off by a restart is answered 404 and sent again from the start.
// ---------------------------------------------------------------------------

type Range = [number, number];

interface ChunkedUpload {
  id: string;
  root: string;
  target: string;
  temp: string;
  size: number;
  policy: ExistsPolicy;
  received: Range[];
  lastAt: number;
}

/** Pure: `ranges` plus [from, to), merged and sorted. */
export function addRange(ranges: readonly Range[], from: number, to: number): Range[] {
  const all = [...ranges, [from, to] as Range].filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Range[] = [];
  for (const [a, b] of all) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Pure: the parts of [0, size) that `ranges` leave out. */
export function missingRanges(ranges: readonly Range[], size: number): Range[] {
  const out: Range[] = [];
  let at = 0;
  for (const [a, b] of ranges) {
    if (a > at) out.push([at, Math.min(a, size)]);
    at = Math.max(at, b);
  }
  if (at < size) out.push([at, size]);
  return out.filter(([a, b]) => b > a);
}

const uploadBody = z.object({
  root: z.string().min(1),
  path: z.string().min(1).max(MAX_REL_PATH),
  size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  exists: z.enum(['fail', 'replace', 'rename']).optional(),
}).strict();

function chunkedRoutes(router: Router, deps: FileTransferDeps): void {
  const uploads = new Map<string, ChunkedUpload>();
  const now = deps.now ?? Date.now;
  const chunkMax = deps.chunkBytes ?? CHUNK_BYTES;

  const sweep = async (): Promise<void> => {
    for (const u of [...uploads.values()]) {
      if (now() - u.lastAt < UPLOAD_IDLE_MS) continue;
      uploads.delete(u.id);
      await rm(u.temp, { force: true }).catch(() => {});
    }
  };
  /** The upload this call names, when the root it names is the upload's own. */
  const find = (req: Request): ChunkedUpload | null => {
    const u = uploads.get(String(req.params.id));
    return u && u.root === str(req.query.root) ? u : null;
  };

  router.post('/files/uploads', async (req: Request, res: Response) => {
    await sweep();
    const parsed = uploadBody.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'The body is { root, path, size, exists? }' }); return; }
    const { root, path: relPath, size } = parsed.data;
    const policy: ExistsPolicy = parsed.data.exists ?? 'fail';
    if (!deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
    if (relPath.endsWith('/')) { res.status(400).json({ error: 'Invalid path' }); return; }
    if (uploads.size >= MAX_OPEN_UPLOADS) { res.status(429).json({ error: 'Too many uploads open at once', code: 'too_many' }); return; }
    const full = deps.resolvePath(root, relPath);
    if (!full || full === root || !(await insideRealRoot(root, full))) { res.status(400).json({ error: 'Path outside project root' }); return; }
    const current = await stat(full).catch(() => null);
    if (current?.isDirectory()) { res.status(409).json({ error: 'A folder has that name', code: 'is_directory' }); return; }
    if (current && policy === 'fail') { res.status(409).json({ error: 'A file has that name', code: 'exists', size: current.size }); return; }
    const free = await (deps.freeBytes ?? defaultFreeBytes)(await nearestExisting(dirname(full)));
    if (free !== null && free - size < MIN_FREE_AFTER_BYTES) {
      res.status(507).json({ error: 'Not enough free disk space on this computer', code: 'no_space' });
      return;
    }
    const dir = dirname(full);
    const id = randomUUID();
    const temp = join(dir, `.${basename(full)}${TEMP_MARK}${id.slice(0, 8)}`);
    try {
      await mkdir(dir, { recursive: true });
      if (!(await insideRealRoot(root, dir))) { res.status(400).json({ error: 'Path outside project root' }); return; }
      await writeFile(temp, '', { flag: 'wx' });
    } catch (err) {
      log.error('files', `Starting an upload failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ error: 'Failed to start the upload' });
      return;
    }
    uploads.set(id, { id, root, target: full, temp, size, policy, received: [], lastAt: now() });
    res.json({ ok: true, id, chunkSize: chunkMax });
  });

  router.put('/files/uploads/:id', async (req: Request, res: Response) => {
    const u = find(req);
    if (!u) { res.status(404).json({ error: 'No such upload: start it again', code: 'gone' }); return; }
    if (req.is('application/json')) { res.status(415).json({ error: 'Send the piece as application/octet-stream' }); return; }
    const offset = Number(str(req.query.offset));
    if (!Number.isInteger(offset) || offset < 0 || offset >= Math.max(u.size, 1)) { res.status(400).json({ error: 'Invalid offset' }); return; }
    const max = Math.min(chunkMax, u.size - offset);
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > max) { res.status(400).json({ error: `A piece here is at most ${max} bytes`, code: 'too_large' }); return; }
    let written = 0;
    try {
      await pipeline(req, byteLimit(max, (n) => { written = n; }), createWriteStream(u.temp, { flags: 'r+', start: offset }));
    } catch (err) {
      if (res.headersSent) return;
      if (err instanceof TooLarge) { res.status(400).json({ error: `A piece here is at most ${max} bytes`, code: 'too_large' }); return; }
      if (req.destroyed || req.aborted) return;
      log.error('files', `An upload piece failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ error: 'Failed to save the piece' });
      return;
    }
    // The upload may have been cancelled while this piece was in flight.
    if (uploads.get(u.id) !== u) { res.status(404).json({ error: 'No such upload: start it again', code: 'gone' }); return; }
    u.received = addRange(u.received, offset, offset + written);
    u.lastAt = now();
    res.json({ ok: true, received: written });
  });

  router.get('/files/uploads/:id', (req: Request, res: Response) => {
    const u = find(req);
    if (!u) { res.status(404).json({ error: 'No such upload: start it again', code: 'gone' }); return; }
    res.json({ ok: true, size: u.size, received: u.received, missing: missingRanges(u.received, u.size) });
  });

  router.post('/files/uploads/:id/complete', async (req: Request, res: Response) => {
    const u = find(req);
    if (!u) { res.status(404).json({ error: 'No such upload: start it again', code: 'gone' }); return; }
    const missing = missingRanges(u.received, u.size);
    if (missing.length > 0) { res.status(409).json({ error: 'Some of the file has not arrived', code: 'incomplete', missing }); return; }
    let full = u.target;
    const current = await stat(full).catch(() => null);
    if (current?.isDirectory()) { res.status(409).json({ error: 'A folder has that name', code: 'is_directory' }); return; }
    if (current && u.policy === 'fail') { res.status(409).json({ error: 'A file has that name', code: 'exists', size: current.size }); return; }
    if (current && u.policy === 'rename') {
      const dir = dirname(full);
      const taken = new Set((await readdir(dir).catch(() => [] as string[])).map((n) => n.toLowerCase()));
      full = join(dir, keepBothName(basename(full), (n) => taken.has(n.toLowerCase())));
    }
    try {
      const info = await stat(u.temp);
      if (info.size !== u.size) { res.status(409).json({ error: 'The saved size does not match', code: 'incomplete', missing: [[info.size, u.size]] }); return; }
      await rename(u.temp, full);
    } catch (err) {
      log.error('files', `Finishing an upload failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ error: 'Failed to save the file' });
      return;
    }
    uploads.delete(u.id);
    deps.onWritten?.(u.root);
    res.json({ ok: true, path: relFrom(u.root, full), size: u.size });
  });

  router.delete('/files/uploads/:id', async (req: Request, res: Response) => {
    const u = find(req);
    if (!u) { res.status(404).json({ error: 'No such upload', code: 'gone' }); return; }
    uploads.delete(u.id);
    await rm(u.temp, { force: true }).catch(() => {});
    res.json({ ok: true });
  });
}

/**
 * PUT /api/files/content?root&path (Dec 16 2026, P3): an edited text file, as the raw body (no JSON, no size cap: a chunked upload may be larger than one request's; the free-space floor applies). With
 * `X-AASC-Base-Mtime` (the `mtimeMs` /files/read gave), a file changed since then is refused 412 `{ code: 'changed' }`
 * and left as it is: someone else's save, or an agent's edit, is never lost to an editor that read it earlier. Without
 * it (a new file, or the person chose Overwrite) it saves. Written to a temp file and renamed into place.
 */
async function handleContent(req: Request, res: Response, deps: FileTransferDeps): Promise<void> {
  const root = str(req.query.root);
  const relPath = str(req.query.path);
  if (!root || !deps.isAllowedRoot(root)) { res.status(400).json({ error: 'Invalid project root' }); return; }
  if (!relPath || relPath.length > MAX_REL_PATH || relPath.endsWith('/')) { res.status(400).json({ error: 'Invalid path' }); return; }
  if (req.is('application/json')) { res.status(415).json({ error: 'Send the text as text/plain' }); return; }
  const full = deps.resolvePath(root, relPath);
  if (!full || full === root || !(await insideRealRoot(root, full))) { res.status(400).json({ error: 'Path outside project root' }); return; }
  const current = await stat(full).catch(() => null);
  if (current?.isDirectory()) { res.status(409).json({ error: 'A folder has that name', code: 'is_directory' }); return; }
  const baseRaw = req.headers['x-aasc-base-mtime'];
  const base = typeof baseRaw === 'string' && baseRaw !== '' ? Number(baseRaw) : null;
  if (base !== null && current && current.mtimeMs !== base) {
    res.status(412).json({ error: 'It was changed on this computer since you opened it', code: 'changed', mtimeMs: current.mtimeMs });
    return;
  }
  const free = await (deps.freeBytes ?? defaultFreeBytes)(await nearestExisting(dirname(full)));
  const room = free === null ? Infinity : free - MIN_FREE_AFTER_BYTES;
  const dir = dirname(full);
  const temp = join(dir, `.${basename(full)}${TEMP_MARK}${randomUUID().slice(0, 8)}`);
  try {
    await mkdir(dir, { recursive: true });
    if (!(await insideRealRoot(root, dir))) { res.status(400).json({ error: 'Path outside project root' }); return; }
    await pipeline(req, byteLimit(room, () => {}), createWriteStream(temp, { flags: 'wx', mode: current ? current.mode & 0o777 : 0o644 }));
    await rename(temp, full);
  } catch (err) {
    await rm(temp, { force: true }).catch(() => {});
    if (res.headersSent) return;
    if (err instanceof TooLarge) {
      // The rest of the body is never read, so this connection can't carry another request.
      res.set('Connection', 'close').status(507).json({ error: 'Not enough free disk space on this computer', code: 'no_space' });
      return;
    }
    if (req.destroyed || req.aborted) return;
    log.error('files', `Saving a file failed: ${err instanceof Error ? err.message : String(err)}`);
    res.status(500).json({ error: 'Failed to save the file' });
    return;
  }
  const saved = await stat(full);
  deps.onWritten?.(root);
  res.json({ ok: true, path: relFrom(root, full), size: saved.size, mtimeMs: saved.mtimeMs });
}

export function createFileTransferRouter(deps: FileTransferDeps): Router {
  const router = Router();
  router.put('/files/upload', (req, res) => { void handleUpload(req, res, deps); });
  router.put('/files/content', (req, res) => { void handleContent(req, res, deps); });
  router.get('/files/archive', (req, res) => { void handleArchive(req, res, deps); });
  chunkedRoutes(router, deps);
  return router;
}
