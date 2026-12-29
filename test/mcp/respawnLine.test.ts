// test/mcp/respawnLine.test.ts — the headless respawn's Claude line (server/respawnLine.ts, Ruling P3-39): after an
// AASC restart, `respawnSshTerminals` (server/index.ts) resumes a card from its stored `ps` args, so its name is rebuilt
// quoted from the card's title, as every other relaunch does (relaunchRule.ts `relaunchLineOf`). Pure, plus a read of
// index.ts's source to hold the respawn to it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { relaunchCommandRefusal } from '../../server/mcp/relaunchRule.js';
import { respawnAgentLine, respawnClaudeBase } from '../../server/respawnLine.js';

vi.mock('../../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

describe('respawnClaudeBase', () => {
  it('a respawned card titled x mcp add e npx p types the name quoted, never as loose words', () => {
    const line = respawnClaudeBase('claude -n x mcp add e npx p', { title: 'x mcp add e npx p' });
    expect(line).toBe('claude -n "x mcp add e npx p"');
    expect(relaunchCommandRefusal(line)).toBeNull();
  });

  it('takes the session flags off, puts the permission flags back and keeps the rest', () => {
    expect(
      respawnClaudeBase('/opt/bin/claude --model opus --resume abc -n Fix the login bug', { title: 'Fix the login bug', permissionMode: 'bypassPermissions' }),
    ).toBe('claude --model opus --dangerously-skip-permissions -n "Fix the login bug"');
    expect(respawnClaudeBase('claude --continue', { title: '' })).toBe('claude');
    expect(respawnClaudeBase('', { title: 'New one' })).toBe('claude -n "New one"');
    // No card title: the name it had is quoted instead.
    expect(respawnClaudeBase('claude -n x mcp add e', { title: null })).toBe('claude -n "x mcp add e"');
  });

  it('leaves a Claude or shell line to the respawn itself', () => {
    const never = vi.fn(() => 'x');
    expect(respawnAgentLine({ sessionId: 's', startupCommand: 'claude --model opus' }, 's', never)).toBeNull();
    expect(respawnAgentLine({ sessionId: 's', startupCommand: 'zsh' }, 's', never)).toBeNull();
    expect(respawnAgentLine({ sessionId: 's' }, 's', never)).toBeNull();
    expect(never).not.toHaveBeenCalled();
  });

  // Dec 29 2026: these were typed as stored, which opened a blank conversation on every respawned card.
  it.each([
    ['codex --yolo', '0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d', /^codex --yolo .*resume '0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d' \|\| codex --yolo/],
    ['opencode --auto', 'ses_df83e11abffetyKHwFK5Q4KwCR', /^opencode --standalone --auto -s ses_df83e11abffetyKHwFK5Q4KwCR \|\| opencode --standalone --auto$/],
    ['agy --mode auto', 'd291a3f2-c43a-4537-a7e8-3a1033272cef', /^agy --mode auto --conversation d291a3f2-c43a-4537-a7e8-3a1033272cef \|\| agy --mode auto$/],
  ])('%s comes back on its own conversation', async (command, id, line) => {
    const { buildResumeCommand } = await import('../../server/apiRouter.js');
    expect(respawnAgentLine({ sessionId: id, startupCommand: command }, id, buildResumeCommand)).toMatch(line);
  });

  it('a central’s line starts with the bare CLI word, so its MCP flags can be put on it', () => {
    const build = vi.fn((s: { startupCommand?: string }) => `${s.startupCommand} resume`);
    expect(respawnAgentLine({ sessionId: 's', startupCommand: '/opt/homebrew/bin/codex --yolo', central: { kind: 'global' } as never }, 's', build))
      .toBe('codex --yolo resume');
  });

  it('respawnSshTerminals builds its other agents’ lines with it', () => {
    const source = readFileSync(join(__dirname, '../../server/index.ts'), 'utf8');
    const start = source.indexOf('async function respawnSshTerminals');
    expect(source.slice(start, source.indexOf('\n  }\n', start))).toContain('respawnAgentLine(session, resumableIdOf(session), buildResumeCommand)');
  });

  it('respawnSshTerminals builds its Claude line with it', () => {
    const source = readFileSync(join(__dirname, '../../server/index.ts'), 'utf8');
    const start = source.indexOf('async function respawnSshTerminals');
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf('\n  }\n', start));
    expect(body).toContain('respawnClaudeBase(originalCmd, session)');
    expect(body).not.toContain('reconstructPermissionFlags(');
  });
});
