// computersRouter.test.ts — plan Part A (Dec 19 2026): this computer's window acts on another computer's session through
// its own server, which holds the pairing and forwards to that computer's Peer Control as a person.
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createComputersRouter, type ComputersRouterDeps } from '../server/computersRouter.js';
import type { PeerInfo } from '../server/peers/peerAccess.js';

let server: Server;
let base: string;
let local: boolean;
const KEY = 'k'.repeat(64);
/** Every call this window makes carries its launch key. */
const W = { 'x-aasc-window': KEY };
let request: ReturnType<typeof vi.fn<ComputersRouterDeps['request']>>;
const peers: PeerInfo[] = [
  { id: 'rec-studio', name: 'Studio', status: 'active', origin: 'account', lastSeenAt: 5 },
  { id: 'rec-air', name: 'Air', status: 'pending', origin: 'link', lastSeenAt: null },
];

beforeEach(async () => {
  local = true;
  request = vi.fn<ComputersRouterDeps['request']>(async () => ({ ok: true, data: { done: 'pin set' } }));
  const app = express();
  app.use(express.json());
  app.use('/api/computers', createComputersRouter({ isLocal: () => local, windowKey: KEY, peers: () => peers, request }));
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/computers`;
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...W }, body: JSON.stringify(body) });

describe('/api/computers', () => {
  it('lists the paired computers without any secret', async () => {
    const body = await (await fetch(base, { headers: W })).json();
    expect(body.data.computers).toEqual([
      { id: 'rec-studio', name: 'Studio', status: 'active', origin: 'account', lastSeenAt: 5 },
      { id: 'rec-air', name: 'Air', status: 'pending', origin: 'link', lastSeenAt: null },
    ]);
  });

  it('reads a computer’s sessions and one session through its Peer Control, as a person', async () => {
    request.mockResolvedValueOnce({ ok: true, data: { level: 'act', sessions: [] } });
    const list = await fetch(`${base}/rec-studio/sessions`, { headers: W });
    expect(list.status).toBe(200);
    expect(request).toHaveBeenLastCalledWith(peers[0], 'GET', '/sessions', undefined);
    await fetch(`${base}/rec-studio/sessions/abc12345`, { headers: W });
    expect(request).toHaveBeenLastCalledWith(peers[0], 'GET', '/sessions/abc12345', undefined);
  });

  it('forwards an action with its args and key', async () => {
    const res = await post('/rec-studio/sessions/abc12345/pin', { args: { pinned: true }, key: 'key-1234567' });
    expect(res.status).toBe(200);
    expect(request).toHaveBeenLastCalledWith(peers[0], 'POST', '/sessions/abc12345/act', { action: 'pin', args: { pinned: true }, key: 'key-1234567' });
    expect((await res.json()).data).toEqual({ done: 'pin set' });
  });

  it('needs a key on every action, and a known action name', async () => {
    expect((await post('/rec-studio/sessions/abc12345/pin', { args: { pinned: true } })).status).toBe(400);
    expect((await post('/rec-studio/sessions/abc12345/explode', { key: 'key-1234567' })).status).toBe(400);
    expect(request).not.toHaveBeenCalled();
  });

  it('says why the other computer refused, in its fixed words', async () => {
    request.mockResolvedValueOnce({ ok: false, reason: 'not-allowed', message: 'not-allowed' });
    const res = await post('/rec-studio/sessions/abc12345/kill', { args: {}, key: 'key-1234567' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ success: false, error: 'not-allowed' });
    request.mockResolvedValueOnce({ ok: false, reason: 'offline', message: 'no answer in time' });
    expect((await post('/rec-studio/sessions/abc12345/kill', { args: {}, key: 'key-7654321' })).status).toBe(502);
  });

  it('an unknown computer is 404; only this computer’s own window may call it', async () => {
    expect((await fetch(`${base}/nope/sessions`, { headers: W })).status).toBe(404);
    local = false;
    expect((await fetch(base, { headers: W })).status).toBe(404);
    expect((await post('/rec-studio/sessions/abc12345/pin', { args: { pinned: true }, key: 'key-1234567' })).status).toBe(404);
    expect(request).not.toHaveBeenCalled();
  });

  // Security review (Dec 19 2026, H1): a process on this Mac passes every loopback check, so the window's key decides.
  it('a local call without this launch’s window key, or from a central, is 404 and forwards nothing', async () => {
    const send = (headers: Record<string, string>) =>
      fetch(`${base}/rec-studio/sessions/abc12345/prompt`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ args: { text: 'hi' }, key: 'key-1234567' }) });
    expect((await send({})).status).toBe(404);
    expect((await send({ 'x-aasc-window': 'x'.repeat(64) })).status).toBe(404);
    expect((await send({ 'x-aasc-window': KEY.slice(1) })).status).toBe(404);
    expect((await send({ ...W, 'x-aasc-client-id': 'mcp:central-1' })).status).toBe(404);
    expect((await fetch(base)).status).toBe(404);
    expect(request).not.toHaveBeenCalled();
  });

  it('a server with no window key (npm, headless) answers nothing', async () => {
    const app = express();
    app.use(express.json());
    app.use('/x', createComputersRouter({ isLocal: () => true, windowKey: null, peers: () => peers, request }));
    const s = await new Promise<Server>((resolve) => { const x = app.listen(0, '127.0.0.1', () => resolve(x)); });
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/x`;
    expect((await fetch(url, { headers: { 'x-aasc-window': '' } })).status).toBe(404);
    await new Promise((resolve) => s.close(resolve));
  });
});

describe('/api/computers team routes (plan Part E)', () => {
  it('forwards a team computer file read, write and start as a person, and checks the body first', async () => {
    const json = { 'content-type': 'application/json', ...W };
    expect((await fetch(`${base}/rec-studio/sessions/s1/files?path=src/a.ts`, { headers: W })).status).toBe(200);
    expect(request).toHaveBeenLastCalledWith(peers[0], 'GET', '/sessions/s1/files?path=src%2Fa.ts', undefined);
    const put = await fetch(`${base}/rec-studio/sessions/s1/files`, { method: 'PUT', headers: json, body: JSON.stringify({ path: 'a.md', text: 'x' }) });
    expect(put.status).toBe(200);
    expect(request).toHaveBeenLastCalledWith(peers[0], 'PUT', '/sessions/s1/files', { path: 'a.md', text: 'x' });
    expect((await post('/rec-studio/start', { folder: '/w/app', agent: 'codex' })).status).toBe(200);
    expect(request).toHaveBeenLastCalledWith(peers[0], 'POST', '/start', { folder: '/w/app', agent: 'codex' });
    const calls = request.mock.calls.length;
    expect((await post('/rec-studio/start', { folder: '/w/app', agent: 'bash' })).status).toBe(400);
    expect((await post('/rec-studio/start', { folder: '/w/app', agent: 'claude', command: 'x' })).status).toBe(400);
    expect((await fetch(`${base}/rec-studio/sessions/s1/files`, { method: 'PUT', headers: json, body: JSON.stringify({ path: 'a.md' }) })).status).toBe(400);
    expect((await post('/nobody/start', { folder: '/w/app', agent: 'claude' })).status).toBe(404);
    expect(request.mock.calls.length).toBe(calls);
    // Without this window's key nothing is forwarded.
    expect((await fetch(`${base}/rec-studio/sessions/s1/files`)).status).toBe(404);
  });
});
