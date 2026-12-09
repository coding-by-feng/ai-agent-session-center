// `aasc cp` (Dec 9 2026): parsing the two sides, and real uploads/downloads against the server's
// file routes on a throwaway listener. Scratch folders only; no store, SSH or real server.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createFileTransferRouter } from '../server/fileTransfer.js';
import { download, landing, localFiles, parseSide, projectRel, uploadFile, type Target } from '../cli/client/cp.js';
import type { Connection } from '../cli/client/connect.js';
import { CliError } from '../cli/client/exitCodes.js';

let base: string;
let root: string;
let local: string;
let server: Server;
let port: number;

const resolvePath = (r: string, rel: string) => {
  const full = resolve(r, rel.replace(/^\/+/, ''));
  return full === r || full.startsWith(r + sep) ? full : null;
};

beforeAll(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'aasc-cp-')));
  const app = express();
  app.use(express.json());
  // Stand-ins for the two existing routes cp reads: list (is it a folder?) and stream (a file).
  app.get('/api/files/list', (req, res) => {
    const full = resolvePath(String(req.query.root), String(req.query.path));
    if (full && existsSync(full) && statSync(full).isDirectory()) res.json({ items: [] });
    else res.status(400).json({ error: 'Not a directory' });
  });
  app.get('/api/files/stream', (req, res) => {
    const full = resolvePath(String(req.query.root), String(req.query.path));
    if (!full || !existsSync(full)) { res.status(404).json({ error: 'File not found' }); return; }
    res.setHeader('Content-Length', String(statSync(full).size));
    createReadStream(full).pipe(res);
  });
  app.use('/api', createFileTransferRouter({ isAllowedRoot: (r) => r.startsWith(base), resolvePath, freeBytes: async () => null }));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  for (const d of ['p', 'here']) rmSync(join(base, d), { recursive: true, force: true });
  root = join(base, 'p');
  local = join(base, 'here');
  mkdirSync(root);
  mkdirSync(local);
});

function target(): Target {
  const origin = `http://127.0.0.1:${port}`;
  const conn = {
    server: { name: 'vps' },
    auth: { origin, bearer: 't', clientId: 'c', label: 'test' },
    via: 'lan',
    request: async (method: string, path: string) => {
      const r = await fetch(`${origin}${path}`, { method });
      return { status: r.status, data: await r.json().catch(() => null) };
    },
    close: () => {},
  } as unknown as Connection;
  return { conn, root, label: 'vps:2' };
}

describe('parsing', () => {
  it('a side is remote when it has a colon and does not start like a local path', () => {
    expect(parseSide('3:docs/')).toEqual({ kind: 'remote', spec: { ref: '3', path: 'docs/' } });
    expect(parseSide('vps:2:out/a.pdf')).toEqual({ kind: 'remote', spec: { ref: 'vps:2', path: 'out/a.pdf' } });
    expect(parseSide('3:')).toEqual({ kind: 'remote', spec: { ref: '3', path: '' } });
    expect(parseSide('./a:b')).toEqual({ kind: 'local', path: './a:b' });
    expect(parseSide('/tmp/x')).toEqual({ kind: 'local', path: '/tmp/x' });
    expect(parseSide('notes.md')).toEqual({ kind: 'local', path: 'notes.md' });
  });

  it('landing keeps the name for a folder destination', () => {
    expect(projectRel('./docs//a/')).toBe('/docs/a');
    expect(landing('', 'a.txt', false)).toBe('/a.txt');
    expect(landing('deploy/', 'a.txt', false)).toBe('/deploy/a.txt');
    expect(landing('deploy', 'a.txt', true)).toBe('/deploy/a.txt');
    expect(landing('deploy/b.txt', 'a.txt', false)).toBe('/deploy/b.txt');
  });
});

describe('uploads', () => {
  it('a file lands where asked; a second time is refused without --force, replaced with it', async () => {
    writeFileSync(join(local, 'a.bin'), Buffer.from([1, 2, 3]));
    expect(await uploadFile(target(), join(local, 'a.bin'), '/deploy/a.bin', false)).toBe('/deploy/a.bin');
    expect(readFileSync(join(root, 'deploy/a.bin'))).toEqual(Buffer.from([1, 2, 3]));
    writeFileSync(join(local, 'a.bin'), 'new');
    await expect(uploadFile(target(), join(local, 'a.bin'), '/deploy/a.bin', false)).rejects.toThrow(/already exists.*--force/);
    await uploadFile(target(), join(local, 'a.bin'), '/deploy/a.bin', true);
    expect(readFileSync(join(root, 'deploy/a.bin'), 'utf8')).toBe('new');
  });

  it('a local folder lists its files, nested, sorted', () => {
    mkdirSync(join(local, 'site/css'), { recursive: true });
    writeFileSync(join(local, 'site/index.html'), 'i');
    writeFileSync(join(local, 'site/css/a.css'), 'c');
    expect(localFiles(join(local, 'site'))).toEqual(['css/a.css', 'index.html']);
  });
});

describe('downloads', () => {
  it('a file into a folder keeps its name; an existing local file needs --force', async () => {
    writeFileSync(join(root, 'app.log'), 'log');
    const saved = await download(target(), '/app.log', local, false, false);
    expect(saved).toBe(join(local, 'app.log'));
    expect(readFileSync(saved, 'utf8')).toBe('log');
    await expect(download(target(), '/app.log', local, false, false)).rejects.toThrow(/already exists/);
    expect(readdirSync(local)).toEqual(['app.log']);
  });

  it('a folder needs -r and is saved as <name>.zip', async () => {
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'dist/x.js'), 'x');
    await expect(download(target(), '/dist', local, false, false)).rejects.toBeInstanceOf(CliError);
    const saved = await download(target(), '/dist', local, true, false);
    expect(saved).toBe(join(local, 'dist.zip'));
    expect(readFileSync(saved).subarray(0, 2).toString()).toBe('PK');
  });

  it('a missing file says so and leaves nothing behind', async () => {
    await expect(download(target(), '/nope.txt', local, false, false)).rejects.toThrow(/File not found/);
    expect(readdirSync(local)).toEqual([]);
  });
});
