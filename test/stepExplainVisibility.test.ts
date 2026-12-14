// test/stepExplainVisibility.test.ts — ✦ Explain reads a session's own steps and subagents, so a remote device
// asks only about a session shared with it. The route is mounted under /sessions/:id, after the visibility gate;
// this pins that through the real API router.
//
// A remote device is simulated with a forwarding header on a loopback request (AASC-13 treats that as remote).
// No PTY is spawned, and the CLI run is replaced by one that throws: no request here may reach the model.
import { describe, it, beforeAll, afterAll, expect, vi } from 'vitest';

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(), getAllSessionQueues: vi.fn(() => []),
  getAllPersistedSessions: vi.fn(() => []), getSessionsByProjectPath: vi.fn(() => []),
  default: {},
}));

vi.mock('../server/sshManager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/sshManager.js')>();
  return {
    ...actual,
    createTerminal: vi.fn(async () => { throw new Error('a test must never spawn a PTY'); }),
    closeTerminal: vi.fn(),
  };
});

const runPrint = vi.hoisted(() => vi.fn(async () => { throw new Error('a test must never run the Claude CLI'); }));
vi.mock('../server/claudePrint.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/claudePrint.js')>()),
  runPrint,
}));

import express from 'express';
import { createServer, type Server } from 'http';

let server: Server;
let base = '';
const REMOTE: Record<string, string> = { 'X-Forwarded-For': '192.168.1.70' };
const STEP = { kind: 'step', at: 1, tool: 'Bash', nth: 0, depth: 'simple' };

beforeAll(async () => {
  const store = await import('../server/sessionStore.js');
  const { createToken } = await import('../server/authManager.js');
  REMOTE.Authorization = `Bearer ${createToken()}`;
  await store.createTerminalSession('ex-shared', { host: 'localhost', workingDir: '/tmp/ex/s', command: 'claude' });
  await store.createTerminalSession('ex-hidden', { host: 'localhost', workingDir: '/tmp/ex/h', command: 'claude' });
  store.setSessionRemoteVisible('ex-shared', true);
  const app = express();
  app.use(express.json());
  const { default: apiRouter } = await import('../server/apiRouter.js');
  app.use('/api', apiRouter);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (addr && typeof addr === 'object') base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
}

describe('POST /sessions/:id/explain from a remote device', () => {
  it('a hidden session is "not found" at the gate, before the route looks for the step', async () => {
    const res = await post('/sessions/ex-hidden/explain', STEP, REMOTE);
    expect(res.status).toBe(404);
    expect(res.json.error).toBe('Session not found');
  });

  it('a shared session passes the gate (and this one has no such step)', async () => {
    const res = await post('/sessions/ex-shared/explain', STEP, REMOTE);
    expect(res.status).toBe(404);
    expect(res.json.error).toBe('That step is no longer in this session’s log.');
  });

  it('the Mac itself reaches the route for any session', async () => {
    const res = await post('/sessions/ex-hidden/explain', { kind: 'subagent', agentId: 'a1', depth: 'detailed' });
    expect(res.json.error).toBe('Subagent not found');
  });

  it('none of these reached the model', () => {
    expect(runPrint).not.toHaveBeenCalled();
  });
});
