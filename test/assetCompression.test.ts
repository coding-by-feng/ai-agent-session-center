/**
 * Build files are compressed once and kept (Nov 2026).
 *
 * The general compression middleware (httpCompression.ts) compresses each answer as it is sent. For the
 * dashboard's 1.7 MB entry file that took 0.4 to 2.3 s on a 2 vCPU box, on every first load. A build
 * file under a content-hashed name never changes, so its compressed bytes are made once and reused.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import http, { type Server } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, brotliDecompressSync, gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { compressedAssets, type AssetCompressionDeps } from '../server/assetCompression.js';
import { mountClientStatic } from '../server/clientStatic.js';
import { missingAsset, setStaticCacheHeaders } from '../server/staticCache.js';

const JS = `export const words = "${'the same words over and over '.repeat(400)}";`;
/** `base` holds the served folder (`dir`) and, beside it, a file no request may ever reach. */
let base: string;
let dir: string;
let server: Server;
let port: number;
const compress = vi.fn<NonNullable<AssetCompressionDeps['compress']>>();

interface Raw { status: number; headers: http.IncomingHttpHeaders; body: Buffer }
function ask(path: string, opts: { remote?: boolean; encoding?: string; range?: string; method?: string } = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { 'accept-encoding': opts.encoding ?? 'gzip, deflate, br' };
    if (opts.remote !== false) headers['x-forwarded-for'] = '203.0.113.9';
    if (opts.range) headers.range = opts.range;
    const req = http.request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'asset-compress-'));
  dir = join(base, 'client');
  mkdirSync(join(dir, 'assets', 'sub'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(base, 'secret-AbCd1234.js'), `outside the served folder ${JS}`);
  writeFileSync(join(dir, 'assets', 'index-AbCd1234.js'), JS);
  writeFileSync(join(dir, 'assets', 'plain.js'), JS); // no content hash in its name
  writeFileSync(join(dir, 'assets', 'tiny-AbCd1234.js'), 'export{};');
  writeFileSync(join(dir, 'assets', 'photo-AbCd1234.png'), Buffer.alloc(5000, 7));
  writeFileSync(join(dir, 'assets', 'sub', 'deep-AbCd1234.js'), JS);
  const app = express();
  // The real implementation, counted.
  const { defaultCompress } = await import('../server/assetCompression.js');
  compress.mockImplementation(defaultCompress);
  app.use('/assets', compressedAssets(join(dir, 'assets'), { compress }));
  // What mountClientStatic puts behind it (without its own compressor, so a fall-through shows as plain).
  app.use(express.static(dir, { setHeaders: setStaticCacheHeaders }));
  app.use('/assets', missingAsset);
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(base, { recursive: true, force: true });
});

beforeEach(() => { compress.mockClear(); });

describe('compressedAssets', () => {
  it('sends a hashed build file compressed, to be kept for a year', async () => {
    const res = await ask('/assets/index-AbCd1234.js', { encoding: 'gzip' });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers.vary).toMatch(/accept-encoding/i);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.headers['content-type']).toMatch(/javascript/);
    expect(Number(res.headers['content-length'])).toBe(res.body.length);
    expect(res.body.length).toBeLessThan(JS.length / 5);
    expect(gunzipSync(res.body).toString('utf8')).toBe(JS);
  });

  it('compresses each file once, however many devices ask and however many at the same time', async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, () => ask('/assets/index-AbCd1234.js', { encoding: 'br' })));
    await ask('/assets/index-AbCd1234.js', { encoding: 'br' });
    for (const res of answers) expect(brotliDecompressSync(res.body).toString('utf8')).toBe(JS);
    expect(compress.mock.calls.filter((c) => c[0] === 'br').length).toBeLessThanOrEqual(1);
  });

  it('prefers Brotli when the device offers it, and never sends an encoding the device refused', async () => {
    expect((await ask('/assets/index-AbCd1234.js', { encoding: 'gzip, deflate, br' })).headers['content-encoding']).toBe('br');
    expect((await ask('/assets/index-AbCd1234.js', { encoding: 'br;q=0, gzip' })).headers['content-encoding']).toBe('gzip');
    const plain = await ask('/assets/index-AbCd1234.js', { encoding: 'identity' });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body.toString('utf8')).toBe(JS);
  });

  it('leaves this computer\'s own window, a byte range, a small file and a compressed file type to the plain file server', async () => {
    expect((await ask('/assets/index-AbCd1234.js', { remote: false })).headers['content-encoding']).toBeUndefined();
    const ranged = await ask('/assets/index-AbCd1234.js', { range: 'bytes=0-9' });
    expect(ranged.status).toBe(206);
    expect(ranged.headers['content-encoding']).toBeUndefined();
    expect((await ask('/assets/tiny-AbCd1234.js')).headers['content-encoding']).toBeUndefined();
    expect((await ask('/assets/photo-AbCd1234.png')).headers['content-encoding']).toBeUndefined();
    expect(compress).not.toHaveBeenCalled();
  });

  it('touches only content-hashed files directly in assets: nothing else is read by it', async () => {
    const answers: Raw[] = [];
    for (const path of [
      '/assets/plain.js',
      '/assets/sub/deep-AbCd1234.js',
      '/assets/..%2F..%2Fsecret-AbCd1234.js',
      '/assets/%2e%2e/%2e%2e/secret-AbCd1234.js',
      '/assets/..%5C..%5Csecret-AbCd1234.js',
      '/assets/index-AbCd1234.js%00.png',
      '/assets/',
    ]) {
      answers.push(await ask(path));
    }
    expect(compress).not.toHaveBeenCalled();
    for (const res of answers) {
      expect(res.headers['content-encoding']).toBeUndefined();
      expect(res.body.toString('utf8')).not.toContain('outside the served folder');
    }
  });

  it('answers a missing chunk as before: 404, never kept', async () => {
    const res = await ask('/assets/index-0ldBuild.js');
    expect(res.status).toBe(404);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('answers HEAD with the headers and no body', async () => {
    const res = await ask('/assets/index-AbCd1234.js', { method: 'HEAD', encoding: 'gzip' });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.body.length).toBe(0);
  });

  it('compresses again when the file under that name is not the same file any more', async () => {
    await ask('/assets/index-AbCd1234.js', { encoding: 'gzip' });
    compress.mockClear();
    const changed = `${JS}\n// rebuilt`;
    writeFileSync(join(dir, 'assets', 'index-AbCd1234.js'), changed);
    utimesSync(join(dir, 'assets', 'index-AbCd1234.js'), new Date(), new Date(Date.now() + 5000));
    const res = await ask('/assets/index-AbCd1234.js', { encoding: 'gzip' });
    expect(gunzipSync(res.body).toString('utf8')).toBe(changed);
    expect(compress).toHaveBeenCalledTimes(1);
    writeFileSync(join(dir, 'assets', 'index-AbCd1234.js'), JS);
  });

  it('falls back to the plain file when compressing fails', async () => {
    writeFileSync(join(dir, 'assets', 'broken-AbCd1234.js'), JS);
    compress.mockRejectedValueOnce(new Error('zlib gave up'));
    const res = await ask('/assets/broken-AbCd1234.js', { encoding: 'gzip' });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString('utf8')).toBe(JS);
  });
});

describe('mountClientStatic', () => {
  it('puts the compressor in front of the build files', async () => {
    const app = express();
    mountClientStatic(app, dir);
    const s = await new Promise<Server>((resolve) => { const x = app.listen(0, '127.0.0.1', () => resolve(x)); });
    const p = (s.address() as AddressInfo).port;
    const res = await new Promise<Raw>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: p, path: '/assets/index-AbCd1234.js', headers: { 'accept-encoding': 'gzip', 'x-forwarded-for': '203.0.113.9' } }, (r) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => resolve({ status: r.statusCode ?? 0, headers: r.headers, body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(res.body).toString('utf8')).toBe(JS);
    await new Promise<void>((resolve) => s.close(() => resolve()));
  });
});

describe('the cache', () => {
  it('keeps no more than its limit: the least recently used file goes first', async () => {
    const app = express();
    const small = vi.fn<NonNullable<AssetCompressionDeps['compress']>>(async (_e, data) => gzipSync(data));
    const one = gzipSync(Buffer.from(JS)).length;
    app.use('/assets', compressedAssets(join(dir, 'assets'), { compress: small, maxCacheBytes: one + 10 }));
    writeFileSync(join(dir, 'assets', 'other-AbCd1234.js'), JS);
    const s = await new Promise<Server>((resolve) => { const x = app.listen(0, '127.0.0.1', () => resolve(x)); });
    const p = (s.address() as AddressInfo).port;
    const get = (path: string) => new Promise<void>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: p, path, headers: { 'accept-encoding': 'gzip', 'x-forwarded-for': '203.0.113.9' } }, (res) => { res.resume(); res.on('end', () => resolve()); }).on('error', reject);
    });
    await get('/assets/index-AbCd1234.js');
    await get('/assets/other-AbCd1234.js'); // pushes the first out
    await get('/assets/other-AbCd1234.js'); // still kept
    await get('/assets/index-AbCd1234.js'); // has to be made again
    expect(small).toHaveBeenCalledTimes(3);
    await new Promise<void>((resolve) => s.close(() => resolve()));
  });
});
