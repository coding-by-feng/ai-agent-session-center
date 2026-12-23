// test/sessionFamily.test.ts — who opened a session (Dec 23 2026, server/mcp/sessionFamily.ts): a central's open stamps
// `openedBy` on the new card once, through the sink the session store installs, and a plain session's own seat is
// found by its card, not its per-terminal central id. No PTY: the cards come from createTerminalSession alone.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(),
  updateSessionTitle: vi.fn(),
  updateSessionRemark: vi.fn(),
  migrateSessionId: vi.fn(),
  getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(),
  getRecentSessions: vi.fn(() => []),
  getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(),
  default: {},
}));
vi.mock('../server/wsManager.js', async () => {
  const actual = await vi.importActual<typeof import('../server/wsManager.js')>('../server/wsManager.js');
  return { ...actual, broadcast: vi.fn(), broadcastAsync: vi.fn(async () => {}) };
});

import { noteOpenedBy } from '../server/mcp/sessionFamily.js';
import type { TerminalConfig } from '../src/types/terminal.js';

const config = (title: string): TerminalConfig => ({ host: 'localhost', port: 22, username: 'me', authMethod: 'key', workingDir: '/tmp', command: 'claude', sessionTitle: title });

let store: typeof import('../server/sessionStore.js');
beforeEach(async () => {
  store = await import('../server/sessionStore.js');
  store.clearAllSessions();
});

describe('session family', () => {
  it('a central’s open stamps the new card with its central id and its card, once', async () => {
    await store.createTerminalSession('term-central', { ...config('Global'), central: { centralId: 'c-1', kind: 'global', scopeRef: null } });
    await store.createTerminalSession('term-worker', config('Worker'));
    noteOpenedBy('term-worker', { centralId: 'c-1', kind: 'global', terminalId: 'term-central' }, 100);
    expect(store.getSessionByTerminalId('term-worker')?.openedBy).toEqual({ sessionId: 'term-central', centralId: 'c-1', at: 100 });
    noteOpenedBy('term-worker', { centralId: 'c-2', kind: 'global', terminalId: null }, 200);
    expect(store.getSessionByTerminalId('term-worker')?.openedBy?.centralId).toBe('c-1');
  });

  it('a plain session’s seat is kept by card only (its central id is per terminal)', async () => {
    await store.createTerminalSession('term-plain', config('Plain'));
    await store.createTerminalSession('term-kid', config('Kid'));
    noteOpenedBy('term-kid', { centralId: 'self-xyz', kind: 'self', terminalId: 'term-plain' }, 5);
    expect(store.getSessionByTerminalId('term-kid')?.openedBy).toEqual({ sessionId: 'term-plain', centralId: null, at: 5 });
  });

  it('stamps nothing it cannot trace, and never a session as its own opener', async () => {
    await store.createTerminalSession('term-a', config('A'));
    noteOpenedBy('term-a', { centralId: 'self-1', kind: 'self', terminalId: 'term-gone' }, 1);
    noteOpenedBy('term-a', { centralId: 'self-2', kind: 'self', terminalId: 'term-a' }, 1);
    noteOpenedBy('term-missing', { centralId: 'c-1', kind: 'global', terminalId: null }, 1);
    expect(store.getSessionByTerminalId('term-a')?.openedBy).toBeUndefined();
  });
});
