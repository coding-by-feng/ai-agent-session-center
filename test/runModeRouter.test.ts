// test/runModeRouter.test.ts — POST /api/sessions/:id/run-mode (Dec 24 2026).
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRunModeRouter, type RunModeRouterDeps } from '../server/runModeRouter.js';
import type { Session } from '../src/types/session.js';

const session = (over: Partial<Session> = {}): Session =>
  ({ sessionId: 's1', status: 'waiting', terminalId: 't1', ...over }) as Session;

let server: Server;
let base = '';
let card: Session | null;
let deps: { [K in keyof RunModeRouterDeps]: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  card = session();
  deps = {
    requireVisibleSession: vi.fn((_req, _res, next) => next()),
    getSession: vi.fn(() => card),
    clientIdOf: vi.fn(() => 'phone-1'),
    isLocal: vi.fn(() => true),
    canControl: vi.fn(() => true),
    noteControlActivity: vi.fn(() => true),
    terminalExists: vi.fn(() => true),
    foregroundProcess: vi.fn(() => 'claude'),
    switchMode: vi.fn(async (_id: string, mode: string) => ({ result: 'switched', mode })),
    noteMode: vi.fn(),
    now: vi.fn(() => 1_000),
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createRunModeRouter(deps as unknown as RunModeRouterDeps));
  server = createServer(app);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterEach(() => new Promise<void>((done) => { server.close(() => done()); }));

const post = async (body: unknown) => {
  const res = await fetch(`${base}/sessions/s1/run-mode`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as { code?: string; error?: string } };
};

describe('changing the run mode', () => {
  it('switches the terminal, then notes the mode on the card', async () => {
    expect((await post({ mode: 'plan' })).status).toBe(200);
    expect(deps.switchMode).toHaveBeenCalledWith('t1', 'plan');
    expect(deps.noteMode).toHaveBeenCalledWith('s1', 'plan');
    expect(deps.noteControlActivity).toHaveBeenCalledWith('s1', 'phone-1');
  });

  it('works while Claude is working', async () => {
    card = session({ status: 'working' });
    expect((await post({ mode: 'auto' })).status).toBe(200);
  });

  it.each([{ mode: 'bypassPermissions' }, { mode: 'dontAsk' }, {}, { mode: 'plan', keys: 'x' }])('refuses %o', async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(deps.switchMode).not.toHaveBeenCalled();
  });

  it.each([
    ['a permission request', { status: 'approval' as const }],
    ['a question', { status: 'input' as const }],
    ['a terminal question', { terminalQuestion: { id: 'q', title: 'x', options: [{ label: 'Yes' }], canClose: true, raisedAt: 1 } }],
  ])('presses nothing during %s', async (_label, over) => {
    card = session(over);
    expect(await post({ mode: 'plan' })).toMatchObject({ status: 409, body: { code: 'awaiting_answer' } });
    expect(deps.switchMode).not.toHaveBeenCalled();
  });

  it('is Claude’s only', async () => {
    card = session({ cliSource: 'codex' });
    expect(await post({ mode: 'plan' })).toMatchObject({ status: 422, body: { code: 'not_offered' } });
    expect(deps.switchMode).not.toHaveBeenCalled();
  });

  it.each([
    ['no-terminal', 409], ['not-offered', 422], ['unreadable', 422],
  ])('says so when the switch ends in %s', async (result, status) => {
    deps.switchMode.mockResolvedValue({ result, mode: null });
    const reply = await post({ mode: 'plan' });
    expect(reply.status).toBe(status);
    expect(reply.body.error).toBeTruthy();
    expect(deps.noteMode).not.toHaveBeenCalled();
  });

  it('notes the mode a failed switch left it in', async () => {
    deps.switchMode.mockResolvedValue({ result: 'unreadable', mode: 'bypassPermissions' });
    expect((await post({ mode: 'plan' })).status).toBe(422);
    expect(deps.noteMode).toHaveBeenCalledWith('s1', 'bypassPermissions');
  });

  it('refuses a device that may not drive the session, and an agent that is not running', async () => {
    deps.canControl.mockReturnValue(false);
    expect((await post({ mode: 'plan' })).status).toBe(423);
    deps.canControl.mockReturnValue(true);
    deps.foregroundProcess.mockReturnValue('zsh');
    expect(await post({ mode: 'plan' })).toMatchObject({ status: 409, body: { code: 'AGENT_NOT_RUNNING' } });
    expect(deps.switchMode).not.toHaveBeenCalled();
  });

  it('takes one change at a time per terminal', async () => {
    let finish = (_: unknown): void => {};
    deps.switchMode.mockImplementation(() => new Promise((done) => { finish = done; }));
    const first = post({ mode: 'plan' });
    await vi.waitFor(() => expect(deps.switchMode).toHaveBeenCalledTimes(1));
    expect((await post({ mode: 'auto' })).status).toBe(409);
    finish({ result: 'switched', mode: 'plan' });
    expect((await first).status).toBe(200);
  });
});
