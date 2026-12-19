// test/remoteLaunchFolder.test.ts — plan 18 F-1, narrowed Dec 19 2026 (plan Part E's first gate): a remote
// sign-in (password, paired computer) starts a session only in a known or shared project folder, or a
// non-hidden, non-private folder under home, never home itself. Only refusals reach the route here: they
// answer before anything is spawned, and createTerminal is mocked so nothing can start regardless.
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../server/sshManager.js', async (orig) => ({
  ...(await orig<typeof import('../server/sshManager.js')>()),
  createTerminal: vi.fn(async () => { throw new Error('a test must never start a terminal'); }),
}));

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(), getAllSessionQueues: vi.fn(() => []), getProjectActivity: vi.fn(() => []), default: {},
}));

import { launchFolderDecision } from '../server/mobile/phoneProfile.js';

let home: string;
beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'aasc-f1-')));
  mkdirSync(join(home, 'code', 'app'), { recursive: true });
  mkdirSync(join(home, '.ssh'), { recursive: true });
  mkdirSync(join(home, 'code', 'known'), { recursive: true });
  symlinkSync(join(home, 'code', 'app'), join(home, 'link-to-app'));
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('launchFolderDecision (F-1)', () => {
  it('allows a folder under home, a known project (marked known), and follows links to the real folder', () => {
    expect(launchFolderDecision(join(home, 'code', 'app'), [], home)).toEqual({ ok: true, workingDir: join(home, 'code', 'app'), known: false });
    expect(launchFolderDecision('~/code/known', [join(home, 'code', 'known')], home)).toEqual({ ok: true, workingDir: join(home, 'code', 'known'), known: true });
    expect(launchFolderDecision(join(home, 'link-to-app'), [], home)).toMatchObject({ ok: true, workingDir: join(home, 'code', 'app') });
  });

  it('refuses home itself, a hidden folder, a missing one and anything outside home', () => {
    expect(launchFolderDecision(home, [], home).ok).toBe(false);
    expect(launchFolderDecision(join(home, '.ssh'), [], home).ok).toBe(false);
    expect(launchFolderDecision(join(home, 'nope'), [], home).ok).toBe(false);
    expect(launchFolderDecision('/etc', [], home).ok).toBe(false);
    expect(launchFolderDecision('', [], home).ok).toBe(false);
  });
});

describe('POST /api/terminals from a remote sign-in (F-1)', () => {
  let server: Server;
  let base = '';
  beforeAll(async () => {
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
  });

  // A forwarding header on a loopback request reads as a remote device (requestLocality.ts).
  const start = (workingDir: string) => fetch(`${base}/api/terminals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '192.168.1.80' },
    body: JSON.stringify({ host: 'localhost', workingDir, command: 'claude' }),
  });

  it('refuses the home folder, a folder outside home and a hidden one, before anything starts', async () => {
    const { homedir } = await import('node:os');
    for (const dir of [homedir(), '/etc', join(homedir(), '.ssh')]) {
      const res = await start(dir);
      expect(res.status, dir).toBe(403);
      expect(((await res.json()) as { code: string }).code, dir).toBe('FOLDER_NOT_ALLOWED');
    }
    const { createTerminal } = await import('../server/sshManager.js');
    expect(createTerminal).not.toHaveBeenCalled();
  });
});
