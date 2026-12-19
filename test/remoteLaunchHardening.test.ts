// test/remoteLaunchHardening.test.ts — Dec 19 2026, the security review of plan 18 F-1: a remote start is held to the
// folder rule however it spells this Mac, never resumes a session the caller can't see, and never has the
// dashboard confirm Claude's trust prompt in a folder Claude has not worked in. Home is a scratch folder here;
// createTerminal only records what it was given, then throws, so nothing ever starts.
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ home: '', started: [] as Array<Record<string, unknown>> }));
vi.mock('os', async (orig) => ({ ...(await orig<typeof import('os')>()), homedir: () => fake.home }));
vi.mock('../server/sshManager.js', async (orig) => ({
  ...(await orig<typeof import('../server/sshManager.js')>()),
  createTerminal: vi.fn(async (config: Record<string, unknown>) => {
    fake.started.push(config);
    throw new Error('recorded; a test never starts a terminal');
  }),
}));
vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(), getAllSessionQueues: vi.fn(() => []), getProjectActivity: vi.fn(() => []),
  getSessionRow: vi.fn((id: string) => (
    id === 'hidden-row' ? { id, archived_at: 1, remote_visible: 0 }
      : id === 'unarchived-row' ? { id, archived_at: null, remote_visible: 0 }
      : id === 'shared-archived' ? { id, archived_at: 1, remote_visible: 1 }
        : null)),
  default: {},
}));

let server: Server;
let base = '';
beforeAll(async () => {
  fake.home = realpathSync(mkdtempSync(join(tmpdir(), 'aasc-f1-home-')));
  mkdirSync(join(fake.home, 'code', 'new-clone'), { recursive: true });
  const { default: router } = await import('../server/apiRouter.js');
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const a = server.address();
  if (a && typeof a === 'object') base = `http://127.0.0.1:${a.port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  rmSync(fake.home, { recursive: true, force: true });
});
beforeEach(() => { fake.started = []; });

const start = (body: Record<string, unknown>) => fetch(`${base}/api/terminals`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '192.168.1.80' },
  body: JSON.stringify({ command: 'claude', ...body }),
});

describe('a remote start (F-1 hardening)', () => {
  it('meets the folder rule however it spells this Mac', async () => {
    for (const host of ['LocalHost', '127.0.0.2', 'LOCALHOST.', '::ffff:127.0.0.1']) {
      const res = await start({ host, workingDir: '/etc' });
      expect(res.status, host).toBe(403);
      expect(((await res.json()) as { code: string }).code, host).toBe('FOLDER_NOT_ALLOWED');
    }
    expect(fake.started).toEqual([]);
  });

  it('never resumes a session archived while hidden; shared archived, unarchived (a restore) or unknown go on to the folder rule', async () => {
    const hidden = await start({ workingDir: join(fake.home, 'code', 'new-clone'), resumeSessionId: 'hidden-row' });
    expect(hidden.status).toBe(404);
    for (const id of ['shared-archived', 'unarchived-row', 'never-seen']) {
      const res = await start({ workingDir: '/etc', resumeSessionId: id });
      expect(((await res.json()) as { code?: string }).code, id).toBe('FOLDER_NOT_ALLOWED');
    }
    expect(fake.started).toEqual([]);
  });

  it('leaves Claude’s trust prompt to the person in a folder Claude has not worked in', async () => {
    await start({ workingDir: '~/code/new-clone' });
    expect(fake.started).toHaveLength(1);
    expect(fake.started[0]).toMatchObject({ workingDir: join(fake.home, 'code', 'new-clone'), autoConfirmTrust: false });
  });
});
