// test/windowSignIn.test.ts — the desktop app's own window signs itself in (Dec 24 2026).
//
// User decision: on the computer running AASC, the app never asks for the dashboard password. A security review of
// the first attempt ("any loopback request skips the password") showed that it also let curl, scripts, agent CLIs
// and other macOS accounts mint phone pairings and answer MCP confirmations. So only the app's own window gets a
// session: it proves itself with the per-launch window key that only its pages receive (electron/remote/windowKey.ts),
// and every other caller still needs the password.
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import { createWindowSignInRouter } from '../server/windowSignIn.js';

const KEY = 'k'.repeat(64);
let server: Server | null = null;

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = null;
});

async function start(opts: { windowKey?: string | null; hosted?: boolean; password?: boolean; local?: boolean } = {}) {
  const issued: string[] = [];
  const app = express();
  app.use(express.json());
  app.use('/api/auth/window', createWindowSignInRouter({
    windowKey: opts.windowKey === undefined ? KEY : opts.windowKey,
    isHosted: () => opts.hosted ?? false,
    isPasswordEnabled: () => opts.password ?? true,
    isLocal: () => opts.local ?? true,
    issueToken: () => { const t = `t${issued.length}`; issued.push(t); return t; },
    cookieFor: (token) => `auth_token=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600`,
    ttlSeconds: 3600,
  }));
  server = await new Promise<Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const port = (server.address() as { port: number }).port;
  const post = (headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}/api/auth/window`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
  return { post, issued };
}

describe('POST /api/auth/window', () => {
  it('gives the app window a session cookie when it sends this launch\'s key', async () => {
    const { post, issued } = await start();
    const res = await post({ 'x-aasc-window': KEY });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, expiresIn: 3600 });
    expect(res.headers.get('set-cookie')).toContain('auth_token=t0; HttpOnly; SameSite=Strict');
    expect(issued).toEqual(['t0']);
  });

  it.each([
    [{}, 'no key (curl, a script, an agent CLI, another account)'],
    [{ 'x-aasc-window': 'x'.repeat(64) }, 'a wrong key'],
    [{ 'x-aasc-window': KEY.slice(1) }, 'a key of the wrong length'],
    [{ 'x-aasc-window': KEY, 'x-aasc-client-id': 'mcp:central-1' }, 'a central, even holding the key'],
  ])('refuses %o (%s) with 404 and issues nothing', async (headers) => {
    const { post, issued } = await start();
    const res = await post(headers as Record<string, string>);
    expect(res.status).toBe(404);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(issued).toEqual([]);
  });

  it('refuses a request that is not from this computer, even with the key', async () => {
    const { post, issued } = await start({ local: false });
    expect((await post({ 'x-aasc-window': KEY })).status).toBe(404);
    expect(issued).toEqual([]);
  });

  it('refuses on the hosted runtime and when the server has no window key (headless, npm start)', async () => {
    for (const opts of [{ hosted: true }, { windowKey: null }]) {
      const { post, issued } = await start(opts);
      expect((await post({ 'x-aasc-window': KEY })).status).toBe(404);
      expect(issued).toEqual([]);
      await new Promise<void>((r) => server!.close(() => r())); server = null;
    }
  });

  it('issues nothing when no password is set (the window is already let in)', async () => {
    const { post, issued } = await start({ password: false });
    const res = await post({ 'x-aasc-window': KEY });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(issued).toEqual([]);
  });
});
