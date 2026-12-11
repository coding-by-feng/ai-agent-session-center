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
