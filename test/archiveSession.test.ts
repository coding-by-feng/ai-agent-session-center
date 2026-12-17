// test/archiveSession.test.ts — Archive (Dec 17 2026): POST /api/sessions/:id/kill with `archive` is the same
// kill, then the history row keeps the room (sessions.archived_at / archive_room) and the card leaves LIVE.
// Every real-process path is mocked as in killPinnedSession.test.ts: a test must never reach a live agent.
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
  markSessionArchive: vi.fn(() => true),
  clearSessionArchive: vi.fn(),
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

import * as db from '../server/db.js';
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

async function liveSession(id: string): Promise<void> {
  await store.createTerminalSession(id, { host: 'localhost', workingDir: '/tmp/archive-session-test', command: 'claude' });
}

async function kill(id: string, extra: Record<string, unknown> = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/sessions/${id}/kill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: true, ...extra }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const ROOM = { id: 'room-1', name: 'Backend', path: 'Exmouth › Backend' };
const removedBroadcasts = (id: string) =>
  mocks.broadcast.mock.calls.map(([m]) => m).filter((m) => m?.type === 'session_removed' && m.sessionId === id);

describe('POST /api/sessions/:id/kill with archive', () => {
  beforeEach(() => vi.mocked(db.markSessionArchive).mockClear());

  it('kills, records the room on the history row, and takes the card off LIVE', async () => {
    await liveSession('archive-ok');
    mocks.findClaudeProcess.mockReturnValue(5151);
    mocks.terminateProcessTree.mockResolvedValue(true);

    const { status, json } = await kill('archive-ok', { archive: { room: ROOM } });

    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: true, archived: true, killedPid: 5151 });
    expect(mocks.terminateProcessTree).toHaveBeenCalledWith(5151);
    expect(db.markSessionArchive).toHaveBeenCalledWith('archive-ok', ROOM);
    expect(store.getSession('archive-ok')).toBeFalsy();
    expect(removedBroadcasts('archive-ok')).toHaveLength(1);
  });

  it('archives a session that was in no room with a null room', async () => {
    await liveSession('archive-noroom');
    mocks.findClaudeProcess.mockReturnValue(null);

    const { status } = await kill('archive-noroom', { archive: { room: null } });

    expect(status).toBe(200);
    expect(db.markSessionArchive).toHaveBeenCalledWith('archive-noroom', null);
  });

  it('a plain kill stays a kill: no archive mark, the ENDED card stays', async () => {
    await liveSession('archive-plain');
    mocks.findClaudeProcess.mockReturnValue(null);

    const { status, json } = await kill('archive-plain');

    expect(status).toBe(200);
    expect(json.archived).toBeUndefined();
    expect(db.markSessionArchive).not.toHaveBeenCalled();
    expect(store.getSession('archive-plain')?.status).toBe('ended');
  });

  it('a process that survives SIGKILL is not archived', async () => {
    await liveSession('archive-stuck');
    mocks.findClaudeProcess.mockReturnValue(6161);
    mocks.terminateProcessTree.mockResolvedValue(false);

    const { status } = await kill('archive-stuck', { archive: { room: ROOM } });

    expect(status).toBe(500);
    expect(db.markSessionArchive).not.toHaveBeenCalled();
    expect(store.getSession('archive-stuck')).toBeTruthy();
  });

  it('a card with no history row yet is saved first, then archived', async () => {
    await liveSession('archive-norow');
    mocks.findClaudeProcess.mockReturnValue(null);
    vi.mocked(db.markSessionArchive).mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.mocked(db.upsertSession).mockClear();

    const { json } = await kill('archive-norow', { archive: { room: ROOM } });

    expect(json.archived).toBe(true);
    expect(db.upsertSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'archive-norow' }));
    expect(db.markSessionArchive).toHaveBeenCalledTimes(2);
    expect(store.getSession('archive-norow')).toBeFalsy();
  });

  it('when the archive cannot be recorded it stays a plain kill: the ENDED card is kept, nothing claims Archived', async () => {
    await liveSession('archive-unrecorded');
    mocks.findClaudeProcess.mockReturnValue(null);
    vi.mocked(db.markSessionArchive).mockReturnValue(false);

    const { status, json } = await kill('archive-unrecorded', { archive: { room: ROOM } });

    expect(status).toBe(200);
    expect(json.archived).toBeUndefined();
    expect(store.getSession('archive-unrecorded')?.status).toBe('ended');
    expect(removedBroadcasts('archive-unrecorded')).toHaveLength(0);
    vi.mocked(db.markSessionArchive).mockReturnValue(true);
  });

  it('refuses a malformed room before anything is killed', async () => {
    await liveSession('archive-bad');
    mocks.findClaudeProcess.mockReturnValue(7171);

    const { status } = await kill('archive-bad', { archive: { room: { id: '', name: 'x', path: 'x' } } });

    expect(status).toBe(400);
    expect(mocks.terminateProcessTree).not.toHaveBeenCalled();
    expect(store.getSession('archive-bad')?.status).not.toBe('ended');
  });
});
