// Agenda cloud sync (Dec 8 2026): the local routes behind the RESOURCES gate, the cloud allow-list entries, the write
// hooks the agenda routes call, and `aasc-server agenda-sync`. The engine itself is test/agendaSync.test.ts.
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createResourceRouter, resourceErrorHandler } from '../server/resourceRouter.js';
import { allowedCloudRoute } from '../server/cloud/client.js';
import { noteAgendaDelete, noteAgendaWrite, setAgendaSyncSink } from '../server/agendaSyncHooks.js';
import { runAgendaSync } from '../cli/server/agendaSync.js';
import { EXIT, type AdminClient, type AdminResponse } from '../cli/server/http.js';
import type { AgendaSyncStatus } from '../src/types/agendaSync.js';

const OFF: AgendaSyncStatus = { state: 'off', account: null, lastSyncAt: null, pending: 0, unsendable: 0, message: null, accountChanged: false };
const ON: AgendaSyncStatus = {
  ...OFF, state: 'synced', account: { backendOrigin: 'https://cloud.example.test', accountId: '11111111-1111-4111-8111-111111111111' }, lastSyncAt: 1,
};

describe('/api/resources/cloud/agenda', () => {
  let dir: string;
  let server: Server;
  let url: string;
  let local = true;
  const sync = {
    status: vi.fn(() => OFF),
    syncNow: vi.fn(async () => ON),
  };

  beforeEach(async () => {
    local = true;
    for (const f of Object.values(sync)) f.mockClear();
    dir = await mkdtemp(join(tmpdir(), 'aasc-agenda-sync-'));
    const app = express();
    app.use(express.json());
    app.use('/api/resources', createResourceRouter({
      sessionProjectPaths: () => [],
      home: dir,
      cloudAgenda: sync,
      isLocalRequest: () => local,
    }));
    app.use('/api/resources', resourceErrorHandler);
    server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/resources/cloud/agenda`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
    await rm(dir, { recursive: true, force: true });
  });

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('answers the status, never cached', async () => {
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ success: true, data: OFF });
  });

  // Dec 19 2026: agenda sync is on whenever this Mac is signed in, so there is no switch to reach.
  it('has no way to turn it on or off, and syncs now', async () => {
    expect((await post('/enable', { mode: 'merge' })).status).toBe(404);
    expect((await post('/disable', {})).status).toBe(404);
    expect(await (await post('/sync', {})).json()).toEqual({ success: true, data: ON });
  });

  it('refuses a write without JSON, a cross-site page and a tool posing as another origin', async () => {
    expect((await fetch(`${url}/sync`, { method: 'POST', body: 'x' })).status).toBe(415);
    expect((await post('/sync', {}, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await fetch(url, { headers: { origin: 'http://evil.example' } })).status).toBe(403);
    expect(sync.syncNow).not.toHaveBeenCalled();
  });

  it('is invisible to every device but this Mac', async () => {
    local = false;
    expect((await fetch(url)).status).toBe(404);
    expect((await post('/sync', {})).status).toBe(404);
    expect(sync.syncNow).not.toHaveBeenCalled();
  });
});

describe('the cloud allow-list for agenda sync', () => {
  it('allows the feed and the batch write, each with its one method', () => {
    expect(allowedCloudRoute('GET', '/v1/agenda?limit=50&since=abc')).toBe(true);
    expect(allowedCloudRoute('POST', '/v1/agenda/batch')).toBe(true);
  });
  it.each([
    ['POST', '/v1/agenda'],
    ['GET', '/v1/agenda/batch'],
    ['DELETE', '/v1/agenda'],
    ['PUT', '/v1/agenda/00000000-0000-4000-8000-000000000001'],
    ['GET', '/v1/agenda/../devices'],
    ['GET', '/v1/agendas'],
  ])('refuses %s %s', (method, path) => {
    expect(allowedCloudRoute(method, path)).toBe(false);
  });
});

describe('agenda write hooks', () => {
  afterEach(() => setAgendaSyncSink(null));
  it('forward to the registered sync, and do nothing without one', () => {
    noteAgendaWrite('a');
    const sink = { noteWrite: vi.fn(), noteDelete: vi.fn() };
    setAgendaSyncSink(sink);
    noteAgendaWrite('a');
    noteAgendaDelete('b');
    expect(sink.noteWrite).toHaveBeenCalledWith('a');
    expect(sink.noteDelete).toHaveBeenCalledWith('b');
  });
  it('never let a sync fault fail the write', () => {
    setAgendaSyncSink({ noteWrite: () => { throw new Error('disk'); }, noteDelete: () => { throw new Error('disk'); } });
    expect(() => noteAgendaWrite('a')).not.toThrow();
    expect(() => noteAgendaDelete('a')).not.toThrow();
  });
});

describe('aasc-server agenda-sync', () => {
  function fakeClient(answer: (method: string, path: string, body?: unknown) => AdminResponse) {
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    const client: AdminClient = {
      async request(method, path, body) {
        calls.push({ method, path, body });
        return answer(method, path, body);
      },
    } as AdminClient;
    return { client, calls };
  }
  const run = async (args: string[], answer: Parameters<typeof fakeClient>[0], json = false) => {
    const lines: string[] = [];
    const { client, calls } = fakeClient(answer);
    const code = await runAgendaSync({ client, args, json, out: (l) => lines.push(l), now: () => 61_000 });
    return { code, lines, calls };
  };
  const ok = (data: unknown): AdminResponse => ({ status: 200, body: { success: true, data } }) as AdminResponse;

  it('shows the status', async () => {
    const off = await run([], () => ok(OFF));
    expect(off.code).toBe(EXIT.OK);
    expect(off.lines[0]).toMatch(/off/);
    const on = await run(['status'], () => ok(ON));
    expect(on.lines.join('\n')).toMatch(/on with https:\/\/cloud\.example\.test.*synced/);
  });

  it('syncs now, and has no on or off (Dec 19 2026: on while signed in)', async () => {
    expect((await run(['now'], () => ok(ON))).calls[0].path).toBe('/api/resources/cloud/agenda/sync');
    for (const args of [['on'], ['on', 'merge'], ['off']]) {
      const r = await run(args, () => ok(ON));
      expect(r.code, args.join(' ')).toBe(EXIT.USAGE);
      expect(r.calls).toEqual([]);
    }
  });

  it('prints JSON with --json', async () => {
    const r = await run([], () => ok(ON), true);
    expect(JSON.parse(r.lines.join('\n'))).toEqual(ON);
  });

  it('says what went wrong: an older server, or the route\'s own message', async () => {
    const old = await run([], () => ({ status: 404, body: 'Not found' }) as AdminResponse);
    expect(old.code).toBe(EXIT.FAILED);
    expect(old.lines[0]).toMatch(/no agenda sync/);
    const refused = await run(['now'], () => ({ status: 500, body: { success: false, error: { code: 'agenda_sync_failed', message: 'Agenda sync failed.' } } }) as AdminResponse);
    expect(refused.lines[0]).toBe('Agenda sync failed.');
  });

  it('refuses anything else with the usage line', async () => {
    const r = await run(['now', '--merge'], () => ok(ON));
    expect(r.code).toBe(EXIT.USAGE);
    expect(r.calls).toEqual([]);
  });
});
