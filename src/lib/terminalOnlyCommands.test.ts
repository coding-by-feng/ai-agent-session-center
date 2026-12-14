import { describe, it, expect } from 'vitest';
import { isTerminalOnlyCommand, slashCommandName } from './terminalOnlyCommands';

describe('slashCommandName', () => {
  it('reads the command name of a one-line slash command', () => {
    expect(slashCommandName('/mcp')).toBe('mcp');
    expect(slashCommandName('  /MCP list ')).toBe('mcp');
    expect(slashCommandName('/plugin:thing arg')).toBe('plugin:thing');
  });

  it('is null for prose, a multi-line message and a path', () => {
    expect(slashCommandName('fix /mcp')).toBeNull();
    expect(slashCommandName('/mcp\nand more')).toBeNull();
    expect(slashCommandName('/Users/me/file.ts')).toBeNull();
    expect(slashCommandName('/')).toBeNull();
  });
});

describe('isTerminalOnlyCommand', () => {
  it('sends Claude screens to the terminal', () => {
    for (const c of ['/mcp', '/config', '/login', '/permissions', '/resume', '/agents', '/hooks', '/doctor']) {
      expect(isTerminalOnlyCommand(c, 'claude')).toBe(true);
    }
  });

  it('keeps turn-starting commands and skills in the chat', () => {
    for (const c of ['/clear', '/compact', '/model', '/effort', '/review', '/my-skill', 'hello']) {
      expect(isTerminalOnlyCommand(c, 'claude')).toBe(false);
    }
  });

  it('has its own list for Codex, and none for an unknown CLI', () => {
    expect(isTerminalOnlyCommand('/approvals', 'codex')).toBe(true);
    expect(isTerminalOnlyCommand('/approvals', 'claude')).toBe(false);
    expect(isTerminalOnlyCommand('/mcp', null)).toBe(false);
  });
});
