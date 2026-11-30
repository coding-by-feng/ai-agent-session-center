// test/forkOfFork.test.ts — POST /api/sessions/:id/fork on a fork: types the fork's own conversation, or refuses (409).
import { describe, it, beforeAll, afterAll, beforeEach, expect, vi } from 'vitest';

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
const mocks = vi.hoisted(() => ({ createTerminal: vi.fn(), writeWhenReady: vi.fn() }));
// No PTY is ever started: the terminal is a name and the line is recorded.
vi.mock('../server/sshManager.js', async () => {
  const actual = await vi.importActual<typeof import('../server/sshManager.js')>('../server/sshManager.js');
  return { ...actual, createTerminal: mocks.createTerminal, writeWhenReady: mocks.writeWhenReady };
});
vi.mock('../server/wsManager.js', async () => {
  const actual = await vi.importActual<typeof import('../server/wsManager.js')>('../server/wsManager.js');
  return { ...actual, broadcast: vi.fn() };
});

import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import express from 'express';
import { createServer, type Server } from 'http';

const ORIGIN = '11111111-2222-4333-8444-555555555555';
const OWN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
let server: Server;
let baseUrl = '';
let store: typeof import('../server/sessionStore.js');
let n = 0;
let dir = '';

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fork-of-fork-'));
  for (const id of [ORIGIN, OWN]) writeFileSync(join(dir, `${id}.jsonl`), '');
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
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  mocks.createTerminal.mockReset().mockImplementation(async () => `term-new-${++n}`);
  mocks.writeWhenReady.mockReset();
});

async function card(id: string, command: string, isFork: boolean): Promise<void> {
  await store.createTerminalSession(id, { host: 'localhost', workingDir: '/tmp/fork-of-fork', command, isFork });
}
/** The fork's agent reports under its origin's id, with its own terminal and transcript. */
function hook(terminal: string, transcript: string): void {
  store.handleEvent({ hook_event_name: 'SessionStart', session_id: ORIGIN, cwd: '/tmp/fork-of-fork', source: 'resume', agent_terminal_id: terminal, transcript_path: join(dir, `${transcript}.jsonl`) } as never);
}
async function fork(id: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/sessions/${id}/fork`, { method: 'POST' });
  return { status: res.status, json: await res.json() };
}
const FORK_LINE = `claude --resume '${ORIGIN}' --fork-session`;

describe('POST /api/sessions/:id/fork — a fork', () => {
  it('refuses when the fork’s own conversation is not known, opening nothing', async () => {
    await card('term-fork-1', FORK_LINE, true);
    const { status, json } = await fork('term-fork-1');
    expect(status).toBe(409);
    expect(json.error).toMatch(/fork/i);
    expect(mocks.createTerminal).not.toHaveBeenCalled();
    expect(mocks.writeWhenReady).not.toHaveBeenCalled();
  });

  it('types the fork’s own conversation once its transcript names it', async () => {
    await card(ORIGIN, 'claude', false);
    await card('term-fork-2', FORK_LINE, true);
    hook('term-fork-2', OWN);
    expect(store.getSession('term-fork-2')?.transcriptPath).toBe(join(dir, `${OWN}.jsonl`));
    const { status } = await fork('term-fork-2');
    expect(status).toBe(200);
    expect(mocks.writeWhenReady.mock.calls[0][1]).toContain(`claude --resume '${OWN}' --fork-session`);
  });

  it('refuses when its hooks report the origin’s transcript', async () => {
    await card('term-fork-3', FORK_LINE, true);
    hook('term-fork-3', ORIGIN);
    expect((await fork('term-fork-3')).status).toBe(409);
    expect(mocks.writeWhenReady).not.toHaveBeenCalled();
  });

  it('refuses when its origin’s card is gone, so the fork’s card took the origin’s id', async () => {
    store.deleteSessionFromMemory(ORIGIN);
    await card('term-fork-4', FORK_LINE, true);
    hook('term-fork-4', ORIGIN);
    expect(store.getSession(ORIGIN)?.isFork).toBe(true);
    expect((await fork(ORIGIN)).status).toBe(409);
    expect(mocks.writeWhenReady).not.toHaveBeenCalled();
    store.deleteSessionFromMemory(ORIGIN);
  });

  it('still forks an ordinary card by its own id', async () => {
    await card(ORIGIN, 'claude', false);
    expect((await fork(ORIGIN)).status).toBe(200);
    expect(mocks.writeWhenReady.mock.calls[0][1]).toContain(`claude --resume '${ORIGIN}' --fork-session`);
  });
});
