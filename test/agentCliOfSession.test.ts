// Which agent a card runs, for the parts of the server that act on one agent (a call's command list, an AI popup, a
// restart's words): any of the four, where "not Codex, so Claude" used to be assumed.
import { describe, it, expect } from 'vitest';
import type { Session } from '../src/types/session.js';
import { agentKindOfSession } from '../server/agentCli.js';

const card = (over: Partial<Session>) => over as Session;

describe('agentKindOfSession', () => {
  it('goes by what the card’s hooks say, whatever the launch line is', () => {
    expect(agentKindOfSession(card({ cliSource: 'opencode', startupCommand: 'claude' }))).toBe('opencode');
    expect(agentKindOfSession(card({ cliSource: 'Antigravity' }))).toBe('antigravity');
    expect(agentKindOfSession(card({ cliSource: 'codex', sshCommand: 'claude' }))).toBe('codex');
  });

  it('else by the launch line', () => {
    expect(agentKindOfSession(card({ startupCommand: '/opt/homebrew/bin/agy --mode plan' }))).toBe('antigravity');
    expect(agentKindOfSession(card({ sshConfig: { command: 'opencode --standalone' } as Session['sshConfig'] }))).toBe('opencode');
  });

  it('is undefined for a shell or an agent AASC doesn’t know', () => {
    expect(agentKindOfSession(card({ startupCommand: 'zsh' }))).toBeUndefined();
    expect(agentKindOfSession(card({ cliSource: 'mystery', startupCommand: 'node x.js' }))).toBeUndefined();
  });
});
