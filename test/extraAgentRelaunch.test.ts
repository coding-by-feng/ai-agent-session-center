/**
 * Relaunch lines of Codex, OpenCode and Antigravity cards on the real apiRouter (Dec 29 2026):
 *   - a clone starts a new conversation with the card's own flags, never the original's session id;
 *   - a Codex resumed in its still-open shell is typed through the launch hooks (`--no-daemon`, `--no-alt-screen`).
 *
 * No process or PTY is real: the PTY calls are stand-ins, process lookups are stubbed and process.kill is guarded.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalConfig } from '../src/types/terminal.js';
import { makeDataDir, startApi, uuidFor, type ApiServer } from './mcp/centralRouteFixtures.js';

vi.mock('node-pty', async () => (await import('./mcp/fakePty.js')).nodePtyModule);
vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []), insertFullPrompt: vi.fn(),
  getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null), deleteSession: vi.fn(), default: {},
}));

const mocks = vi.hoisted(() => ({
  findClaudeProcess: vi.fn(), terminateProcessTree: vi.fn(), createTerminal: vi.fn(), writeWhenReady: vi.fn(),
  writeToTerminal: vi.fn(), getTerminals: vi.fn(), closeTerminal: vi.fn(), closeTerminalAndWait: vi.fn(),
  consumePendingLink: vi.fn(), maybeInjectUltracode: vi.fn(), broadcast: vi.fn(),
}));
vi.mock('../server/sessionStore.js', async () => ({
  ...(await vi.importActual<typeof import('../server/sessionStore.js')>('../server/sessionStore.js')),
  findClaudeProcess: mocks.findClaudeProcess,
}));
vi.mock('../server/processMonitor.js', async () => ({
  ...(await vi.importActual<typeof import('../server/processMonitor.js')>('../server/processMonitor.js')),
  terminateProcessTree: mocks.terminateProcessTree,
}));
vi.mock('../server/sshManager.js', async () => {
  const { findClaudeProcess: _f, terminateProcessTree: _t, broadcast: _b, ...pty } = mocks;
  return { ...(await vi.importActual<typeof import('../server/sshManager.js')>('../server/sshManager.js')), ...pty };
});
vi.mock('../server/wsManager.js', async () => ({
  ...(await vi.importActual<typeof import('../server/wsManager.js')>('../server/wsManager.js')),
  broadcast: mocks.broadcast,
}));

const realProcessKill = process.kill.bind(process);
const killGuard = vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
  if (signal === 0) return realProcessKill(pid, 0);
  throw new Error(`extraAgentRelaunch.test must never signal a real process (pid ${pid}, ${String(signal ?? 'SIGTERM')})`);
}) as typeof process.kill);

let api: ApiServer;
let store: typeof import('../server/sessionStore.js');
let data: ReturnType<typeof makeDataDir>;
let previousDataDir: string | undefined;
const live = new Set<string>();
let n = 0;

beforeAll(async () => {
  data = makeDataDir();
  previousDataDir = process.env.APP_USER_DATA;
  process.env.APP_USER_DATA = data.dir;
  api = await startApi();
  store = await import('../server/sessionStore.js');
});
afterAll(async () => {
  killGuard.mockRestore();
  await api.close();
  if (previousDataDir === undefined) delete process.env.APP_USER_DATA;
  else process.env.APP_USER_DATA = previousDataDir;
  data.remove();
});
beforeEach(() => {
  n += 1;
  for (const mock of Object.values(mocks)) mock.mockReset();
  let seq = 0;
  mocks.createTerminal.mockImplementation(async (_cfg: TerminalConfig) => `term-extra-relaunch-${n}-${++seq}`);
  mocks.getTerminals.mockImplementation(() => [...live].map((terminalId) => ({ terminalId, isOps: false })));
  mocks.writeWhenReady.mockResolvedValue(true);
  mocks.closeTerminalAndWait.mockResolvedValue(true);
  mocks.findClaudeProcess.mockReturnValue(null);
});
afterEach(() => live.clear());

const typedLines = (): string[] => mocks.writeWhenReady.mock.calls.map(([, line]) => String(line).replace(/\r$/, ''));

/** A card AASC launched, re-keyed by its agent's first hook, holding the launch line `ps` recorded. */
async function card(id: string, cli: string, command: string, startupCommand: string): Promise<string> {
  const dir = `/tmp/extra-relaunch-${n}`;
  const { json } = await api.call('POST', '/terminals', { host: 'localhost', workingDir: dir, command, sessionTitle: 'Fix it', forceNew: true });
  const terminal = String(json.terminalId);
  live.add(terminal);
  store.handleEvent({
    session_id: id, hook_event_name: 'SessionStart', cli_source: cli, agent_terminal_id: terminal, cwd: dir,
    tty_path: '/dev/ttys011', startup_command: startupCommand,
  } as never);
  expect(store.getSession(id)?.terminalId).toBe(terminal);
  return terminal;
}

describe('a clone of an OpenCode or Antigravity card is a new conversation', () => {
  it('OpenCode: the original’s session and first prompt are left out, and its hooks can report (--standalone)', async () => {
    const id = `ses_clone0000${n}abcdefgh`;
    await card(id, 'opencode', 'opencode', `opencode --auto -s ${id} --prompt Use the shell`);
    expect((await api.call('POST', `/sessions/${id}/clone`, {})).status).toBe(200);
    expect(typedLines()).toEqual(['opencode --standalone --auto']);
  });

  it('Antigravity: the same', async () => {
    const id = uuidFor(7000 + n);
    await card(id, 'antigravity', 'agy', `agy --mode auto --conversation ${id}`);
    expect((await api.call('POST', `/sessions/${id}/clone`, {})).status).toBe(200);
    expect(typedLines()).toEqual(['agy --mode auto']);
  });
});

describe('resume in a shell that is still open', () => {
  const end = (id: string, cli: string, terminal: string) =>
    store.handleEvent({ session_id: id, hook_event_name: 'SessionEnd', cli_source: cli, agent_terminal_id: terminal } as never);

  it('a Codex line goes through the launch hooks, which put --no-daemon and --no-alt-screen back', async () => {
    const id = uuidFor(7100 + n);
    const terminal = await card(id, 'codex', 'codex', 'codex --no-daemon --model gpt-5');
    end(id, 'codex', terminal);
    expect((await api.call('POST', `/sessions/${id}/resume`, {})).status).toBe(200);
    expect(mocks.writeWhenReady).toHaveBeenCalledWith(terminal, expect.stringMatching(new RegExp(`^codex .*resume '${id}'.*\\r$`)));
    expect(mocks.writeToTerminal.mock.calls.map(([, d]) => String(d)).join('')).not.toContain('codex');
  });

  it('a Claude line is typed as before', async () => {
    const id = uuidFor(7200 + n);
    const terminal = await card(id, 'claude', 'claude', 'claude');
    end(id, 'claude', terminal);
    expect((await api.call('POST', `/sessions/${id}/resume`, {})).status).toBe(200);
    expect(mocks.writeWhenReady).not.toHaveBeenCalled();
    expect(mocks.writeToTerminal).toHaveBeenCalledWith(terminal, expect.stringContaining(`--resume '${id}'`));
  });
});
