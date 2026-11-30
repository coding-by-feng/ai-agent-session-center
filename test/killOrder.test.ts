// test/killOrder.test.ts — POST /api/sessions/:id/kill closes the card's terminal BEFORE it signals the agent.
// A restarted or resumed card runs `claude --resume x || claude`: with the shell still alive, ending the agent
// ran the fallback, and the killed card took over the session that started.
import { describe, it, beforeAll, afterAll, beforeEach, expect, vi } from 'vitest';

// db.ts opens better-sqlite3 at module scope; stub it so this suite runs under any Node ABI.
vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(),
  updateSessionTitle: vi.fn(),
  updateSessionSummary: vi.fn(),
  updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(),
  migrateSessionId: vi.fn(),
  getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(),
  getRecentSessions: vi.fn(() => []),
  getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(),
  default: {},
}));

const mocks = vi.hoisted(() => ({
  findClaudeProcess: vi.fn(),
  terminateProcessTree: vi.fn(),
  closeTerminal: vi.fn(),
}));

vi.mock('../server/sessionStore.js', async () => {
  const actual = await vi.importActual<typeof import('../server/sessionStore.js')>('../server/sessionStore.js');
  return { ...actual, findClaudeProcess: mocks.findClaudeProcess };
});
vi.mock('../server/processMonitor.js', async () => {
  const actual = await vi.importActual<typeof import('../server/processMonitor.js')>('../server/processMonitor.js');
  return { ...actual, terminateProcessTree: mocks.terminateProcessTree };
});
vi.mock('../server/sshManager.js', async () => {
  const actual = await vi.importActual<typeof import('../server/sshManager.js')>('../server/sshManager.js');
  return { ...actual, closeTerminal: mocks.closeTerminal };
});
vi.mock('../server/wsManager.js', async () => {
  const actual = await vi.importActual<typeof import('../server/wsManager.js')>('../server/wsManager.js');
  return { ...actual, broadcast: vi.fn() };
});

import express from 'express';
import { createServer, type Server } from 'http';

let server: Server;
let baseUrl = '';
let store: typeof import('../server/sessionStore.js');
let steps: string[] = [];

beforeAll(async () => {
  store = await import('../server/sessionStore.js');
  const app = express();
  app.use(express.json());
  const { default: apiRouter } = await import('../server/apiRouter.js');
  app.use('/api', apiRouter);
  server = createServer(app);
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const addr = server.address();
  if (addr && typeof addr === 'object') baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((closed) => server.close(() => closed()));
});

beforeEach(() => {
  steps = [];
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.findClaudeProcess.mockReturnValue(4242);
  mocks.terminateProcessTree.mockImplementation(async (pid: number) => { steps.push(`signal ${pid}`); return true; });
  mocks.closeTerminal.mockImplementation((id?: string) => { if (id) steps.push(`close ${id}`); });
});

async function card(id: string): Promise<void> {
  await store.createTerminalSession(id, { host: 'localhost', workingDir: '/tmp/kill-order-test', command: 'claude' });
}

async function kill(id: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/sessions/${id}/kill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: true }),
  });
  return { status: res.status, json: await res.json() };
}

describe('POST /api/sessions/:id/kill — order', () => {
  it('closes the terminal before signalling the agent, so its shell cannot run the `|| claude` fallback', async () => {
    await card('term-kill-order-1');
    const { status, json } = await kill('term-kill-order-1');
    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: true, killedPid: 4242 });
    // killSession closes the terminal again at the end; what matters is what came first.
    expect(steps.slice(0, 2)).toEqual(['close term-kill-order-1', 'signal 4242']);
    expect(steps.filter((s) => s.startsWith('signal'))).toHaveLength(1);
  });

  it('still reports an agent that outlives SIGKILL, with its terminal closed and the card not ended', async () => {
    await card('term-kill-order-2');
    mocks.terminateProcessTree.mockImplementation(async (pid: number) => { steps.push(`signal ${pid}`); return false; });
    const { status, json } = await kill('term-kill-order-2');
    expect(status).toBe(500);
    expect(json).toMatchObject({ ok: false, stillAlivePid: 4242 });
    expect(steps).toEqual(['close term-kill-order-2', 'signal 4242']);
    expect(store.getSession('term-kill-order-2')?.status).not.toBe('ended');
  });

  it('closes the terminal when no process was found', async () => {
    await card('term-kill-order-3');
    mocks.findClaudeProcess.mockReturnValue(null);
    const { status, json } = await kill('term-kill-order-3');
    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: true, killedPid: null });
    expect(steps[0]).toBe('close term-kill-order-3');
    expect(steps.some((s) => s.startsWith('signal'))).toBe(false);
  });
});
