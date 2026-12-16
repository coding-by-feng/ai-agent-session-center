// test/mcp/opencodeCentralTerminal.test.ts — what sshManager gives an OpenCode central's terminal (Dec 17 2026):
// the token and OPENCODE_CONFIG_CONTENT (with the `{env:AASC_MCP_TOKEN}` placeholder) in the PTY's environment, the
// launch line typed with `--standalone` and nothing of ours, and the same again for a relaunch into a fresh PTY
// (restart, resume, restore). No PTY and no agent process is real: node-pty is the recording stand-in.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalConfig } from '../../src/types/terminal.js';
import { centrals } from '../../server/mcp/centrals.js';
import { MCP_TOKEN_ENV, OPENCODE_CONFIG_ENV, __resetLaunchWarningsForTest } from '../../server/mcp/launch.js';
import { __resetMcpPortForTest, setEverySessionEnabled, setMcpPort } from '../../server/mcp/runtime.js';
import { config } from '../../server/serverConfig.js';
import { closeTerminal, createTerminal, getTerminals, writeWhenReady } from '../../server/sshManager.js';
import { globalInput, makeMarker } from './centralFixtures.js';
import { lastPty, resetFakePtys } from './fakePty.js';
import { PORT } from './launchFixtures.js';

vi.mock('node-pty', async () => (await import('./fakePty.js')).nodePtyModule);
vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));
// Nothing here may reach a process.
vi.mock('../../server/processMonitor.js', async () => {
  const actual = await vi.importActual<typeof import('../../server/processMonitor.js')>('../../server/processMonitor.js');
  return { ...actual, listChildPids: vi.fn(() => []), terminateProcessTree: vi.fn(async () => true), reapPtyChildren: vi.fn() };
});
vi.mock('../../server/codexNoDaemon.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../server/codexNoDaemon.js')>();
  return { ...mod, codexLaunchFlagSupport: vi.fn(async () => ({ '--no-daemon': 'unknown', '--no-alt-screen': 'unknown' }) as const) };
});
vi.mock('../../server/cliHooksOnLaunch.js', () => ({ ensureCliHooksOnLaunch: vi.fn() }));

const ours = {
  mcp: {
    aasc: { type: 'remote', url: `http://127.0.0.1:${PORT}/mcp`, headers: { Authorization: `Bearer {env:${MCP_TOKEN_ENV}}` } },
  },
};

describe.skipIf(process.platform === 'win32')("an OpenCode central's terminal (sshManager)", () => {
  const settle = () => vi.advanceTimersByTimeAsync(10_500);
  const localConfig = (over: Partial<TerminalConfig> = {}): TerminalConfig => ({
    host: 'localhost', port: 22, username: 'tester', authMethod: 'key', workingDir: '/tmp', command: 'opencode', sessionTitle: 'T', ...over,
  });
  let settingDir = '';

  beforeEach(() => {
    resetFakePtys();
    __resetLaunchWarningsForTest();
    setMcpPort(PORT);
    settingDir = mkdtempSync(join(tmpdir(), 'aasc-opencode-central-'));
    process.env.AASC_CENTRAL_SESSIONS_FILE = join(settingDir, 'central-sessions.json');
    setEverySessionEnabled(false);
    process.env.AASC_DISABLE_STATUSLINE_TAP = '1';
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const terminal of getTerminals()) closeTerminal(terminal.terminalId);
    for (const record of centrals.list()) centrals.revoke(record.centralId);
    vi.clearAllTimers();
    vi.useRealTimers();
    __resetMcpPortForTest();
    config.mcp = { enabled: true };
    delete process.env.AASC_DISABLE_STATUSLINE_TAP;
    delete process.env.AASC_CENTRAL_SESSIONS_FILE;
    rmSync(settingDir, { recursive: true, force: true });
  });

  it('puts the token and the config (placeholder only) in the env, and types the line with nothing of ours', async () => {
    const record = centrals.mint(globalInput({ cli: 'opencode' }));
    await createTerminal(localConfig({ central: makeMarker(record.centralId) }), null);
    await settle();

    const pty = lastPty();
    expect(pty.env[MCP_TOKEN_ENV]).toBe(record.token);
    expect(JSON.parse(pty.env[OPENCODE_CONFIG_ENV])).toEqual(ours);
    expect(pty.env[OPENCODE_CONFIG_ENV]).not.toContain(record.token);
    expect(pty.typed).toEqual(['opencode --standalone\r']);
    expect(JSON.stringify([pty.typed, pty.file, pty.args])).not.toContain(record.token);
  });

  it('gives a relaunch into a fresh PTY (a resume line typed later) the env again, with the new token', async () => {
    const record = centrals.mint(globalInput({ cli: 'opencode' }));
    const central = makeMarker(record.centralId);
    closeTerminal(await createTerminal(localConfig({ central }), null));
    const again = centrals.mint(globalInput({ centralId: record.centralId, cli: 'opencode' }));

    const id = await createTerminal(localConfig({ central, command: '', deferredLaunch: true }), null);
    const written = writeWhenReady(id, 'opencode -s ses_abcdefgh12 || opencode\r');
    await settle();
    expect(await written).toBe(true);

    const pty = lastPty();
    expect(pty.env[MCP_TOKEN_ENV]).toBe(again.token);
    expect(JSON.parse(pty.env[OPENCODE_CONFIG_ENV])).toEqual(ours);
    expect(pty.typed).toEqual(['opencode --standalone -s ses_abcdefgh12 || opencode\r']);
  });

  it('leaves a Claude central’s environment without any OpenCode config', async () => {
    const record = centrals.mint(globalInput());
    await createTerminal(localConfig({ central: makeMarker(record.centralId), command: 'claude' }), null);
    expect(lastPty().env[MCP_TOKEN_ENV]).toBe(record.token);
    expect(lastPty().env[OPENCODE_CONFIG_ENV]).toBeUndefined();
  });

  it('gives a plain OpenCode terminal its own seat and the config when every session gets AASC tools', async () => {
    setEverySessionEnabled(true);
    const id = await createTerminal(localConfig(), null);
    const seat = centrals.byTerminal(id);
    expect(seat).toMatchObject({ kind: 'self', cli: 'opencode' });
    expect(lastPty().env[MCP_TOKEN_ENV]).toBe(seat?.token);
    expect(JSON.parse(lastPty().env[OPENCODE_CONFIG_ENV])).toEqual(ours);
  });

  it('gives a plain OpenCode terminal no token and no config', async () => {
    await createTerminal(localConfig(), null);
    expect(lastPty().env[MCP_TOKEN_ENV]).toBeUndefined();
    expect(lastPty().env[OPENCODE_CONFIG_ENV]).toBeUndefined();
  });
});
