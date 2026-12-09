// Upload and folder download (Dec 9 2026): `PUT /api/files/upload` streams raw bytes into a project
// (no base64, no 50 MB JSON limit), never overwrites by surprise, leaves nothing behind when cut off,
// and stays inside the project on the real path; `GET /api/files/archive` zips a folder without its
// symlinks. A scratch folder only: nothing outside it is read or written.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import yauzl from 'yauzl';
import { createFileTransferRouter, keepBothName, MIN_FREE_AFTER_BYTES } from '../server/fileTransfer.js';

let base: string;
let root: string;
let outside: string;
let server: Server;
let port: number;
let free: number | null = null;
const written: string[] = [];

function resolveProjectPath(projectRoot: string, relPath: string): string | null {
  const cleaned = relPath.replace(/^\/+/, '');
  const resolved = resolve(projectRoot, cleaned);
  if (resolved !== projectRoot && !resolved.startsWith(projectRoot + sep)) return null;
  return resolved;
}

beforeAll(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'aasc-ft-')));
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use('/api', createFileTransferRouter({
    isAllowedRoot: (r) => r.startsWith(base),
    resolvePath: resolveProjectPath,
    onWritten: (r) => written.push(r),
    freeBytes: async () => free,
    maxUploadBytes: 1024 * 1024,
  }));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(join(base, 'p'), { recursive: true, force: true });
  rmSync(join(base, 'out'), { recursive: true, force: true });
  root = join(base, 'p');
  outside = join(base, 'out');
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  free = null;
  written.length = 0;
});

const url = (path: string, q: Record<string, string>) =>
  `http://127.0.0.1:${port}/api${path}?${new URLSearchParams(q).toString()}`;

function put(q: Record<string, string>, body: Buffer | string, type = 'application/octet-stream') {
  return fetch(url('/files/upload', { root, ...q }), { method: 'PUT', headers: { 'Content-Type': type }, body });
}

describe('keepBothName', () => {
  it('numbers before the extension, and past names already taken', () => {
    const taken = new Set(['a (2).txt']);
    expect(keepBothName('a.txt', (n) => taken.has(n))).toBe('a (3).txt');
    expect(keepBothName('Makefile', () => false)).toBe('Makefile (2)');
    expect(keepBothName('.env', () => false)).toBe('.env (2)');
  });
});

describe('PUT /api/files/upload', () => {
  it('saves the raw bytes, binary intact, creating folders on the way', async () => {
    const bytes = Buffer.from([0, 255, 1, 254, 10, 13]);
    const res = await put({ path: '/sub/dir/blob.bin' }, bytes);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, path: '/sub/dir/blob.bin', size: 6 });
    expect(readFileSync(join(root, 'sub/dir/blob.bin')).equals(bytes)).toBe(true);
    expect(written).toEqual([root]);
  });

  it('never overwrites by default; replace replaces; rename keeps both', async () => {
    writeFileSync(join(root, 'notes.md'), 'old');
    const refused = await put({ path: '/notes.md' }, 'new');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'exists', size: 3 });
    expect(readFileSync(join(root, 'notes.md'), 'utf8')).toBe('old');

    const renamed = await put({ path: '/notes.md', exists: 'rename' }, 'second');
    expect(await renamed.json()).toMatchObject({ path: '/notes (2).md' });
    expect(readFileSync(join(root, 'notes (2).md'), 'utf8')).toBe('second');

    expect((await put({ path: '/notes.md', exists: 'replace' }, 'new')).status).toBe(200);
    expect(readFileSync(join(root, 'notes.md'), 'utf8')).toBe('new');
  });

  it('refuses a folder of that name, paths outside the project, and a symlinked way out', async () => {
    mkdirSync(join(root, 'dir'));
    expect((await put({ path: '/dir', exists: 'replace' }, 'x')).status).toBe(409);
    expect((await put({ path: '/../out/x.txt' }, 'x')).status).toBe(400);
    symlinkSync(outside, join(root, 'link'));
    expect((await put({ path: '/link/escape.txt' }, 'x')).status).toBe(400);
    expect(readdirSync(outside)).toEqual([]);
    expect((await fetch(url('/files/upload', { root: '/etc', path: '/x' }), { method: 'PUT', body: 'x' })).status).toBe(400);
  });

  it('refuses past the size limit, and leaves no file or temp file behind', async () => {
    const res = await put({ path: '/big.bin' }, Buffer.alloc(1024 * 1024 + 1));
    expect(res.status).toBe(413);
    expect(readdirSync(root)).toEqual([]);
  });

  it('a streamed body past the limit (no Content-Length) is cut off the same way', async () => {
    const status = await new Promise<number>((done, fail) => {
      const req = httpRequest(url('/files/upload', { root, path: '/chunked.bin' }), {
        method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'Transfer-Encoding': 'chunked' },
      }, (res) => { res.resume(); done(res.statusCode ?? 0); });
      req.on('error', fail);
      for (let i = 0; i < 20; i++) req.write(Buffer.alloc(64 * 1024));
      req.end();
    }).catch(() => 413);
    expect(status).toBe(413);
    await new Promise((r) => setTimeout(r, 50));
    expect(readdirSync(root)).toEqual([]);
  });

  it('a sender that goes away mid-upload leaves nothing behind', async () => {
    await new Promise<void>((done) => {
      const req = httpRequest(url('/files/upload', { root, path: '/cut.bin' }), {
        method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '500000' },
      });
      req.on('error', () => done());
      req.write(Buffer.alloc(1000));
      setTimeout(() => { req.destroy(); setTimeout(done, 150); }, 50);
    });
    expect(readdirSync(root)).toEqual([]);
  });

  it('refuses when the disk would be left with less than 1 GB free', async () => {
    free = MIN_FREE_AFTER_BYTES + 5;
    const res = await put({ path: '/x.bin' }, Buffer.alloc(10));
    expect(res.status).toBe(507);
    expect(existsSync(join(root, 'x.bin'))).toBe(false);
  });

  it('a JSON body is refused, not saved as an empty file', async () => {
    const res = await put({ path: '/x.json' }, '{"a":1}', 'application/json');
    expect(res.status).toBe(415);
    expect(existsSync(join(root, 'x.json'))).toBe(false);
  });
});

async function zipNames(buf: Buffer): Promise<Record<string, string>> {
  return new Promise((done, fail) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) { fail(err); return; }
      const out: Record<string, string> = {};
      zip.on('entry', (entry: yauzl.Entry) => {
        if (entry.fileName.endsWith('/')) { out[entry.fileName] = ''; zip.readEntry(); return; }
        zip.openReadStream(entry, (e, s) => {
          if (e || !s) { fail(e); return; }
          const parts: Buffer[] = [];
          s.on('data', (c: Buffer) => parts.push(c));
          s.on('end', () => { out[entry.fileName] = Buffer.concat(parts).toString(); zip.readEntry(); });
        });
      });
      zip.on('end', () => done(out));
      zip.readEntry();
    });
  });
}

describe('GET /api/files/archive', () => {
  it('zips the folder with its tree and empty folders, as <name>.zip, without symlinks', async () => {
    mkdirSync(join(root, 'docs/deep'), { recursive: true });
    mkdirSync(join(root, 'docs/empty'));
    writeFileSync(join(root, 'docs/a.md'), 'A');
    writeFileSync(join(root, 'docs/deep/b.txt'), 'B');
    writeFileSync(join(outside, 'secret.txt'), 'S');
    symlinkSync(join(outside, 'secret.txt'), join(root, 'docs/leak.txt'));
    symlinkSync(outside, join(root, 'docs/leakdir'));
    const res = await fetch(url('/files/archive', { root, path: '/docs' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toContain('docs.zip');
    const names = await zipNames(Buffer.from(await res.arrayBuffer()));
    expect(names).toEqual({ 'a.md': 'A', 'deep/b.txt': 'B', 'empty/': '' });
  });

  it('refuses a file, a missing folder, and a folder reached through a symlink out of the project', async () => {
    writeFileSync(join(root, 'f.txt'), 'x');
    expect((await fetch(url('/files/archive', { root, path: '/f.txt' }))).status).toBe(400);
    expect((await fetch(url('/files/archive', { root, path: '/nope' }))).status).toBe(404);
    symlinkSync(outside, join(root, 'link'));
    expect((await fetch(url('/files/archive', { root, path: '/link' }))).status).toBe(400);
    expect((await fetch(url('/files/archive', { root, path: '/../out' }))).status).toBe(400);
  });
});

describe('a paired phone', () => {
  it('reaches neither route: they are not on its allow-list', async () => {
    const { phoneRuleFor } = await import('../server/mobile/phoneProfile.js');
    expect(phoneRuleFor('PUT', '/files/upload')).toBeNull();
    expect(phoneRuleFor('GET', '/files/archive')).toBeNull();
    expect(phoneRuleFor('GET', '/files/stream')).toBe('files'); // unchanged
  });
});

describe('archive and upload edge cases (review, Dec 9 2026)', () => {
  it('an unreadable file ends that download without an uncaught error', async () => {
    mkdirSync(join(root, 'locked'));
    writeFileSync(join(root, 'locked/a.txt'), 'A');
    writeFileSync(join(root, 'locked/secret.txt'), 'S');
    const { chmodSync } = await import('node:fs');
    chmodSync(join(root, 'locked/secret.txt'), 0o000);
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => uncaught.push(e);
    process.on('uncaughtException', onUncaught);
    try {
      const outcome = await fetch(url('/files/archive', { root, path: '/locked' }))
        .then((r) => r.arrayBuffer().then(() => 'finished', () => 'cut'), () => 'cut');
      await new Promise((r) => setTimeout(r, 100));
      expect(uncaught).toEqual([]);
      expect(['finished', 'cut']).toContain(outcome);
      // the server still answers afterwards
      expect((await fetch(url('/files/archive', { root, path: '/nope' }))).status).toBe(404);
    } finally {
      process.off('uncaughtException', onUncaught);
      chmodSync(join(root, 'locked/secret.txt'), 0o600);
    }
  });

  it('a name a .zip cannot carry is a 400, not a hang', async () => {
    mkdirSync(join(root, 'odd'));
    writeFileSync(join(root, 'odd', '..\\x'), 'x');
    const res = await fetch(url('/files/archive', { root, path: '/odd' }), { signal: AbortSignal.timeout(3000) });
    expect(res.status).toBe(400);
  });

  it('a chunked upload is refused once in when it would leave too little disk, and leaves nothing', async () => {
    free = MIN_FREE_AFTER_BYTES + 5;
    const status = await new Promise<number>((done, fail) => {
      const req = httpRequest(url('/files/upload', { root, path: '/c.bin' }), {
        method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'Transfer-Encoding': 'chunked' },
      }, (res) => { res.resume(); done(res.statusCode ?? 0); });
      req.on('error', fail);
      req.end(Buffer.alloc(100));
    });
    expect(status).toBe(507);
    expect(readdirSync(root)).toEqual([]);
  });
});
