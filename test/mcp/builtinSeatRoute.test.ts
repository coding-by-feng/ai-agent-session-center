// POST /api/mcp/builtin/:seat/start (server/mcp/http.ts), Dec 8 2026: the Cleanup seat, and the agent a seat starts
// with. Mounted on a real Express app with the real gate; the seats are a fake, so no terminal or process is reached.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCentralRegistry } from '../../server/mcp/centrals.js';
import { createCentralsRouter } from '../../server/mcp/http.js';
import { testDeliver } from './deliverFixtures.js';

vi.mock('../../server/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false } }));

let server: Server | undefined;
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
  }
});

async function rig() {
  const start = vi.fn(async () => 'sess-1');
  const anotherGlobal = vi.fn(async () => 'sess-2');
  const router = createCentralsRouter({
    anotherGlobal,
    registry: createCentralRegistry(),
    sessions: () => [],
    broadcastByLocality: () => {},
    deliver: testDeliver().deliver,
    seats: { seatOf: () => null, running: () => null, start },
  });
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  server = createServer(app);
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const post = (seat: string, body: unknown) =>
    fetch(`http://127.0.0.1:${port}/api/mcp/builtin/${seat}/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  const postAnother = (body: unknown) =>
    fetch(`http://127.0.0.1:${port}/api/mcp/builtin/global/another`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  return { start, post, anotherGlobal, postAnother };
}

describe('starting a built-in seat', () => {
  it('starts Cleanup, and passes the chosen agent on', async () => {
    const r = await rig();
    expect((await r.post('cleanup', { start: true })).status).toBe(200);
    expect(r.start).toHaveBeenLastCalledWith('cleanup', {});
    expect(await (await r.post('global', { start: true, cli: 'codex' })).json()).toEqual({ ok: true, sessionId: 'sess-1' });
    expect(r.start).toHaveBeenLastCalledWith('global', { cli: 'codex' });
  });

  it('starts the Global seat with OpenCode', async () => {
    const r = await rig();
    expect((await r.post('global', { start: true, cli: 'opencode' })).status).toBe(200);
    expect(r.start).toHaveBeenLastCalledWith('global', { cli: 'opencode' });
  });

  it('refuses Codex or OpenCode for Agenda, an unknown agent, an unknown key and an unknown seat', async () => {
    const r = await rig();
    expect((await r.post('agenda', { start: true, cli: 'codex' })).status).toBe(400);
    expect((await r.post('agenda', { start: true, cli: 'opencode' })).status).toBe(400);
    expect((await r.post('global', { start: true, cli: 'agy' })).status).toBe(400);
    expect((await r.post('global', { start: true, extra: 1 })).status).toBe(400);
    expect((await r.post('tidy', { start: true })).status).toBe(404);
    expect(r.start).not.toHaveBeenCalled();
  });
});

// Dec 16 2026: several Global centrals, started from the CENTRAL frame in one click.
describe('starting another Global', () => {
  it('starts one with the chosen agent and answers its session', async () => {
    const r = await rig();
    const res = await r.postAnother({ another: true, cli: 'codex' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, sessionId: 'sess-2' });
    expect(r.anotherGlobal).toHaveBeenCalledWith('codex');
    expect(r.start).not.toHaveBeenCalled();
  });

  // Dec 17 2026: OpenCode can be a central too (its config travels in OPENCODE_CONFIG_CONTENT, launch.ts).
  it('starts one with OpenCode', async () => {
    const r = await rig();
    expect(await (await r.postAnother({ another: true, cli: 'opencode' })).json()).toEqual({ ok: true, sessionId: 'sess-2' });
    expect(r.anotherGlobal).toHaveBeenCalledWith('opencode');
  });

  it('refuses a body without an agent, an unknown agent and an extra key', async () => {
    const r = await rig();
    expect((await r.postAnother({ another: true })).status).toBe(400);
    expect((await r.postAnother({ another: true, cli: 'agy' })).status).toBe(400);
    expect((await r.postAnother({ another: true, cli: 'antigravity' })).status).toBe(400);
    expect((await r.postAnother({ another: true, cli: 'claude', name: 'x' })).status).toBe(400);
    expect(r.anotherGlobal).not.toHaveBeenCalled();
  });
});

describe('a seat change reaches the windows (Dec 9 2026)', () => {
  it('sends the centrals list again, tagged, when a seat records its central', () => {
    const registry = createCentralRegistry();
    const record = registry.mint({ kind: 'global', scopeRef: null, cli: 'claude', permissionMode: null, name: 'Cleanup' });
    let seat: 'cleanup' | null = null;
    let notify: () => void = () => {};
    const sent: unknown[] = [];
    createCentralsRouter({
      registry,
      sessions: () => [],
      broadcastByLocality: (msg) => { sent.push(msg); },
      deliver: testDeliver().deliver,
      seats: {
        seatOf: (id) => (id === record.centralId ? seat : null),
        running: () => null,
        start: async () => 's',
        onChange: (l) => { notify = l; return () => {}; },
      },
    } as Parameters<typeof createCentralsRouter>[0]);
    seat = 'cleanup';
    notify();
    const last = JSON.stringify(sent.at(-1));
    expect(last).toContain('"builtin":"cleanup"');
  });
});
