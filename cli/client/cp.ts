/**
 * `aasc cp` (Dec 9 2026): copy files between this computer and a session's project on a server,
 * scp-style. One side is `<session>:<path>` (the session as in aasc ls: `3`, `vps:2`, words from
 * its title; the path is inside the session's project, `3:` alone is its top folder).
 *
 *   aasc cp ./build.tgz 3:deploy/      upload (a trailing / or an existing folder: keep the name)
 *   aasc cp -r ./site 3:www/           a folder, file by file, under www/site/
 *   aasc cp 3:logs/app.log .           download one file
 *   aasc cp -r 3:dist .                a folder, saved as ./dist.zip (left zipped: nothing is
 *                                      unpacked onto this computer by a server)
 *
 * Uploads stream raw (`PUT /api/files/upload`), so size is the server's limit (2 GB), not memory.
 * An existing file on the server is kept unless --force. Progress goes to stderr on a terminal.
 */
import { createReadStream, createWriteStream, existsSync, statSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pinnedCreateConnection } from '../../electron/remote/pinnedTransport.js';
import { basename, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import { flagBool, type ParsedArgs } from './args.js';
import { CliError, EXIT } from './exitCodes.js';
import { identityHeaders } from './http.js';
import type { Connection } from './connect.js';
import type { Ctx } from './context.js';
import { resolveSession } from './sessionCommands.js';
import { cleanText } from './sanitize.js';

export interface RemoteSpec { ref: string; path: string }
export type Side = { kind: 'local'; path: string } | { kind: 'remote'; spec: RemoteSpec };

/** Pure: is this argument `<session>:<path>`? Local paths that hold a colon start with ./ or /. */
export function parseSide(arg: string): Side {
  if (/^[./~]/.test(arg) || /^[A-Za-z]:[\\/]/.test(arg)) return { kind: 'local', path: arg };
  const at = arg.lastIndexOf(':');
  if (at <= 0) return { kind: 'local', path: arg };
  return { kind: 'remote', spec: { ref: arg.slice(0, at), path: arg.slice(at + 1) } };
}

/** Pure: a project path from what was typed ("" and "." are the top folder). */
export function projectRel(path: string): string {
  const parts = path.split('/').filter((p) => p && p !== '.');
  return '/' + parts.join('/');
}

/** Pure: where a file named `name` lands for a destination path; `isDir` says the destination is a folder. */
export function landing(dest: string, name: string, isDir: boolean): string {
  const rel = projectRel(dest);
  if (isDir || dest === '' || dest.endsWith('/')) return rel === '/' ? `/${name}` : `${rel}/${name}`;
  return rel;
}

export interface Target { conn: Connection; root: string; label: string }

export interface TransferIo {
  progress?: (line: string) => void;
}

/** One raw request to the server, by its tunnel socket (SSH) or its origin, streaming both ways. */
export function rawRequest(conn: Connection, method: 'GET' | 'PUT', path: string, headers: Record<string, string>, body?: Readable, length?: number): Promise<IncomingMessage> {
  return new Promise((done, fail) => {
    const all: Record<string, string> = { ...identityHeaders(conn.auth), ...headers };
    if (length !== undefined) all['Content-Length'] = String(length);
    const onResponse = (res: IncomingMessage) => {
      // The server answered before taking the whole body (exists, too large): stop sending the rest.
      if (body && res.statusCode !== 200) {
        body.unpipe();
        body.destroy();
        res.on('end', () => req.destroy());
      }
      done(res);
    };
    const req = conn.socketPath
      ? httpRequest({ socketPath: conn.socketPath, method, path, headers: { ...all, Host: 'localhost' } }, onResponse)
      : conn.auth.origin.startsWith('https:')
        // A pinned server: the request's only socket is one checked against the pin, before a header or a byte goes out.
        ? httpsRequest(new URL(path, conn.auth.origin), { method, headers: all, ...(conn.pin ? { createConnection: pinnedCreateConnection(conn.pin) as never } : {}) }, onResponse)
        : httpRequest(new URL(path, conn.auth.origin), { method, headers: all }, onResponse);
    req.on('error', fail);
    if (body) {
      body.on('error', (e) => req.destroy(e));
      body.pipe(req);
    } else {
      req.end();
    }
  });
}

async function readJson(res: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of res) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) break;
    chunks.push(c as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function fail(target: Target, status: number, body: Record<string, unknown>, what: string): never {
  if (status === 401) throw new CliError(EXIT.NOT_SIGNED_IN, `${target.conn.server.name} didn’t accept this computer’s sign-in.`);
  if (status === 404 && body.error === undefined) {
    throw new CliError(EXIT.UNREACHABLE, `${target.conn.server.name}’s AASC is too old for aasc cp. Update it, then try again.`);
  }
  const msg = typeof body.error === 'string' ? cleanText(body.error) : `HTTP ${status}`;
  throw new CliError(EXIT.USAGE, `${what}: ${msg}`);
}

/** True when the project path is a folder on the server. */
export async function remoteIsDir(target: Target, rel: string): Promise<boolean> {
  const q = new URLSearchParams({ root: target.root, path: rel });
  const a = await target.conn.request('GET', `/api/files/list?${q.toString()}`);
  return a.status === 200;
}

function meter(io: TransferIo, name: string, total: number) {
  let last = -1;
  return (sent: number) => {
    const p = total > 0 ? Math.floor((sent / total) * 100) : 100;
    if (p !== last && (p % 5 === 0 || p === 100)) { last = p; io.progress?.(`${name} ${p}%`); }
  };
}

/** Upload one local file to the project path `rel`. Answers where the server saved it. */
export async function uploadFile(target: Target, local: string, rel: string, force: boolean, io: TransferIo = {}): Promise<string> {
  const size = statSync(local).size;
  const q = new URLSearchParams({ root: target.root, path: rel, exists: force ? 'replace' : 'fail' });
  const stream = createReadStream(local);
  const tick = meter(io, basename(local), size);
  let sent = 0;
  stream.on('data', (c) => { sent += (c as Buffer).length; tick(sent); });
  const res = await rawRequest(target.conn, 'PUT', `/api/files/upload?${q.toString()}`, { 'Content-Type': 'application/octet-stream' }, stream, size);
  const body = await readJson(res);
  if (res.statusCode === 409 && body.code === 'exists') {
    throw new CliError(EXIT.USAGE, `${target.label}:${rel} already exists. Use --force to replace it.`);
  }
  if (res.statusCode !== 200) fail(target, res.statusCode ?? 0, body, `Upload of ${basename(local)}`);
  return typeof body.path === 'string' ? body.path : rel;
}

/** Every file under a local folder, as paths relative to it (symlinks left out). */
export function localFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (abs: string) => {
    for (const item of readdirSync(abs, { withFileTypes: true })) {
      if (item.isSymbolicLink()) continue;
      const p = join(abs, item.name);
      if (item.isDirectory()) walk(p);
      else if (item.isFile()) out.push(relative(dir, p).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

/** Save a response body to `dest` through a temp file, so a cut-off download leaves nothing. */
async function saveTo(res: IncomingMessage, dest: string, io: TransferIo): Promise<number> {
  const total = Number(res.headers['content-length'] ?? 0);
  const tick = meter(io, basename(dest), total);
  let got = 0;
  res.on('data', (c) => { got += (c as Buffer).length; if (total) tick(got); });
  const temp = `${dest}.aasc-part-${randomBytes(4).toString('hex')}`;
  try {
    await pipeline(res, createWriteStream(temp, { flags: 'wx' }));
    renameSync(temp, dest);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
  return got;
}

/** Download a project file or (recursive) folder into `localDest` (a folder, or a file name). */
export async function download(target: Target, rel: string, localDest: string, recursive: boolean, force: boolean, io: TransferIo = {}): Promise<string> {
  const isDir = await remoteIsDir(target, rel);
  if (isDir && !recursive) throw new CliError(EXIT.USAGE, `${target.label}:${rel} is a folder. Use -r to download it (as a .zip).`);
  const name = isDir ? `${rel === '/' ? basename(target.root) : basename(rel)}.zip` : basename(rel);
  const dest = existsSync(localDest) && statSync(localDest).isDirectory() ? join(localDest, name) : resolve(localDest);
  if (existsSync(dest) && !force) throw new CliError(EXIT.USAGE, `${dest} already exists. Use --force to replace it.`);
  const q = new URLSearchParams({ root: target.root, path: rel });
  const path = isDir ? `/api/files/archive?${q.toString()}` : `/api/files/stream?${q.toString()}&download=1`;
  const res = await rawRequest(target.conn, 'GET', path, {});
  if (res.statusCode !== 200) fail(target, res.statusCode ?? 0, await readJson(res), `Download of ${rel}`);
  if (force) rmSync(dest, { force: true });
  await saveTo(res, dest, io);
  return dest;
}

function projectOf(session: unknown): string | null {
  const p = (session as { projectPath?: unknown }).projectPath;
  return typeof p === 'string' && p.startsWith('/') ? p : null;
}

export async function cmdCp(ctx: Ctx, args: ParsedArgs): Promise<number> {
  const [a, b, extra] = args.positionals;
  if (!a || !b || extra !== undefined) throw new CliError(EXIT.USAGE, 'Usage: aasc cp [-r] [--force] <from> <to>, one side as <session>:<path>');
  const from = parseSide(a);
  const to = parseSide(b);
  if ((from.kind === 'remote') === (to.kind === 'remote')) {
    throw new CliError(EXIT.USAGE, 'One side must be on a server, as <session>:<path> (for example 3:docs/), and the other on this computer.');
  }
  const recursive = flagBool(args, 'recursive');
  const force = flagBool(args, 'force');
  const spec = from.kind === 'remote' ? from.spec : (to as Extract<Side, { kind: 'remote' }>).spec;
  const { conn, session, label } = await resolveSession(ctx, spec.ref);
  try {
    const root = projectOf(session);
    if (!root) throw new CliError(EXIT.NOT_FOUND, `${label} has no project folder aasc can reach.`);
    const target: Target = { conn, root, label };
    const io: TransferIo = process.stderr.isTTY ? { progress: (l) => process.stderr.write(`\r\x1b[K${l}`) } : {};
    const endLine = () => { if (io.progress) process.stderr.write('\r\x1b[K'); };

    if (from.kind === 'remote') {
      const saved = await download(target, projectRel(spec.path), (to as Extract<Side, { kind: 'local' }>).path, recursive, force, io);
      endLine();
      ctx.out(`Saved ${saved}`);
      return EXIT.OK;
    }

    const local = resolve(from.path);
    if (!existsSync(local)) throw new CliError(EXIT.USAGE, `${from.path} doesn’t exist.`);
    const destIsDir = spec.path === '' || spec.path.endsWith('/') || await remoteIsDir(target, projectRel(spec.path));
    if (statSync(local).isDirectory()) {
      if (!recursive) throw new CliError(EXIT.USAGE, `${from.path} is a folder. Use -r to upload it.`);
      const base = landing(spec.path, basename(local), destIsDir);
      const files = localFiles(local);
      for (const f of files) await uploadFile(target, join(local, f), `${base}/${f}`, force, io);
      endLine();
      ctx.out(`Uploaded ${files.length} file${files.length === 1 ? '' : 's'} to ${label}:${base}`);
      return EXIT.OK;
    }
    const saved = await uploadFile(target, local, landing(spec.path, basename(local), destIsDir), force, io);
    endLine();
    ctx.out(`Uploaded to ${label}:${saved}`);
    return EXIT.OK;
  } finally {
    conn.close();
  }
}
