// test/phoneFullSettings.test.ts — the Mac's settings and central sessions under Full control (Dec 24 2026).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { type Request } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

import { createCentralRegistry } from '../server/mcp/centrals.js';
import { createCentralsRouter } from '../server/mcp/http.js';
import { fullRouteFor } from '../server/mobile/phoneFullRoutes.js';
import { isCentralCard } from '../server/mobile/phoneFullSettings.js';
import { phoneMayAttachTmux } from '../server/mobile/phoneTmux.js';
import { isThisMachineHost } from '../server/thisMachine.js';
import { testDeliver } from './mcp/deliverFixtures.js';

const deps = { sharedProjectPaths: () => [], isOpsTerminal: () => false, isCentral: (id: string) => id === 'central' };
const req = (method: string, body: unknown = {}) => ({ method, query: {}, body }) as unknown as Request;
const route = (method: string, path: string, body?: unknown) => fullRouteFor(req(method, body), path, deps);

describe('the routes', () => {
  it.each([
    ['GET', '/config/keep-awake'], ['POST', '/config/keep-awake'], ['PUT', '/session-sleep-setting'], ['PUT', '/cli-update-restart-setting'],
    ['PUT', '/alert-levels'], ['GET', '/voice/settings'], ['PUT', '/voice/settings'], ['PUT', '/central-sessions-setting'],
    ['PUT', '/every-session-setting'], ['GET', '/mcp/centrals'], ['GET', '/mcp/grants'], ['DELETE', '/mcp/grants'],
    ['POST', '/mcp/builtin/agenda/start'], ['POST', '/mcp/builtin/global/another'], ['POST', '/sessions/central/kill'],
  ])('%s %s', (method, path) => expect(route(method, path)).not.toBeNull());

  it.each([
    ['PUT', '/sharing-default'], ['POST', '/sessions/share-all'], ['PUT', '/sessions/central/remote-visible'], ['POST', '/hooks/install'],
    ['POST', '/mcp/grants'], ['GET', '/mcp/activity'], ['POST', '/mcp/builtin/other/start'], ['POST', '/sessions/plain/kill'],
  ])('never %s %s', (method, path) => expect(route(method, path)).toBeNull());

  it('refuses an API key, and lists only short plain values', () => {
    const voice = route('PUT', '/voice/settings')!;
    expect(voice.check!(req('PUT', { voice: 'Kore' }), '/voice/settings', deps)).toBeNull();
    for (const key of ['apiKey', 'geminiApiKey']) expect(voice.check!(req('PUT', { [key]: null }), '/voice/settings', deps)).toMatch(/on the Mac/);
    expect(voice.detail!(req('PUT', { voice: 'Kore', vocabularyFromPrompts: false }), '/voice/settings')).toBe('voice: Kore, vocabularyFromPrompts: false');
  });

  it('counts a central, not a session with its own tools', () => {
    expect(isCentralCard({ central: { kind: 'global' } } as never)).toBe(true);
    expect(isCentralCard({ central: { kind: 'self' } } as never)).toBe(false);
    expect(isCentralCard(null)).toBe(false);
  });
});

it('knows this Mac by any spelling, and no other host', () => {
  for (const h of ['', 'LocalHost', 'localhost.', '127.0.0.9', '[::1]', '::ffff:127.0.0.1']) expect(isThisMachineHost(h), h).toBe(true);
  expect(isThisMachineHost('example.com')).toBe(false);
  expect(phoneMayAttachTmux('claude-abc', [], () => true)).toBe(false);
});

describe('a central a phone starts', () => {
  let server: Server | undefined;
  afterEach(async () => { await new Promise<void>((done) => { if (server) server.close(() => done()); else done(); }); });

  it('is reported once it is new, never when it was running already', async () => {
    const registry = createCentralRegistry();
    const minted = registry.mint({ kind: 'global', cli: 'claude' } as never);
    const centralId = (minted as { centralId: string }).centralId;
    let running: string | null = null;
    let starting = false;
    const onStarted = vi.fn();
    const app = express();
    app.use(express.json());
    app.use('/api', createCentralsRouter({
      isLocal: () => true, onStarted, registry, sessions: () => [], broadcastByLocality: () => {}, deliver: testDeliver().deliver,
      anotherGlobal: async () => 'other',
      seats: { seatOf: (id: string) => (id === centralId ? 'global' : null), running: () => running, isStarting: () => starting, start: async () => 'card' },
    } as never));
    server = createServer(app);
    await new Promise<void>((done) => { server!.listen(0, '127.0.0.1', done); });
    const post = (path: string, body: object) => fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/mcp/builtin/global/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    expect((await post('start', { start: true })).status).toBe(200);
    expect(onStarted).toHaveBeenCalledWith(expect.anything(), 'card');
    running = 'card';
    expect((await post('start', { start: true })).status).toBe(200);
    expect(onStarted).toHaveBeenCalledTimes(1);
    running = null;
    starting = true; // the Mac's own Start, not finished yet: not the phone's to share
    expect((await post('start', { start: true })).status).toBe(200);
    expect(onStarted).toHaveBeenCalledTimes(1);
    await post('another', { another: true, cli: 'claude' });
    expect(onStarted).toHaveBeenLastCalledWith(expect.anything(), 'other');
  });
});

// Security review, Dec 24 2026: what outlives the unlock must not show unshared sessions.
describe('reach and grants, asked by a phone', () => {
  const REMOTE = { 'X-Forwarded-For': '192.168.1.50', 'Content-Type': 'application/json' };
  let server: Server | null = null;
  afterEach(() => new Promise<void>((done) => { if (server) server.close(() => done()); else done(); }));

  it('narrows a session’s reach but never widens it', async () => {
    const { createCentralSettingRouter } = await import('../server/mcp/settingRoutes.js');
    let reach: 'self' | 'project' | 'all' = 'project';
    const app = express();
    app.use(express.json());
    app.use(createCentralSettingRouter({ isLocal: () => true, readEverySession: () => ({ enabled: true, reach }), saveEverySession: () => {}, saveReach: (r) => { reach = r; } }));
    server = createServer(app);
    await new Promise<void>((done) => { server!.listen(0, '127.0.0.1', done); });
    const put = async (value: string, headers: Record<string, string>) => (await fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/every-session-setting`, {
      method: 'PUT', headers, body: JSON.stringify({ reach: value }),
    })).status;
    expect(await put('all', REMOTE)).toBe(403);
    expect(await put('self', REMOTE)).toBe(200);
    expect(await put('project', REMOTE)).toBe(403);
    expect(reach).toBe('self');
    expect(await put('all', { 'Content-Type': 'application/json' })).toBe(200);
  });

  it('names no session in the grants list', async () => {
    const { mountConfirmRoutes, SESSION_GRANT_PREFIX } = await import('../server/mcp/confirmRoutes.js');
    const app = express();
    const router = express.Router();
    const pass = (_q: unknown, _s: unknown, next: () => void) => next();
    mountConfirmRoutes(router, {
      confirms: { onChange: () => () => {}, onAdd: () => () => {}, onResolved: () => () => {}, list: () => [], pending: () => [] },
      gate: pass, notForCentral: () => pass, send: () => {},
      grants: { list: () => [{ centralId: 'c', tool: 't', centralName: `${SESSION_GRANT_PREFIX}Secret plan”`, grantedAt: 1 }, { centralId: 'g', tool: 't', centralName: 'Global', grantedAt: 1 }] },
    } as never);
    app.use(router);
    server = createServer(app);
    await new Promise<void>((done) => { server!.listen(0, '127.0.0.1', done); });
    const names = async (headers: Record<string, string>) => ((await (await fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/mcp/grants`, { headers })).json()).grants as { centralName: string }[]).map((g) => g.centralName);
    expect(await names(REMOTE)).toEqual(['A session', 'Global']);
    expect((await names({}))[0]).toContain('Secret plan');
  });
});
