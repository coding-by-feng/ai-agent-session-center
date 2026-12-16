// launchAnotherGlobal (server/mcp/builtinSeatsWiring.ts): one more Global central with the chosen agent. The terminal
// manager, the session store and the central launch are stand-ins, so no PTY, process or database is reached; the
// seat folder is a scratch folder.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const scratch = mkdtempSync(join(tmpdir(), 'aasc-another-global-'));

const m = vi.hoisted(() => ({
  createTerminal: vi.fn(async () => 'term-1'),
  prepareCentralLaunch: vi.fn(() => ({ centralId: 'c-1', kind: 'global', scopeRef: null })),
}));
vi.mock('../../server/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false } }));
vi.mock('../../server/sshManager.js', () => ({ createTerminal: m.createTerminal, closeTerminal: vi.fn(), getTerminals: () => [] }));
vi.mock('../../server/sessionStore.js', () => ({ createTerminalSession: vi.fn(async () => ({ sessionId: 'sess-1' })), getAllSessions: () => ({}) }));
vi.mock('../../server/sessionRestart.js', () => ({ isSessionRestarting: () => false }));
vi.mock('../../server/mcp/centralLaunch.js', () => ({
  prepareCentralLaunch: m.prepareCentralLaunch,
  spawnCentralTerminal: (_marker: unknown, spawn: () => Promise<string>) => spawn(),
  discardCentralTerminal: vi.fn(),
}));
vi.mock('../../server/mcp/runtime.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../server/mcp/runtime.js')>()),
  builtinSeatFolder: (seat: string) => join(scratch, seat),
}));

const { launchAnotherGlobal } = await import('../../server/mcp/builtinSeatsWiring.js');

beforeEach(() => vi.clearAllMocks());
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('launchAnotherGlobal', () => {
  it('starts an OpenCode Global central with no model or effort flags', async () => {
    expect(await launchAnotherGlobal('opencode')).toBe('sess-1');
    expect(m.prepareCentralLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'global' }),
      expect.objectContaining({ command: 'opencode', permissionMode: null, isLocal: true }),
    );
    const [config] = m.createTerminal.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(config).toMatchObject({ command: 'opencode', central: { centralId: 'c-1' } });
    expect(config).not.toHaveProperty('model');
    expect(config).not.toHaveProperty('effortLevel');
  });

  it('keeps Claude on the seat’s defaults', async () => {
    await launchAnotherGlobal('claude');
    const [config] = m.createTerminal.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(config).toMatchObject({ command: 'claude', model: 'sonnet', effortLevel: 'medium' });
  });
});
