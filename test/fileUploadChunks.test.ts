// Chunked, resumable uploads (Dec 16 2026, VPS file management P1): a file of any size goes up in pieces small enough
// for every proxy, a dropped piece is sent again, and the file appears only once every byte is in. Scratch folder only.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createFileTransferRouter, MIN_FREE_AFTER_BYTES } from '../server/fileTransfer.js';

let base: string;
let root: string;
let server: Server;
let port: number;
let free: number | null = null;
let clock = 0;

function resolveProjectPath(projectRoot: string, relPath: string): string | null {
  const resolved = resolve(projectRoot, relPath.replace(/^\/+/, ''));
  if (resolved !== projectRoot && !resolved.startsWith(projectRoot + sep)) return null;
  return resolved;
}

beforeAll(async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'aasc-chunks-')));
  const app = express();
  app.use(express.json());
  app.use('/api', createFileTransferRouter({
    isAllowedRoot: (r) => r.startsWith(base),
    resolvePath: resolveProjectPath,
    freeBytes: async () => free,
    // A 1 MB single-request cap: the chunked path must not be bound by it.
    maxUploadBytes: 1024 * 1024,
    chunkBytes: 4,
    now: () => clock,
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
  root = join(base, 'p');
  mkdirSync(root, { recursive: true });
  free = null;
  clock = 0;
});

const api = (path: string, q: Record<string, string> = {}) =>
  `http://127.0.0.1:${port}/api${path}${Object.keys(q).length ? `?${new URLSearchParams(q).toString()}` : ''}`;
const json = (method: string, path: string, body: unknown, q: Record<string, string> = {}) =>
  fetch(api(path, q), { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const begin = (path: string, size: number, exists = 'fail') => json('POST', '/files/uploads', { root, path, size, exists });
const chunk = (id: string, offset: number, bytes: string) =>
  fetch(api(`/files/uploads/${id}`, { root, offset: String(offset) }), { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
const status = (id: string) => fetch(api(`/files/uploads/${id}`, { root }));
const complete = (id: string) => json('POST', `/files/uploads/${id}/complete`, {}, { root });
const temps = () => readdirSync(root).filter((n) => n.includes('.aasc-upload-'));

describe('chunked uploads', () => {
  it('takes pieces in any order, past the single-request cap, and the file appears only when complete', async () => {
    const res = await begin('/docs/big.txt', 10);
    expect(res.status).toBe(200);
    const { id, chunkSize } = (await res.json()) as { id: string; chunkSize: number };
    expect(chunkSize).toBe(4);
    expect((await chunk(id, 4, 'efgh')).status).toBe(200);
    expect((await chunk(id, 0, 'abcd')).status).toBe(200);
    expect(existsSync(join(root, 'docs', 'big.txt'))).toBe(false);
    // Not every byte yet: complete refuses and says what is missing.
    const early = await complete(id);
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ code: 'incomplete', missing: [[8, 10]] });
    expect((await chunk(id, 8, 'ij')).status).toBe(200);
    const done = await complete(id);
    expect(await done.json()).toEqual({ ok: true, path: '/docs/big.txt', size: 10 });
    expect(readFileSync(join(root, 'docs', 'big.txt'), 'utf8')).toBe('abcdefghij');
    expect(readdirSync(join(root, 'docs')).filter((n) => n.includes('.aasc-upload-'))).toEqual([]);
  });

  it('a piece sent twice (a retry after a drop) is harmless, and the status lists what arrived', async () => {
    const { id } = (await (await begin('/a.bin', 8)).json()) as { id: string };
    await chunk(id, 0, 'abcd');
    await chunk(id, 0, 'abcd');
    expect(await (await status(id)).json()).toEqual({ ok: true, size: 8, received: [[0, 4]], missing: [[4, 8]] });
    await chunk(id, 4, 'efgh');
    expect((await complete(id)).status).toBe(200);
    expect(readFileSync(join(root, 'a.bin'), 'utf8')).toBe('abcdefgh');
  });

  it('refuses a piece past the end, larger than the chunk size, or for another project', async () => {
    const { id } = (await (await begin('/a.bin', 6)).json()) as { id: string };
    expect((await chunk(id, 4, 'efgh')).status).toBe(400);
    expect((await chunk(id, 0, 'abcde')).status).toBe(400);
    expect((await fetch(api(`/files/uploads/${id}`, { root: join(base, 'other'), offset: '0' }), { method: 'PUT', body: 'ab' })).status).toBe(404);
    expect((await chunk('nope', 0, 'ab')).status).toBe(404);
  });

  it('keeps an existing file unless told otherwise, checked again at the end', async () => {
    writeFileSync(join(root, 'n.txt'), 'old');
    const clash = await begin('/n.txt', 2);
    expect(clash.status).toBe(409);
    expect(await clash.json()).toMatchObject({ code: 'exists', size: 3 });
    const { id } = (await (await begin('/n.txt', 2, 'rename')).json()) as { id: string };
    await chunk(id, 0, 'hi');
    expect(await (await complete(id)).json()).toMatchObject({ path: '/n (2).txt' });
    expect(readFileSync(join(root, 'n.txt'), 'utf8')).toBe('old');
    // A file that appears at the same name while uploading is not overwritten.
    const late = (await (await begin('/late.txt', 2)).json()) as { id: string };
    await chunk(late.id, 0, 'ok');
    writeFileSync(join(root, 'late.txt'), 'someone else');
    expect((await complete(late.id)).status).toBe(409);
    expect(readFileSync(join(root, 'late.txt'), 'utf8')).toBe('someone else');
  });

  it('refuses up front when the disk would keep less than 1 GB, and outside the project', async () => {
    free = MIN_FREE_AFTER_BYTES + 5;
    expect((await begin('/x.bin', 10)).status).toBe(507);
    free = null;
    expect((await begin('/../escape.bin', 2)).status).toBe(400);
    expect((await json('POST', '/files/uploads', { root, path: '/a', size: -1 })).status).toBe(400);
  });

  it('cancel removes the temp file; an upload idle past a day is swept with its temp file', async () => {
    const { id } = (await (await begin('/c.bin', 8)).json()) as { id: string };
    await chunk(id, 0, 'abcd');
    expect(temps()).toHaveLength(1);
    expect((await fetch(api(`/files/uploads/${id}`, { root }), { method: 'DELETE' })).status).toBe(200);
    expect(temps()).toEqual([]);
    expect((await status(id)).status).toBe(404);

    const old = (await (await begin('/old.bin', 8)).json()) as { id: string };
    await chunk(old.id, 0, 'abcd');
    clock += 25 * 60 * 60 * 1000;
    await begin('/new.bin', 2); // any new upload sweeps
    expect((await status(old.id)).status).toBe(404);
    expect(temps().some((n) => n.startsWith('.old.bin'))).toBe(false);
  });
});

// Dec 16 2026 (P3): saving an edited file checks it was not changed since it was opened.
describe('PUT /files/content', () => {
  const save = (path: string, text: string, base?: string) =>
    fetch(api('/files/content', { root, path }), {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain; charset=utf-8', ...(base === undefined ? {} : { 'X-AASC-Base-Mtime': base }) },
      body: text,
    });

  it('saves text, answering its new mtime; a save based on the mtime it read succeeds', async () => {
    const { statSync } = await import('node:fs');
    writeFileSync(join(root, 'n.md'), 'old');
    const base = String(statSync(join(root, 'n.md')).mtimeMs);
    const res = await save('/n.md', 'new ✓', base);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { size: number; mtimeMs: number };
    expect(body.size).toBe(Buffer.byteLength('new ✓'));
    expect(body.mtimeMs).toBe(statSync(join(root, 'n.md')).mtimeMs);
    expect(readFileSync(join(root, 'n.md'), 'utf8')).toBe('new ✓');
  });

  it('refuses with 412 when the file changed since it was read, and keeps the other change', async () => {
    writeFileSync(join(root, 'n.md'), 'theirs');
    const res = await save('/n.md', 'mine', '1');
    expect(res.status).toBe(412);
    expect(await res.json()).toMatchObject({ code: 'changed' });
    expect(readFileSync(join(root, 'n.md'), 'utf8')).toBe('theirs');
  });

  it('with no base it saves (a new file, or Overwrite); larger than the single-upload cap is fine', async () => {
    const big = 'x'.repeat(2 * 1024 * 1024);
    expect((await save('/new/big.txt', big)).status).toBe(200);
    expect(readFileSync(join(root, 'new', 'big.txt'), 'utf8').length).toBe(big.length);
    expect(temps()).toEqual([]);
  });

  it('keeps the free-space floor, and leaves the file as it was', async () => {
    writeFileSync(join(root, 'n.md'), 'old');
    free = 10;
    expect((await save('/n.md', 'more')).status).toBe(507);
    expect(readFileSync(join(root, 'n.md'), 'utf8')).toBe('old');
    expect(temps()).toEqual([]);
  });

  it('refuses a folder and a path out of the project', async () => {
    mkdirSync(join(root, 'dir'));
    expect((await save('/dir', 'x')).status).toBe(409);
    expect((await save('/../out.txt', 'x')).status).toBe(400);
  });
});
