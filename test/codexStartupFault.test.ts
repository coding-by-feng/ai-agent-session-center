// test/codexStartupFault.test.ts — the session store's half of codexStartupRetry (Dec 11 2026): a `startup_failed`
// line on a Codex that has not started a turn goes to the retry, never into `interruption`; the same line in a
// working session or a Claude one is ignored; a hook clears a shown failure.
import { describe, it, expect, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
  onFault: null as null | ((terminalId: string, fault: { kind: string; line: string }) => void),
}));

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

vi.mock('../server/sshManager.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../server/sshManager.js')>();
  return {
    ...mod,
    registerTerminalFaultCallback: (cb: (terminalId: string, fault: { kind: string; line: string }) => void) => {
      hooks.onFault = cb;
    },
  };
});

import {
  handleEvent as rawHandleEvent,
  getSession,
  linkTerminalToSession,
  setCodexStartupRetry,
  markSessionStartupFailed,
} from '../server/sessionStore.js';
import { EVENT_TYPES } from '../server/constants.js';

const handleEvent = (payload: Record<string, unknown>) =>
  rawHandleEvent({ tty_path: '/dev/ttys001', cwd: '/tmp/codex-start-test', ...payload } as never);

const LINE = 'Error: account/read failed: workspace routing discovery timed out (code -32603)';

function start(id: string, command: string): void {
  handleEvent({ session_id: id, hook_event_name: EVENT_TYPES.SESSION_START, startup_command: command });
  linkTerminalToSession(id, `term-${id}`);
}

describe('Codex start-up failure in the session store', () => {
  const onFailure = vi.fn(() => 'retrying' as const);
  setCodexStartupRetry({ onFailure });

  it('hands a starting Codex’s failure to the retry and leaves interruption alone', () => {
    start('cs-1', 'codex --no-alt-screen');
    hooks.onFault!('term-cs-1', { kind: 'startup_failed', line: LINE });
    expect(onFailure).toHaveBeenCalledWith('cs-1', LINE);
    expect(getSession('cs-1')?.interruption ?? null).toBeNull();
  });

  it('ignores the same words in a Codex that is working, and in a Claude session', () => {
    onFailure.mockClear();
    start('cs-2', 'codex');
    handleEvent({ session_id: 'cs-2', hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT, prompt: 'go' });
    hooks.onFault!('term-cs-2', { kind: 'startup_failed', line: LINE });
    start('cs-3', 'claude');
    hooks.onFault!('term-cs-3', { kind: 'startup_failed', line: LINE });
    expect(onFailure).not.toHaveBeenCalled();
    expect(getSession('cs-2')?.interruption ?? null).toBeNull();
  });

  it('shows a failure on the card until the next hook', () => {
    start('cs-4', 'codex');
    markSessionStartupFailed('cs-4', LINE, true);
    expect(getSession('cs-4')?.startupError).toMatchObject({ line: LINE, retried: true });
    handleEvent({ session_id: 'cs-4', hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT, prompt: 'hi' });
    expect(getSession('cs-4')?.startupError ?? null).toBeNull();
  });
});

describe('a limit read off the terminal, and the turn that finished anyway (Jan 1 2027)', () => {
  const LIMIT = { kind: 'usage_limit', line: "■ You've hit your usage limit." };
  const running = (id: string, command: string, cli_source?: string) => {
    start(id, command);
    handleEvent({ session_id: id, hook_event_name: EVENT_TYPES.USER_PROMPT_SUBMIT, prompt: 'go', cli_source });
    hooks.onFault!(`term-${id}`, LIMIT);
    expect(getSession(id)?.interruption).toBeTruthy();
  };

  it('a Codex turn that ends with an answer clears it: a failed Codex turn sends no Stop', () => {
    running('lim-1', 'codex', 'codex');
    handleEvent({ session_id: 'lim-1', hook_event_name: EVENT_TYPES.STOP, cli_source: 'codex', response: 'Here is the plan for usage limit alerts.' });
    expect(getSession('lim-1')?.interruption ?? null).toBeNull();
  });

  it('keeps it when Codex gave no answer, or the answer is the limit itself', () => {
    running('lim-2', 'codex', 'codex');
    handleEvent({ session_id: 'lim-2', hook_event_name: EVENT_TYPES.STOP, cli_source: 'codex' });
    expect(getSession('lim-2')?.interruption).toBeTruthy();
    running('lim-3', 'codex', 'codex');
    handleEvent({ session_id: 'lim-3', hook_event_name: EVENT_TYPES.STOP, cli_source: 'codex', response: LIMIT.line.slice(2) });
    expect(getSession('lim-3')?.interruption).toBeTruthy();
  });

  it('keeps it on a Claude Stop, which can also end a turn that failed', () => {
    running('lim-4', 'claude');
    handleEvent({ session_id: 'lim-4', hook_event_name: EVENT_TYPES.STOP, last_assistant_message: 'Let me look at that file.' });
    expect(getSession('lim-4')?.interruption).toBeTruthy();
  });
});
