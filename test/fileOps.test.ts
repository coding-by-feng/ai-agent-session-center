// Batch file operations (Dec 16 2026, VPS file management P2): move, copy, trash with restore, empty, and a zip of a
// selection. A scratch folder only: the project, the place outside it and the trash all live in one temp folder.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import yauzl from 'yauzl';
import { createFileOpsRouter, TRASH_KEEP_MS } from '../server/fileOps.js';
import { createFileTransferRouter } from '../server/fileTransfer.js';

let base: string;
let root: string;
let trash: string;
let server: Server;
let port: number;
let clock = 1_000_000;
const written: string[] = [];

function resolveProjectPath(projectRoot: string, relPath: string): string | null {
  const resolved = resolve(projectRoot, relPath.replace(/^\/+/, ''));
  if (resolved !== projectRoot && !resolved.startsWith(projectRoot + sep)) return null;
  return resolved;
}

beforeAll(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'aasc-ops-')));
  const app = express();
  app.use(express.json());
  const deps = { isAllowedRoot: (r: string) => r.startsWith(join(base, 'p')), resolvePath: resolveProjectPath, onWritten: (r: string) => written.push(r) };
  app.use('/api', createFileOpsRouter({ ...deps, trashDir: () => join(base, 'trash'), now: () => clock }));
  app.use('/api', createFileTransferRouter(deps));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => server.once('listening', () => r()));
  port = (server.address() as { port: number }).port;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  for (const d of ['p', 'p2', 'out', 'trash']) rmSync(join(base, d), { recursive: true, force: true });
  root = join(base, 'p');
  trash = join(base, 'trash');
  mkdirSync(join(root, 'src', 'lib'), { recursive: true });
  mkdirSync(join(base, 'out'), { recursive: true });
  writeFileSync(join(root, 'a.txt'), 'A');
  writeFileSync(join(root, 'b.txt'), 'B');
  writeFileSync(join(root, 'src', 'lib', 'x.ts'), 'X');
  written.length = 0;
  clock = 1_000_000;
});

const post = (path: string, body: unknown) =>
  fetch(`http://127.0.0.1:${port}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const get = (path: string, q: Record<string, string | string[]>) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) for (const one of Array.isArray(v) ? v : [v]) params.append(k, one);
  return fetch(`http://127.0.0.1:${port}/api${path}?${params.toString()}`);
};
const read = (...p: string[]) => readFileSync(join(root, ...p), 'utf8');

describe('POST /files/move', () => {
  it('moves files and folders, creating the folder they go to, and reports each one', async () => {
    const res = await post('/files/move', { root, items: [{ from: '/a.txt', to: '/docs/a.txt' }, { from: '/src', to: '/code' }] });
    expect(await res.json()).toEqual({ ok: true, results: [
      { from: '/a.txt', to: '/docs/a.txt', ok: true },
      { from: '/src', to: '/code', ok: true },
    ] });
    expect(read('docs', 'a.txt')).toBe('A');
    expect(read('code', 'lib', 'x.ts')).toBe('X');
    expect(existsSync(join(root, 'a.txt'))).toBe(false);
    expect(written).toEqual([root]);
  });

  it('never overwrites by default; rename keeps both; replace replaces', async () => {
    const clash = await (await post('/files/move', { root, items: [{ from: '/a.txt', to: '/b.txt' }] })).json();
    expect(clash.results[0]).toMatchObject({ ok: false, code: 'exists' });
    expect(read('a.txt')).toBe('A');
    const kept = await (await post('/files/move', { root, exists: 'rename', items: [{ from: '/a.txt', to: '/b.txt' }] })).json();
    expect(kept.results[0]).toMatchObject({ ok: true, to: '/b (2).txt' });
    writeFileSync(join(root, 'c.txt'), 'C');
    await post('/files/move', { root, exists: 'replace', items: [{ from: '/c.txt', to: '/b.txt' }] });
    expect(read('b.txt')).toBe('C');
    // A folder is never replaced by something inside it: that would remove both.
    const lost = await (await post('/files/move', { root, exists: 'replace', items: [{ from: '/src/lib', to: '/src' }] })).json();
    expect(lost.results[0]).toMatchObject({ ok: false, code: 'into_itself' });
  });

  it('refuses a folder into itself, a way out of the project, the project itself and a missing source', async () => {
    const out = await (await post('/files/move', { root, items: [
      { from: '/src', to: '/src/lib/src' },
      { from: '/a.txt', to: '/../out/a.txt' },
      { from: '/', to: '/x' },
      { from: '/nope.txt', to: '/y.txt' },
    ] })).json();
    expect(out.results.map((r: { code: string }) => r.code)).toEqual(['into_itself', 'outside', 'outside', 'not_found']);
    expect(read('a.txt')).toBe('A');
  });

  it('refuses a destination reached through a symlink out of the project', async () => {
    symlinkSync(join(base, 'out'), join(root, 'link'));
    const out = await (await post('/files/move', { root, items: [{ from: '/a.txt', to: '/link/a.txt' }] })).json();
    expect(out.results[0]).toMatchObject({ ok: false, code: 'outside' });
    expect(readdirSync(join(base, 'out'))).toEqual([]);
  });
});

describe('POST /files/copy', () => {
  it('copies files and folders, leaving the originals', async () => {
    const out = await (await post('/files/copy', { root, items: [{ from: '/src', to: '/src-copy' }, { from: '/a.txt', to: '/a copy.txt' }] })).json();
    expect(out.results.every((r: { ok: boolean }) => r.ok)).toBe(true);
    expect(read('src-copy', 'lib', 'x.ts')).toBe('X');
    expect(read('src', 'lib', 'x.ts')).toBe('X');
    expect(read('a copy.txt')).toBe('A');
  });

  it('copying over an existing name keeps both when asked', async () => {
    const out = await (await post('/files/copy', { root, exists: 'rename', items: [{ from: '/a.txt', to: '/a.txt' }] })).json();
    expect(out.results[0]).toMatchObject({ ok: true, to: '/a (2).txt' });
  });
});

describe('trash', () => {
  it('moves items out of the project into the trash, lists them, and restores one to where it was', async () => {
    const out = await (await post('/files/trash', { root, paths: ['/a.txt', '/src'] })).json();
    expect(out.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, true]);
    expect(existsSync(join(root, 'a.txt'))).toBe(false);
    expect(existsSync(join(root, 'src'))).toBe(false);
    expect(readdirSync(root)).toEqual(['b.txt']);

    const list = (await (await get('/files/trash', { root })).json()) as { items: Array<{ id: string; path: string; isDir: boolean; size: number }> };
    expect(list.items.map((i) => [i.path, i.isDir]).sort()).toEqual([['/a.txt', false], ['/src', true]]);

    const src = list.items.find((i) => i.path === '/src')!;
    const back = await (await post('/files/trash/restore', { root, ids: [src.id] })).json();
    expect(back.results[0]).toMatchObject({ ok: true, to: '/src' });
    expect(read('src', 'lib', 'x.ts')).toBe('X');
  });

  it('restoring over a name now taken keeps both; another project never sees this trash', async () => {
    await post('/files/trash', { root, paths: ['/a.txt'] });
    writeFileSync(join(root, 'a.txt'), 'new');
    const [item] = ((await (await get('/files/trash', { root })).json()) as { items: Array<{ id: string }> }).items;
    const other = join(base, 'p2');
    mkdirSync(other);
    expect(((await (await get('/files/trash', { root: other })).json()) as { items: unknown[] }).items).toEqual([]);
    expect((await (await post('/files/trash/restore', { root: other, ids: [item.id] })).json()).results[0]).toMatchObject({ ok: false, code: 'not_found' });
    const back = await (await post('/files/trash/restore', { root, ids: [item.id] })).json();
    expect(back.results[0]).toMatchObject({ ok: true, to: '/a (2).txt' });
    expect(read('a.txt')).toBe('new');
    expect(read('a (2).txt')).toBe('A');
  });

  it('empty removes this project’s trash for good; old entries go by themselves', async () => {
    await post('/files/trash', { root, paths: ['/a.txt'] });
    expect((await (await post('/files/trash/empty', { root })).json())).toMatchObject({ ok: true, removed: 1 });
    expect(((await (await get('/files/trash', { root })).json()) as { items: unknown[] }).items).toEqual([]);

    await post('/files/trash', { root, paths: ['/b.txt'] });
    clock += TRASH_KEEP_MS + 1;
    expect(((await (await get('/files/trash', { root })).json()) as { items: unknown[] }).items).toEqual([]);
    expect(readdirSync(trash)).toEqual([]);
  });

  it('refuses the project itself and a way out', async () => {
    const out = await (await post('/files/trash', { root, paths: ['/', '/../out'] })).json();
    expect(out.results.map((r: { code: string }) => r.code)).toEqual(['outside', 'outside']);
  });
});

describe('the API checks its input', () => {
  it('refuses a root it does not allow and a body of the wrong shape', async () => {
    expect((await post('/files/move', { root: join(base, 'out'), items: [{ from: '/a', to: '/b' }] })).status).toBe(400);
    expect((await post('/files/move', { root, items: [] })).status).toBe(400);
    expect((await post('/files/trash', { root, paths: 'a' })).status).toBe(400);
  });
});

describe('GET /files/archive with several paths', () => {
  it('zips the chosen files and folders under their own names', async () => {
    const res = await get('/files/archive', { root, paths: ['/a.txt', '/src'] });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('p-selection.zip');
    const buf = Buffer.from(await res.arrayBuffer());
    const names = await new Promise<string[]>((ok, fail) => {
      yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
        if (err || !zip) { fail(err); return; }
        const out: string[] = [];
        zip.on('entry', (e: { fileName: string }) => { out.push(e.fileName); zip.readEntry(); });
        zip.on('end', () => ok(out));
        zip.readEntry();
      });
    });
    expect(names.sort()).toEqual(['a.txt', 'src/lib/x.ts']);
  });
});
