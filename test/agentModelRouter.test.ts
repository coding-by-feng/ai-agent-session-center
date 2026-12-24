// GET /api/sessions/:id/agent-models and POST …/agent-model (Dec 25 2026).
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentModelRouter, type AgentModelRouterDeps } from '../server/agentModelRouter.js';
import type { Session } from '../src/types/session.js';

const SES = 'ses_d578d07b5ffej4XvariSmIgSrn';
const session = (over: Partial<Session> = {}): Session =>
  ({ sessionId: SES, status: 'waiting', terminalId: 't1', cliSource: 'opencode', ...over }) as Session;
const AGY = [{ id: 'gemini-helium', label: 'Gemini Helium', efforts: ['low', 'high'] }];

let server: Server;
let base = '';
let card: Session | null;
let deps: { [K in keyof AgentModelRouterDeps]: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  card = session();
  deps = {
    requireVisibleSession: vi.fn((_req, _res, next) => next()),
    runsHere: vi.fn(() => true),
    platform: undefined as never,
    getSession: vi.fn(() => card),
    agentSessionId: vi.fn((s: Session) => s.sessionId),
    askOpencode: vi.fn(async () => ({ ok: true, models: [], current: { model: 'p/a', effort: 'low' } })),
    agyModels: vi.fn(async () => AGY),
    screenRows: vi.fn(async () => ['  auto · Gemini Helium · low']),
    noteModel: vi.fn(),
    clientIdOf: vi.fn(() => 'phone-1'),
    isLocal: vi.fn(() => true),
    canControl: vi.fn(() => true),
    noteControlActivity: vi.fn(() => true),
    terminalExists: vi.fn(() => true),
    foregroundProcess: vi.fn(() => 'opencode'),
    now: vi.fn(() => 1_000),
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createAgentModelRouter(deps as unknown as AgentModelRouterDeps));
  server = createServer(app);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/sessions/${SES}`;
});
afterEach(() => new Promise<void>((done) => { server.close(() => done()); }));

type Reply = { status: number; body: { code?: string; data?: { current: unknown; models: unknown[] } } };
const read = async (res: globalThis.Response): Promise<Reply> => ({ status: res.status, body: await res.json() as Reply['body'] });
const list = () => fetch(`${base}/agent-models`).then(read);
const change = (body: unknown = { model: 'p/a', effort: 'high' }) =>
  fetch(`${base}/agent-model`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(read);

describe('listing', () => {
  it('asks the running OpenCode, and puts what it runs on the card', async () => {
    expect((await list()).body.data).toEqual({ agent: 'opencode', models: [], current: { model: 'p/a', effort: 'low' } });
    expect(deps.askOpencode).toHaveBeenCalledWith('t1', { op: 'list', sessionID: SES });
    expect(deps.noteModel).toHaveBeenCalledWith(SES, 'p/a', 'low');
  });

  it('reads Antigravity’s own list and the model on its screen', async () => {
    card = session({ cliSource: 'antigravity' });
    expect((await list()).body.data).toEqual({ agent: 'antigravity', models: AGY, current: { model: 'gemini-helium', effort: 'low' } });
    expect(deps.askOpencode).not.toHaveBeenCalled();
  });

  it('falls back to what Antigravity’s hooks said, and guesses nothing', async () => {
    deps.screenRows.mockResolvedValue(['menu']);
    card = session({ cliSource: 'antigravity', runtime: { model: 'gemini-helium', effort: 'high' } });
    expect((await list()).body.data?.current).toEqual({ model: 'gemini-helium', effort: 'high' });
    card = session({ cliSource: 'antigravity' });
    expect((await list()).body.data?.current).toBeNull();
  });

  it('is not for Claude or a session with no terminal', async () => {
    card = session({ cliSource: 'claude' });
    expect(await list()).toMatchObject({ status: 422 });
    card = session({ status: 'ended' });
    expect(await list()).toMatchObject({ status: 409, body: { code: 'no_terminal' } });
  });

  it('says why, not "restart", when the agent is on another computer', async () => {
    deps.runsHere.mockReturnValue(false);
    expect(await list()).toMatchObject({ status: 422, body: { code: 'not_offered' } });
    expect(await change()).toMatchObject({ status: 422, body: { code: 'not_offered' } });
    expect(deps.askOpencode).not.toHaveBeenCalled();
  });

  it('asks once for readers at the same moment', async () => {
    deps.askOpencode.mockImplementation(() => new Promise((done) => setTimeout(done, 100, { ok: true, models: [] })));
    await Promise.all([list(), list()]);
    expect(deps.askOpencode).toHaveBeenCalledTimes(1);
  });

  it('says so when no plugin answers', async () => {
    deps.askOpencode.mockResolvedValue(null);
    expect(await list()).toMatchObject({ status: 503, body: { code: 'no_answer' } });
  });
});

describe('switching', () => {
  it('works in the middle of a turn, and the card follows', async () => {
    card = session({ status: 'working' });
    expect((await change()).status).toBe(200);
    expect(deps.askOpencode).toHaveBeenCalledWith('t1', { op: 'switch', sessionID: SES, model: 'p/a', effort: 'high' });
    expect(deps.noteModel).toHaveBeenCalledWith(SES, 'p/a', 'high');
  });

  it.each([{}, { model: 'p/a' }, { model: 'p/a', effort: 'a b' }, { model: 'p/a', effort: null, x: 1 }])('refuses %o', async (body) => {
    expect((await change(body)).status).toBe(400);
    expect(deps.askOpencode).not.toHaveBeenCalled();
  });

  it('leaves the card alone when OpenCode has no such model', async () => {
    deps.askOpencode.mockResolvedValue({ ok: false, code: 'unknown_model' });
    expect(await change()).toMatchObject({ status: 422, body: { code: 'unknown_model' } });
    expect(deps.noteModel).not.toHaveBeenCalled();
  });

  it('waits for OpenCode’s first message, which makes its session', async () => {
    card = session({ sessionId: 'term-1' });
    expect(await change()).toMatchObject({ status: 409, body: { code: 'no_session' } });
  });

  it('refuses another agent, another driver and an agent that is gone', async () => {
    card = session({ cliSource: 'antigravity' });
    expect((await change()).status).toBe(422);
    card = session();
    deps.canControl.mockReturnValue(false);
    expect((await change()).status).toBe(423);
    deps.canControl.mockReturnValue(true);
    deps.foregroundProcess.mockReturnValue('zsh');
    expect(await change()).toMatchObject({ status: 409, body: { code: 'AGENT_NOT_RUNNING' } });
    expect(deps.askOpencode).not.toHaveBeenCalled();
  });

  it('asks one at a time', async () => {
    let running = 0;
    let most = 0;
    deps.askOpencode.mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise((done) => setTimeout(done, 20));
      running -= 1;
      return { ok: true };
    });
    await Promise.all([change(), change(), change()]);
    expect(most).toBe(1);
  });
});
