// test/phoneFullResources.test.ts — RESOURCES, teams and moving a project under Full control (Dec 24 2026):
// which routes a phone gets, and the Mac's window carrying out a phone's Copy / Move.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Request } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

import { hasFullControl } from '../server/mobile/fullControlGrant.js';
import { createPhoneFullGate, createPhoneFullMount } from '../server/mobile/phoneFullGate.js';
import { fullRouteFor } from '../server/mobile/phoneFullRoutes.js';
import { CLAIM_WAIT_MS, createWindowAskRouter, SILENT_MS } from '../server/projectTransfer/windowAsk.js';
import type { TransferAsk } from '../src/types/projectTransfer.js';

const ID = '3f1f6a54-6c2b-4f0e-9a37-0d3f3a5f7c11';
const deps = { sharedProjectPaths: () => [], isOpsTerminal: () => false };
const allowed = (method: string, path: string): boolean =>
  fullRouteFor({ method, query: {}, body: {} } as unknown as Request, path, deps) !== null;

let server: Server | null = null;
const listen = async (app: express.Express): Promise<string> => {
  server = createServer(app);
  await new Promise<void>((done) => { server!.listen(0, '127.0.0.1', done); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
afterEach(async () => {
  vi.useRealTimers();
  await new Promise<void>((done) => { if (server) server.close(() => done()); else done(); });
  server = null;
});

describe('the routes a phone gets', () => {
  it.each([
    ['GET', '/resources'], ['GET', '/resources/item/abc/compare'], ['POST', '/resources/item/abc/uninstall'],
    ['POST', '/resources/cloud/publish-plans/x/run'], ['POST', '/resources/cloud/projects/x/push'],
    ['GET', '/resources/cloud/groups/x'], ['POST', '/resources/cloud/groups/x/leave'], ['POST', '/resources/cloud/groups/invites/x/accept'],
    ['POST', '/resources/sync/links'], ['GET', '/resources/sync'], ['POST', '/resources/sync/runs/x/run'],
    ['POST', '/project-transfer/plan'], ['GET', '/project-transfer/window/computers'], ['POST', '/project-transfer/window/transfers'],
    ['POST', '/skill-notes/ops'],
  ])('%s %s', (method, path) => expect(allowed(method, path)).toBe(true));

  it.each([
    // The Mac's own cloud sign-in, account and remote access.
    ['POST', '/resources/cloud/connect'], ['POST', '/resources/cloud/disconnect'], ['POST', '/resources/cloud/revoke'],
    ['POST', '/resources/cloud/google/start'], ['POST', '/resources/cloud/account/export'], ['DELETE', '/resources/cloud/account/devices/x'],
    ['PUT', '/resources/cloud/machines/settings'], ['POST', '/resources/cloud/machines/x/ticket'], ['GET', '/resources/cloud/remote-access'],
    // A ZIP can be saved once, and the phone app can't save it.
    ['POST', '/resources/cloud/downloads'], ['GET', '/resources/cloud/downloads/x/file'],
    // Other people in a team, and the Mac in one.
    ['POST', '/resources/cloud/groups/x/invites'], ['DELETE', '/resources/cloud/groups/x'], ['DELETE', '/resources/cloud/groups/x/members/y'],
    ['PUT', '/resources/cloud/groups/x/members/y'], ['PUT', '/resources/cloud/groups/x/share'], ['POST', '/resources/cloud/groups/x/machines/y/ticket'],
    ['PUT', '/group-grants'], ['POST', '/sessions-private/x'],
    // A project's bytes, another computer's request, and the window's half.
    ['GET', '/project-transfer/plan/x/pack'], ['GET', '/project-transfer/plan/x/items'], ['POST', '/project-transfer/moved'],
    ['POST', '/project-transfer/requests/x/allow'], ['POST', '/project-transfer/incoming'],
    ['POST', '/project-transfer/window/asks/x/claim'], ['POST', '/project-transfer/window/asks/x/answer'], ['POST', '/project-transfer/window/progress'],
    ['POST', '/skill-notes/ops/x/result'], ['DELETE', '/resources/cloud/skill-notes/all'],
  ])('never %s %s', (method, path) => expect(allowed(method, path)).toBe(false));
});

describe('the gate in front of a router mounted beside the phone’s own', () => {
  const build = (state: 'off' | 'locked' | 'open') => {
    const record = vi.fn();
    const gate = createPhoneFullGate({ ...deps, control: { stateOf: () => state, record }, isEncrypted: () => true });
    const app = express();
    app.use(express.json());
    app.use('/api/resources', createPhoneFullMount(gate, (req) => (req.headers['x-phone'] ? 'phone-1' : null))('/resources'),
      (req, res) => { res.json({ full: hasFullControl(req) }); });
    return { app, record };
  };

  it('marks a phone’s listed request, and lists what it did', async () => {
    const { app, record } = build('open');
    const base = await listen(app);
    const root = await fetch(`${base}/api/resources`, { headers: { 'x-phone': '1' } });
    expect(await root.json()).toEqual({ full: true });
    await fetch(`${base}/api/resources/item/abc/uninstall`, { method: 'POST', headers: { 'x-phone': '1' } });
    expect(record).toHaveBeenCalledWith('phone-1', 'Uninstalled a resource', 'abc');
  });

  it('refuses while it is off or locked, and never marks an unlisted route or anyone else', async () => {
    let base = await listen(build('locked').app);
    expect((await (await fetch(`${base}/api/resources`, { headers: { 'x-phone': '1' } })).json()).code).toBe('FULL_CONTROL_LOCKED');
    await new Promise<void>((done) => { server!.close(() => done()); });
    base = await listen(build('open').app);
    expect(await (await fetch(`${base}/api/resources/cloud/connect`, { method: 'POST', headers: { 'x-phone': '1' } })).json()).toEqual({ full: false });
    expect(await (await fetch(`${base}/api/resources`)).json()).toEqual({ full: false });
  });
});

describe('a phone’s Copy / Move, done by the Mac’s window', () => {
  let asks: TransferAsk[];
  let clock: number;
  let base: string;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() as { data?: unknown; error?: string; code?: string } };
  };
  const asked = async (n: number) => { await vi.waitFor(() => expect(asks).toHaveLength(n)); return asks[n - 1]; };
  const start = { remoteId: 'r1', planId: 'plan', destination: '~/app', mode: 'copy', transferId: ID };

  beforeEach(async () => {
    asks = [];
    clock = 1_000;
    const app = express();
    app.use(express.json());
    app.use(createWindowAskRouter({ broadcast: (ask) => { asks.push(ask); }, now: () => clock }));
    base = await listen(app);
  });

  it('gives the list to the first window that takes it, without addresses', async () => {
    const reading = call('GET', '/computers');
    const ask = await asked(1);
    expect((await call('POST', `/asks/${ask.id}/claim`)).status).toBe(200);
    expect((await call('POST', `/asks/${ask.id}/claim`)).status).toBe(409);
    await call('POST', `/asks/${ask.id}/answer`, { result: [{ id: 'r1', name: 'studio', status: 'active', secure: true, tailnet: '100.1.1.1' }] });
    expect((await reading).body.data).toEqual([{ id: 'r1', name: 'studio', status: 'active', secure: true }]);
  });

  it('starts, follows and ends one', async () => {
    const starting = call('POST', '/transfers', start);
    const ask = await asked(1);
    expect(ask).toMatchObject({ method: 'start', start });
    await call('POST', `/asks/${ask.id}/claim`);
    expect((await starting).status).toBe(200);
    const progress = { transferId: ID, stage: 'sending', sentFiles: 1, totalFiles: 2, sentBytes: 5, totalBytes: 10, message: null };
    await call('POST', '/progress', { transferId: ID, progress });
    expect((await call('GET', `/transfers/${ID}`)).body.data).toEqual({ progress, result: null });
    expect((await call('POST', '/transfers', start)).body.code).toBe('running');
    const outcome = { ok: true, data: { transferId: ID, moved: null } };
    await call('POST', `/asks/${ask.id}/answer`, { result: outcome });
    await vi.waitFor(async () => expect((await call('GET', `/transfers/${ID}`)).body.data).toEqual({ progress, result: outcome }));
  });

  it('says so when the window was closed on the way, and it can be picked up again', async () => {
    const starting = call('POST', '/transfers', start);
    await call('POST', `/asks/${(await asked(1)).id}/claim`);
    await starting;
    clock += SILENT_MS + 1;
    expect((await call('GET', `/transfers/${ID}`)).body.data).toMatchObject({ result: { ok: false, failure: { transferId: ID, resumable: true } } });
    const again = call('POST', '/transfers', start);
    await call('POST', `/asks/${(await asked(2)).id}/claim`);
    expect((await again).status).toBe(200);
  });

  it('says to open AASC when no window takes it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const reading = call('GET', '/computers');
    await vi.waitFor(() => expect(asks).toHaveLength(1), { interval: 5 }).catch(() => undefined);
    while (asks.length === 0) await new Promise((r) => { setImmediate(r); });
    vi.advanceTimersByTime(CLAIM_WAIT_MS + 1);
    vi.useRealTimers();
    expect(await reading).toMatchObject({ status: 409, body: { code: 'no_window' } });
  });

  it('refuses a start that names no transfer', async () => {
    expect((await call('POST', '/transfers', { ...start, transferId: undefined })).status).toBe(400);
    expect(asks).toHaveLength(0);
  });
});
