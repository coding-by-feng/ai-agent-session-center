import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mountClientStatic } from '../server/clientStatic.js';

let dir: string;
let server: Server;
let base: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'client-static-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
  writeFileSync(join(dir, 'assets', 'ChatView-new.js'), 'export default 1;');
  writeFileSync(join(dir, 'assets', 'index-Bq3xY8kZ.js'), 'export default 2;');
  // What Vite emits: the name carries a hash of the content, so a changed file gets a new name.
  writeFileSync(join(dir, 'assets', 'index-AbCd1234.js'), 'export default 2;');
  writeFileSync(join(dir, 'assets', 'index-Xy_Z-987.css'), 'body{}');
  writeFileSync(join(dir, 'assets', 'pdf.worker.min-GB3t0DcA.mjs'), 'export {};');
  // Eight letters after a dash, but an ordinary word, not a hash of the content.
  writeFileSync(join(dir, 'assets', 'user-settings.js'), 'export default 3;');
  const app = express();
  mountClientStatic(app, dir);
  // The SPA fallback the real server registers after everything else.
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(join(dir, 'index.html'));
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

describe('mountClientStatic', () => {
  // Dec 19 2026 (phone plan C2): hashed build files are kept for good; the page and anything else is checked each time.
  it('lets a hashed build file be cached for a year, and the page itself never without a check', async () => {
    const hashed = await fetch(`${base}/assets/index-Bq3xY8kZ.js`);
    expect(hashed.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const unhashed = await fetch(`${base}/assets/ChatView-new.js`);
    expect(unhashed.headers.get('cache-control')).toBe('no-cache');
    const page = await fetch(`${base}/index.html`);
    expect(page.headers.get('cache-control')).toBe('no-cache');
  });

  it('serves an existing build file', async () => {
    const res = await fetch(`${base}/assets/ChatView-new.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('javascript');
  });

  it('answers a chunk from an older build with 404, not index.html', async () => {
    const res = await fetch(`${base}/assets/ChatView-old.js`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('<div id="root">');
  });

  // Nov 2026: every reopen used to re-check each build file with the server, one round trip a file.
  it.each(['index-AbCd1234.js', 'index-Xy_Z-987.css', 'pdf.worker.min-GB3t0DcA.mjs'])(
    'lets a device keep the content-hashed build file %s for a year',
    async (name) => {
      const res = await fetch(`${base}/assets/${name}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    },
  );

  it('still has the page itself checked on every open, or a new build would never be seen', async () => {
    for (const path of ['/', '/index.html', '/history']) {
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toMatch(/^(no-cache|public, max-age=0)$/);
    }
  });

  it('checks a file whose name carries no content hash every time', async () => {
    for (const name of ['ChatView-new.js', 'user-settings.js']) {
      const res = await fetch(`${base}/assets/${name}`);
      expect(res.headers.get('cache-control'), name).toBe('no-cache');
    }
  });

  it('never lets a missing chunk\'s 404 be kept', async () => {
    const res = await fetch(`${base}/assets/index-0ldBuild.js`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('leaves the SPA routes on index.html', async () => {
    const res = await fetch(`${base}/history`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<div id="root">');
  });
});
