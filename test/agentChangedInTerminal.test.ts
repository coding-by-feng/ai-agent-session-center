/**
 * Dec 19 2026: a card that started as Codex and now runs Claude Code in the same terminal (Codex quit, `claude` typed)
 * showed the Codex mark: Claude's hook sends no cli_source and the card kept `codex`. Its stored `codex …` command
 * also stayed, so Restart would have brought Codex back. Hook payloads only; no process is spawned or signalled.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

const mocks = vi.hoisted(() => ({ broadcast: vi.fn(), terminateProcessTree: vi.fn() }));

vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(),
  updateSessionTitle: vi.fn(),
  updateSessionSummary: vi.fn(),
  updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(),
  migrateSessionId: vi.fn(),
  getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(),
}));

vi.mock('../server/wsManager.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../server/wsManager.js')>();
  return { ...mod, broadcast: mocks.broadcast };
});

vi.mock('../server/processMonitor.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../server/processMonitor.js')>();
  return {
    ...mod,
    startMonitoring: vi.fn(),
    stopMonitoring: vi.fn(),
    startExternalDiscovery: vi.fn(),
    terminateProcessTree: mocks.terminateProcessTree,
  };
});

const realProcessKill = process.kill.bind(process);
vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
  if (signal === 0) return realProcessKill(pid, 0);
  throw new Error(`agentChangedInTerminal.test must never signal a real process (pid ${pid}, ${String(signal ?? 'SIGTERM')})`);
}) as typeof process.kill);

vi.useFakeTimers({ now: 1_800_000_000_000 });
const { handleEvent, getAllSessions, getSession, createTerminalSession } = await import('../server/sessionStore.js');


const CODEX_PID = 4_200_001;
const CLAUDE_PID = 4_200_002;
let n = 0;

describe('a terminal that goes from Codex to Claude Code', () => {
  let TERM = '';
  let CWD = '';
  let TTY = '';
  let CODEX = '';
  let CLAUDE = '';
  beforeEach(async () => {
    n += 1;
    TERM = `term-agentchange-${n}`;
    CWD = `/tmp/agent-change-${n}`;
    TTY = `/dev/ttys${300 + n}`;
    CODEX = `01a1431a-6dbc-7fd2-9f87-0017aaaa${String(n).padStart(4, '0')}`;
    CLAUDE = `7bcc3d99-5751-4b05-9525-2ede0fc7${String(n).padStart(4, '0')}`;
    await createTerminalSession(TERM, { host: 'localhost', workingDir: CWD, command: 'codex --dangerously-bypass-approvals-and-sandbox' });
    handleEvent({
      session_id: CODEX, hook_event_name: 'SessionStart', cli_source: 'codex', cwd: CWD, model: 'gpt-6.2-astra', source: 'startup', startup_command: 'codex --dangerously-bypass-approvals-and-sandbox',
      tty_path: TTY, claude_pid: CODEX_PID, agent_terminal_id: TERM,
    } as never);
  });
  afterAll(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const card = () => Object.values(getAllSessions()).filter((s) => s.terminalId === TERM);
  const claude = (event: string, extra: Record<string, unknown> = {}) => handleEvent({
    session_id: CLAUDE, hook_event_name: event, cwd: CWD, model: 'claude-opus-5-5',
    tty_path: TTY, claude_pid: CLAUDE_PID, agent_terminal_id: TERM, ...extra,
  } as never);

  it('starts as Codex', () => {
    expect(card()).toHaveLength(1);
    expect(card()[0].cliSource).toBe('codex');
  });

  it('shows Claude once Claude Code runs in it, and its launch command relaunches Claude', () => {
    claude('SessionStart', { source: 'startup', startup_command: 'claude --model opus' });
    claude('UserPromptSubmit', { prompt: 'hi' });
    const cards = card();
    expect(cards).toHaveLength(1);
    expect(cards[0].cliSource).toBe('claude');
    expect(cards[0].startupCommand).toMatch(/^claude /);
    expect(cards[0].effortLevel).toBeUndefined();
  });

  it('a Claude hook that is no SessionStart still shows Claude, and keeps the stored command', () => {
    claude('UserPromptSubmit', { prompt: 'hi' });
    const cards = card();
    expect(cards).toHaveLength(1);
    expect(cards[0].cliSource).toBe('claude');
    expect(cards[0].startupCommand).toMatch(/^codex /);
  });
});
