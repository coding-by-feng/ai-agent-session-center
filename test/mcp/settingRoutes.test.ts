// test/mcp/settingRoutes.test.ts — Settings → ADVANCED "Central sessions (MCP)" routes
// (server/mcp/settingRoutes.ts): this Mac only, a boolean body, and the saved choice read back.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCentralSettingRouter } from '../../server/mcp/settingRoutes.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

let server: Server | null = null;

async function start(opts: { local: boolean; saveThrows?: boolean }) {
  const state = { enabled: false, nextStart: false };
  const save = vi.fn((on: boolean) => {
    if (opts.saveThrows) throw new Error('disk full');
    state.nextStart = on;
  });
  const app = express();
  app.use(express.json());
  app.use('/api', createCentralSettingRouter({ isLocal: () => opts.local, read: () => ({ ...state }), save }));
  server = createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/central-sessions-setting`;
  return { base, save };
}

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  server = null;
});

describe('central-sessions setting routes', () => {
  it('reads the setting on this Mac', async () => {
    const { base } = await start({ local: true });
    const res = await fetch(base);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, enabled: false, nextStart: false });
  });

  it('saves a choice and answers what applies at the next start', async () => {
    const { base, save } = await start({ local: true });
    const res = await fetch(base, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledWith(true);
    expect(await res.json()).toEqual({ ok: true, enabled: false, nextStart: true });
  });

  it('refuses a body that is not a boolean, and saves nothing', async () => {
    const { base, save } = await start({ local: true });
    const res = await fetch(base, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: 'yes' }),
    });
    expect(res.status).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });

  it('is a plain 404 to any other device, for both methods', async () => {
    const { base, save } = await start({ local: false });
    expect((await fetch(base)).status).toBe(404);
    const put = await fetch(base, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(put.status).toBe(404);
    expect(save).not.toHaveBeenCalled();
  });

  it('answers 500 without detail when the save fails', async () => {
    const { base } = await start({ local: true, saveThrows: true });
    const res = await fetch(base, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: 'Could not save the setting' });
  });
});

describe('every-session setting routes (Give every session AASC tools, Dec 10 2026)', () => {
  async function startEvery(local: boolean) {
    const state = { enabled: true };
    const saveEverySession = vi.fn((on: boolean) => { state.enabled = on; });
    const saveReach = vi.fn();
    const app = express();
    app.use(express.json());
    app.use('/api', createCentralSettingRouter({ isLocal: () => local, readEverySession: () => ({ ...state }), saveEverySession, saveReach }));
    server = createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return { base: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/every-session-setting`, saveEverySession, saveReach };
  }
  const put = (base: string, body: unknown) =>
    fetch(base, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('reads and saves it on this Mac, applying at once', async () => {
    const { base, saveEverySession } = await startEvery(true);
    expect(await (await fetch(base)).json()).toEqual({ ok: true, enabled: true });
    const res = await put(base, { enabled: false });
    expect(saveEverySession).toHaveBeenCalledWith(false);
    expect(await res.json()).toEqual({ ok: true, enabled: false });
  });

  it('saves how far the tools reach, alone or with the switch, and refuses an unknown reach or an empty body', async () => {
    const { base, saveEverySession, saveReach } = await startEvery(true);
    expect((await put(base, { reach: 'all' })).status).toBe(200);
    expect(saveReach).toHaveBeenCalledWith('all');
    expect(saveEverySession).not.toHaveBeenCalled();
    expect((await put(base, { reach: 'everything' })).status).toBe(400);
    expect((await put(base, {})).status).toBe(400);
    expect(saveReach).toHaveBeenCalledTimes(1);
  });

  it('is 404 to any other device, and 400 for a body that is not a boolean', async () => {
    const remote = await startEvery(false);
    expect((await fetch(remote.base)).status).toBe(404);
    expect((await put(remote.base, { enabled: false })).status).toBe(404);
    expect(remote.saveEverySession).not.toHaveBeenCalled();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    const local = await startEvery(true);
    expect((await put(local.base, { enabled: 'no' })).status).toBe(400);
    expect(local.saveEverySession).not.toHaveBeenCalled();
  });

  // Dec 28 2026: "Allow without asking" (server/mcp/freehand.ts).
  describe('allowWithoutAsking', () => {
    async function start(thisMac: boolean, on = false, enabled = true) {
      const state = { enabled, reach: 'project' as const, allowWithoutAsking: on };
      const saveReach = vi.fn();
      const saveAllowWithoutAsking = vi.fn((next: boolean) => { state.allowWithoutAsking = next; });
      const app = express();
      app.use(express.json());
      // `isLocal` is true for a phone with Full control too; `isThisMac` is not.
      app.use('/api', createCentralSettingRouter({
        isLocal: () => true, isThisMac: () => thisMac, saveReach, saveAllowWithoutAsking, saveEverySession: (next) => { state.enabled = next; },
        readEverySession: () => ({ ...state, reach: state.allowWithoutAsking ? 'all' : state.reach }),
      }));
      server = createServer(app);
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
      return { base: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/every-session-setting`, saveReach, saveAllowWithoutAsking };
    }

    it('is turned on and off on the Mac', async () => {
      const w = await start(true);
      expect(await (await put(w.base, { allowWithoutAsking: true })).json()).toEqual({ ok: true, enabled: true, reach: 'all', allowWithoutAsking: true });
      expect(await (await put(w.base, { allowWithoutAsking: false })).json()).toEqual({ ok: true, enabled: true, reach: 'project', allowWithoutAsking: false });
    });

    it('is never turned on from a phone, which may turn it off', async () => {
      const w = await start(false);
      const res = await put(w.base, { allowWithoutAsking: true });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toMatch(/on the Mac/);
      expect((await put(w.base, { enabled: true, allowWithoutAsking: true })).status).toBe(403);
      expect(w.saveAllowWithoutAsking).not.toHaveBeenCalled();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      const on = await start(false, true);
      expect((await put(on.base, { allowWithoutAsking: false })).status).toBe(200);
      expect(on.saveAllowWithoutAsking).toHaveBeenCalledWith(false);
    });

    it('is not brought back by a phone that gives sessions their tools again', async () => {
      const w = await start(false, true, false);
      expect((await put(w.base, { enabled: true })).status).toBe(403);
      await put(w.base, { allowWithoutAsking: false });
      expect((await put(w.base, { enabled: true })).status).toBe(200);
    });

    it('never lets a phone widen the saved reach through it', async () => {
      const w = await start(false, true);
      expect((await put(w.base, { reach: 'all' })).status).toBe(409);
      expect((await put(w.base, { reach: 'all', allowWithoutAsking: false })).status).toBe(400);
      expect(w.saveReach).not.toHaveBeenCalled();
      expect((await put(w.base, { allowWithoutAsking: 'yes' })).status).toBe(400);
    });
  });
});
