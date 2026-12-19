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

  it('leaves the SPA routes on index.html', async () => {
    const res = await fetch(`${base}/history`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<div id="root">');
  });
});
