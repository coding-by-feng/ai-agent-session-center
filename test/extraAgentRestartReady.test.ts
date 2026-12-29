/**
 * A relaunched OpenCode or Antigravity card leaves `connecting` once its agent is up (Dec 29 2026). Neither reports a
 * resumed session before its first prompt, so the card sat out the 2-minute resume timeout, and then refused every
 * prompt ("Agent startup was not confirmed"). Also: a card switched to Codex gets Codex's watch, whatever agent its
 * stored line still names, and so does a Codex resumed in its open shell. Fake timers; no PTY, no real process.
 */
import { describe, it, expect, vi, afterAll, beforeEach } from 'vitest';

const term = vi.hoisted(() => ({ foreground: 'zsh', taps: new Map<string, (chunk: string) => void>() }));

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []), insertFullPrompt: vi.fn(),
}));
vi.mock('../server/wsManager.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../server/wsManager.js')>()), broadcast: vi.fn() }));
vi.mock('../server/processMonitor.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/processMonitor.js')>()),
  startMonitoring: vi.fn(), stopMonitoring: vi.fn(), startExternalDiscovery: vi.fn(),
}));
vi.mock('../server/sshManager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/sshManager.js')>()),
  getForegroundProcess: () => term.foreground,
  readTerminalScreenCells: async () => null,
  tapTerminalOutput: (id: string, listener: (chunk: string) => void) => {
    term.taps.set(id, listener);
    return () => { if (term.taps.get(id) === listener) term.taps.delete(id); };
  },
}));

vi.useFakeTimers({ now: 1_800_000_000_000 });
const { getSession, createTerminalSession, reconnectSessionTerminal, resumeSession, handleEvent } = await import('../server/sessionStore.js');

const DRAWN = '\x1b[?1049h\x1b[2J\x1b[12;40HAsk anything\x1b[30;2H~/app';
const CODEX_INPUT = '\x1b[1m>_ OpenAI Codex\x1b[0m\x1b[27;1H\x1b[1m›\x1b[22m \x1b[2mAsk Codex to do anything';
let n = 0;

beforeEach(() => { term.foreground = 'zsh'; });
afterAll(() => vi.useRealTimers());

async function reconnect(command: string, options?: Parameters<typeof reconnectSessionTerminal>[2]): Promise<[string, string]> {
  const id = `extra-re-${++n}`;
  await createTerminalSession(id, { host: 'localhost', workingDir: `/tmp/extra-${id}`, command });
  await vi.advanceTimersByTimeAsync(31_000);
  const t = `${id}-new`;
  reconnectSessionTerminal(id, t, options);
  expect(getSession(id)?.status).toBe('connecting');
  return [id, t];
}

describe.each([['opencode', 'opencode --auto', 'opencode'], ['Antigravity', 'agy --mode auto', 'agy']])('a restarted %s card', (_name, command, program) => {
  it('takes prompts seconds after its agent has drawn its screen', async () => {
    const [id, t] = await reconnect(command);
    term.taps.get(t)?.(`~/app % ${command} -s x || ${command}`); // the shell's own prompt and the echoed line
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getSession(id)?.status).toBe('connecting');
    term.foreground = program;
    term.taps.get(t)?.('\x1b[?2004h\x1b]10;?\x07'); // it asks the terminal for its colours first
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getSession(id)?.status).toBe('connecting');
    term.taps.get(t)?.(DRAWN);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(getSession(id)?.status).toBe('idle');
    expect(getSession(id)?.startHeard).toBeUndefined();
  });

  it('is ready within seconds even when its start screen never stops moving', async () => {
    const [id, t] = await reconnect(command);
    term.foreground = program;
    for (let i = 0; i < 24; i += 1) {
      term.taps.get(t)?.(DRAWN);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(getSession(id)?.status).toBe('idle');
  });

  it('that never started is unconfirmed at 2 minutes, and confirmed when it comes up after that', async () => {
    const [id, t] = await reconnect(command);
    await vi.advanceTimersByTimeAsync(140_000);
    expect(getSession(id)?.status).toBe('idle');
    expect(getSession(id)?.startHeard).toBe(false);
    term.foreground = program;
    term.taps.get(t)?.(DRAWN);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(getSession(id)?.startHeard).toBeUndefined();
  });

  it('that failed to resume and is starting afresh is not ready yet', async () => {
    const [id, t] = await reconnect(command);
    term.foreground = program;
    term.taps.get(t)?.('Session not found');
    term.foreground = 'zsh';
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getSession(id)?.status).toBe('connecting');
  });
});

describe('a card relaunched on Codex gets Codex’s watch', () => {
  it('after a switch, though its stored line still names the agent it left', async () => {
    const [id, t] = await reconnect('opencode', { archivePrevious: false, launchLine: 'codex' });
    term.foreground = 'codex';
    term.taps.get(t)?.(CODEX_INPUT);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(getSession(id)?.status).toBe('idle');
    expect(getSession(id)?.startHeard).toBeUndefined();
  });

  it('after Resume in its still-open shell', async () => {
    const t = `extra-resume-${++n}`;
    const id = `99999999-2222-4333-8444-${String(n).padStart(12, '0')}`;
    await createTerminalSession(t, { host: 'localhost', workingDir: `/tmp/extra-${t}`, command: 'codex' });
    const hook = (event: string) => handleEvent({ session_id: id, hook_event_name: event, cli_source: 'codex', agent_terminal_id: t, tty_path: '/dev/ttys077', cwd: `/tmp/extra-${t}` } as never);
    hook('SessionStart');
    hook('SessionEnd');
    expect(resumeSession(id)).toMatchObject({ ok: true });
    expect(getSession(id)?.status).toBe('connecting');
    term.foreground = 'codex';
    term.taps.get(t)?.(CODEX_INPUT);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(getSession(id)?.status).toBe('idle');
  });
});
