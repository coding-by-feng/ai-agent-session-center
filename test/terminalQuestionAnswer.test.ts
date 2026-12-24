// test/terminalQuestionAnswer.test.ts — POST /api/sessions/:id/terminal-question/answer (Dec 24 2026).
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTerminalQuestionAnswerRouter, type TerminalQuestionAnswerDeps } from '../server/terminalQuestionAnswer.js';
import type { Session } from '../src/types/session.js';

const QUESTION = { id: 'q1', title: 'Which account?', options: [{ label: 'Mine' }, { label: 'Theirs' }], canClose: false, raisedAt: 1 };
const session = (over: Partial<Session> = {}): Session =>
  ({ sessionId: 's1', status: 'input', terminalId: 't1', terminalQuestion: QUESTION, ...over }) as Session;

let server: Server;
let base = '';
let card: Session | null;
let deps: { [K in keyof TerminalQuestionAnswerDeps]: ReturnType<typeof vi.fn> };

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
    answer: vi.fn(async () => 'answered'),
    lookNow: vi.fn(async () => null),
    onAnswered: vi.fn(),
    now: vi.fn(() => 1_000),
  };
  const app = express();
  app.use(express.json());
  app.use('/api', createTerminalQuestionAnswerRouter(deps as unknown as TerminalQuestionAnswerDeps));
  server = createServer(app);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
afterEach(() => new Promise<void>((done) => { server.close(() => done()); }));

const post = async (body: unknown) => {
  const res = await fetch(`${base}/sessions/s1/terminal-question/answer`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as { code?: string } };
};

describe('answering a terminal question', () => {
  it('picks that option of that question, then reads the terminal again', async () => {
    expect((await post({ id: 'q1', choice: 1 })).status).toBe(200);
    expect(deps.answer).toHaveBeenCalledWith('t1', 'q1', 1);
    expect(deps.lookNow).toHaveBeenCalledWith('t1');
    expect(deps.onAnswered).toHaveBeenCalledTimes(1);
    expect(deps.noteControlActivity).toHaveBeenCalledWith('s1', 'phone-1');
  });

  it.each([
    ['another question', { id: 'q0', choice: 0 }, 409, 'stale'],
    ['an option it does not have', { id: 'q1', choice: 2 }, 422, 'unknown_prompt'],
    ['closing what Esc does not close', { id: 'q1', choice: 'close' }, 422, 'unknown_prompt'],
  ])('refuses %s without a key', async (_what, body, status, code) => {
    expect(await post(body)).toMatchObject({ status, body: { code } });
    expect(deps.answer).not.toHaveBeenCalled();
  });

  it.each([{ id: 'q1' }, { id: 'q1', choice: '\x1b' }, { id: 'q1', choice: -1 }, { id: 'q1', choice: 0, keys: 'x' }])(
    'takes no bytes from a device: %j', async (body) => {
      expect((await post(body)).status).toBe(400);
      expect(deps.answer).not.toHaveBeenCalled();
    });

  it('needs a known device when remote, a live terminal, and the agent in it', async () => {
    deps.isLocal.mockReturnValue(false);
    deps.clientIdOf.mockReturnValue('');
    expect(await post({ id: 'q1', choice: 0 })).toMatchObject({ status: 423, body: { code: 'control_held' } });
    deps.isLocal.mockReturnValue(true);
    deps.foregroundProcess.mockReturnValue('zsh');
    expect(await post({ id: 'q1', choice: 0 })).toMatchObject({ status: 409, body: { code: 'AGENT_NOT_RUNNING' } });
    deps.terminalExists.mockReturnValue(false);
    expect(await post({ id: 'q1', choice: 0 })).toMatchObject({ status: 409, body: { code: 'no_terminal' } });
    expect(deps.answer).not.toHaveBeenCalled();
  });

  it('says when the question changed, or the pointer would not move', async () => {
    deps.answer.mockResolvedValueOnce('changed');
    expect(await post({ id: 'q1', choice: 0 })).toMatchObject({ status: 409, body: { code: 'stale' } });
    deps.answer.mockResolvedValueOnce('stuck');
    expect(await post({ id: 'q1', choice: 0 })).toMatchObject({ status: 422, body: { code: 'unknown_prompt' } });
    expect(deps.onAnswered).not.toHaveBeenCalled();
  });

  it('gives one answer at a time', async () => {
    let finish: (r: string) => void = () => undefined;
    deps.answer.mockImplementationOnce(() => new Promise((done) => { finish = done; }));
    const first = post({ id: 'q1', choice: 0 });
    await vi.waitFor(() => expect(deps.answer).toHaveBeenCalledTimes(1));
    expect(await post({ id: 'q1', choice: 1 })).toMatchObject({ status: 409, body: { code: 'stale' } });
    finish('answered');
    expect((await first).status).toBe(200);
  });

  it('takes 30 answers a minute from one device', async () => {
    const codes = [];
    for (let i = 0; i < 31; i += 1) codes.push((await post({ id: 'q0', choice: 0 })).status);
    expect(codes.slice(0, 30).every((c) => c === 409)).toBe(true);
    expect(codes[30]).toBe(429);
  });
});
