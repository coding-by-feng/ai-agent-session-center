// test/closePinnedSession.test.ts — DELETE /api/sessions/:id (the card's close, and a central's session_close) on a
// pinned session (Dec 24 2026): closing is final, like a kill. The pin is cleared BEFORE the terminal closes, so an
// ENDED broadcast from the terminal's exit never says pinned:true (every client's pinnedRespawn relaunches one that
// does), and the card is then removed on every device.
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
  broadcast: vi.fn(),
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
  return { ...actual, broadcast: mocks.broadcast };
});

import express from 'express';
import { createServer, type Server } from 'http';

let server: Server | null = null;
let baseUrl = '';
let store: typeof import('../server/sessionStore.js');

beforeAll(async () => {
  store = await import('../server/sessionStore.js');
  const app = express();
  app.use(express.json());
  const { default: apiRouter } = await import('../server/apiRouter.js');
  app.use('/api', apiRouter);
  server = createServer(app);
  await new Promise<void>((resolveStart) => server!.listen(0, '127.0.0.1', resolveStart));
  const addr = server!.address();
  if (addr && typeof addr === 'object') baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolveClose) => server!.close(() => resolveClose()));
});

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
});

async function unpinnedSession(id: string): Promise<void> {
  await store.createTerminalSession(id, { host: 'localhost', workingDir: '/tmp/close-pinned-test', command: 'claude' });
}

async function pinnedSession(id: string): Promise<void> {
  await unpinnedSession(id);
  store.setSessionPinned(id, true);
  expect(store.getSession(id)?.pinned).toBe(true);
}

async function close(id: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/sessions/${id}`, { method: 'DELETE' });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

describe('DELETE /api/sessions/:id — pinned sessions', () => {
  it('clears the pin before the terminal closes, so the exit’s ENDED is never respawned', async () => {
    await pinnedSession('close-pinned-order');
    const terminalId = store.getSession('close-pinned-order')?.terminalId;
    expect(terminalId).toBeTruthy();
    let pinnedWhenTerminalClosed: boolean | undefined;
    mocks.closeTerminal.mockImplementation(() => {
      pinnedWhenTerminalClosed = store.getSession('close-pinned-order')?.pinned;
    });

    const { status, json } = await close('close-pinned-order');

    expect(status).toBe(200);
    expect(json).toEqual({ ok: true, removed: true });
    expect(mocks.closeTerminal).toHaveBeenCalledWith(terminalId);
    expect(pinnedWhenTerminalClosed).toBe(false);
  });

  it('removes the card on every device and keeps it gone', async () => {
    await pinnedSession('close-pinned-gone');

    await close('close-pinned-gone');

    expect(store.getSession('close-pinned-gone')).toBeFalsy();
    const removed = mocks.broadcast.mock.calls.map(([msg]) => msg)
      .filter((msg) => msg?.type === 'session_removed' && msg.sessionId === 'close-pinned-gone');
    expect(removed).toHaveLength(1);
    const pinnedUpdates = mocks.broadcast.mock.calls.map(([msg]) => msg)
      .filter((msg) => msg?.type === 'session_update' && msg.session?.sessionId === 'close-pinned-gone' && msg.session.pinned === true);
    expect(pinnedUpdates).toHaveLength(0);
  });

  it('leaves an unpinned session’s close as it was', async () => {
    await unpinnedSession('close-unpinned');
    const { json } = await close('close-unpinned');
    expect(json).toEqual({ ok: true, removed: true });
    expect(store.getSession('close-unpinned')).toBeFalsy();
  });
});
