/**
 * A question only the agent's terminal shows, on its card (Dec 24 2026): it makes a resting card ask for an answer,
 * steps aside for the hooks, and leaves the card at rest, never "finished", once it is gone. Through the real store.
 */
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

// The restart snapshot is written under APP_USER_DATA: give this file a folder of its own,
// so no other test file's snapshot can land between the write and the read below.
const dataDir = await vi.hoisted(async () => {
  // Hoisted above the imports, so it loads its own.
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const previous = process.env.APP_USER_DATA;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aasc-terminal-question-'));
  process.env.APP_USER_DATA = dir;
  return { dir, previous };
});

const ws = vi.hoisted(() => ({ broadcast: vi.fn() }));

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
  return { ...mod, broadcast: ws.broadcast };
});

vi.mock('../server/processMonitor.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../server/processMonitor.js')>();
  return {
    ...mod,
    startMonitoring: vi.fn(),
    stopMonitoring: vi.fn(),
    startExternalDiscovery: vi.fn(),
  };
});

// The store starts its 10 s auto-idle interval when it is imported, so the clock has to be fake first.
vi.useFakeTimers({ now: 1_800_000_000_000 });
const { handleEvent, getSession, saveSnapshot, linkTerminalToSession, questionCardOn, setTerminalQuestion } = await import('../server/sessionStore.js');

let n = 0;
function hook(id: string, event: string, extra: Record<string, unknown> = {}) {
  return handleEvent({
    session_id: id,
    hook_event_name: event,
    cwd: `/tmp/terminal-question-${id}`,
    tty_path: `/dev/ttys7${String(n).padStart(2, '0')}`,
    ...extra,
  } as never);
}
function newSession(extra: Record<string, unknown> = {}): string {
  n += 1;
  const id = `tq-${n}`;
  hook(id, 'SessionStart', extra);
  hook(id, 'UserPromptSubmit', { prompt: 'go', ...extra });
  return id;
}

const TRUST = {
  id: 'q-trust', title: 'Trust this folder?', detail: '/w/app',
  options: [{ label: 'No, exit' }, { label: 'Yes, I trust this folder' }], at: 0, canClose: true,
};
const PANEL = { id: 'q-panel', title: 'btw', options: [], at: -1, canClose: true };

/** A card at rest after a turn, on its own terminal. */
function resting(): { id: string; term: string } {
  const id = newSession();
  const term = `term-tq-${n}`;
  linkTerminalToSession(id, term);
  hook(id, 'Stop');
  return { id, term };
}

beforeEach(() => { ws.broadcast.mockClear(); });
afterAll(() => {
  vi.useRealTimers();
  if (dataDir.previous === undefined) delete process.env.APP_USER_DATA;
  else process.env.APP_USER_DATA = dataDir.previous;
  rmSync(dataDir.dir, { recursive: true, force: true });
});

describe('a question on the card', () => {
  it('asks for an answer like any other, and leaves the card at rest', () => {
    const { id, term } = resting();
    expect(questionCardOn(term)).toMatchObject({ sessionId: id, look: true, shown: null });
    setTerminalQuestion(term, TRUST, true);
    expect(getSession(id)).toMatchObject({
      status: 'input', approvalSource: 'screen', waitingDetail: 'Trust this folder?',
      terminalQuestion: { id: 'q-trust', canClose: true, options: TRUST.options },
    });
    expect(questionCardOn(term)).toMatchObject({ look: true, shown: 'q-trust' });
    setTerminalQuestion(term, null, true);
    // Not `waiting`: every device would announce a finished turn.
    expect(getSession(id)).toMatchObject({ status: 'idle', approvalSource: null, waitingDetail: null, terminalQuestion: null });
  });

  it('stays quiet while someone is at the terminal, and for a panel with nothing to pick', () => {
    const { id, term } = resting();
    setTerminalQuestion(term, TRUST, false);
    expect(getSession(id)).toMatchObject({ status: 'waiting', terminalQuestion: { id: 'q-trust' } });
    setTerminalQuestion(term, PANEL, true);
    expect(getSession(id)).toMatchObject({ status: 'waiting', terminalQuestion: { id: 'q-panel' } });
  });

  it('never decays while it stands', () => {
    const { id, term } = resting();
    setTerminalQuestion(term, TRUST, true);
    vi.advanceTimersByTime(60 * 60_000);
    expect(getSession(id)?.status).toBe('input');
  });

  it('is over once the agent goes on', () => {
    const { id, term } = resting();
    setTerminalQuestion(term, TRUST, true);
    hook(id, 'UserPromptSubmit', { prompt: 'next' });
    expect(getSession(id)).toMatchObject({ status: 'prompting', terminalQuestion: null, approvalSource: null });
    expect(questionCardOn(term)?.look).toBe(false);
  });

  it('is not read where the card itself can answer', () => {
    const { id, term } = resting();
    hook(id, 'UserPromptSubmit', { prompt: 'run it' });
    hook(id, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't1' });
    hook(id, 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't1' });
    expect(getSession(id)?.status).toBe('approval');
    expect(questionCardOn(term)?.look).toBe(false);
  });

  it('is never written to disk', () => {
    const { id, term } = resting();
    setTerminalQuestion(term, TRUST, true);
    saveSnapshot();
    const files = readFileSync(join(dataDir.dir, 'data', 'sessions-snapshot.json'), 'utf8');
    const saved = JSON.parse(files).sessions[id];
    expect(saved.terminalQuestion).toBeUndefined();
    expect(saved.status).toBe('idle');
  });
});
