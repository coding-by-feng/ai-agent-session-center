/**
 * HTTP compression for remote devices (Nov 2026).
 *
 * The server sent every page file and API answer as it was: the dashboard's entry files alone were
 * 2.04 MB on the wire, 0.56 MB gzipped. A device on this computer gains nothing from compression (it
 * only costs CPU), so only requests from another device are compressed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http, { type Server } from 'node:http';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { httpCompression } from '../server/httpCompression.js';

const BIG = { rows: Array.from({ length: 400 }, (_, i) => ({ id: i, text: 'the same words over and over' })) };
const BIG_JSON = JSON.stringify(BIG);

let server: Server;
let port: number;

interface Raw { status: number; headers: http.IncomingHttpHeaders; body: Buffer }

/** A request whose answer is NOT decoded, from this computer or (with `remote`) as relayed for another device. */
function get(path: string, opts: { remote?: boolean; encoding?: string; range?: string; site?: string } = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (opts.site) headers['sec-fetch-site'] = opts.site;
    if (opts.encoding !== '') headers['accept-encoding'] = opts.encoding ?? 'gzip, deflate, br';
    if (opts.remote) headers['x-forwarded-for'] = '203.0.113.9';
    if (opts.range) headers.range = opts.range;
    http.get({ host: '127.0.0.1', port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

beforeAll(async () => {
  const app = express();
  app.use(httpCompression());
  app.get('/big.json', (_req, res) => { res.json(BIG); });
  app.get('/small.json', (_req, res) => { res.json({ ok: true }); });
  app.get('/app.js', (_req, res) => { res.type('js').send(`export const x = "${'y'.repeat(5000)}";`); });
  app.get('/photo.png', (_req, res) => { res.type('png').send(Buffer.alloc(5000, 7)); });
  app.get('/part.txt', (_req, res) => {
    res.status(206).set('Content-Range', 'bytes 0-4999/9000').type('txt').send('z'.repeat(5000));
  });
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('httpCompression', () => {
  it('compresses a large JSON answer for another device', async () => {
    const res = await get('/big.json', { remote: true, encoding: 'gzip' });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers.vary).toMatch(/accept-encoding/i);
    expect(res.body.length).toBeLessThan(BIG_JSON.length / 4);
    expect(gunzipSync(res.body).toString('utf8')).toBe(BIG_JSON);
  });

  it('uses Brotli when the device offers it', async () => {
    const res = await get('/app.js', { remote: true });
    expect(res.headers['content-encoding']).toBe('br');
    expect(brotliDecompressSync(res.body).toString('utf8')).toContain('export const x');
  });

  it('sends a device on this computer the plain bytes: nothing to gain over loopback', async () => {
    const res = await get('/big.json');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString('utf8')).toBe(BIG_JSON);
  });

  it('leaves a small answer alone', async () => {
    const res = await get('/small.json', { remote: true });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString('utf8')).toBe('{"ok":true}');
  });

  it('leaves a file type that is already compressed alone', async () => {
    const res = await get('/photo.png', { remote: true });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.length).toBe(5000);
  });

  it('leaves a device that asked for no encoding alone', async () => {
    const res = await get('/big.json', { remote: true, encoding: '' });
    expect(res.headers['content-encoding']).toBeUndefined();
  });

  // Security review (Nov 2026): a compressed answer that holds a secret next to text the asker chose leaks
  // the secret through its length. That needs a request sent from another site with the device's cookie.
  it('never compresses an answer to a request another site made', async () => {
    const res = await get('/big.json', { remote: true, site: 'cross-site' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect((await get('/big.json', { remote: true, site: 'same-origin' })).headers['content-encoding']).toBe('br');
    expect((await get('/big.json', { remote: true, site: 'same-site' })).headers['content-encoding']).toBe('br');
  });

  it('never compresses part of a file: the byte range names the plain bytes', async () => {
    const asked = await get('/big.json', { remote: true, range: 'bytes=0-99' });
    expect(asked.headers['content-encoding']).toBeUndefined();
    const answered = await get('/part.txt', { remote: true });
    expect(answered.status).toBe(206);
    expect(answered.headers['content-encoding']).toBeUndefined();
    expect(answered.body.length).toBe(5000);
  });
});

describe('on a hosted runtime, where the session cookie travels with requests from other sites', () => {
  it('compresses only what the page itself asked for', async () => {
    const { shouldCompress } = await import('../server/httpCompression.js');
    const res = { getHeader: (name: string) => (name === 'Content-Type' ? 'application/json' : undefined) } as never;
    const req = (site?: string) => ({ headers: { 'x-forwarded-for': '203.0.113.9', ...(site ? { 'sec-fetch-site': site } : {}) }, socket: { remoteAddress: '203.0.113.9' } }) as never;
    expect(shouldCompress(req('same-origin'), res, { hosted: true })).toBe(true);
    expect(shouldCompress(req('same-site'), res, { hosted: true })).toBe(false);
    expect(shouldCompress(req('none'), res, { hosted: true })).toBe(false);
    expect(shouldCompress(req(), res, { hosted: true })).toBe(false); // a browser that does not say: assume the worst
    expect(shouldCompress(req(), res, { hosted: false })).toBe(true);
  });
});
