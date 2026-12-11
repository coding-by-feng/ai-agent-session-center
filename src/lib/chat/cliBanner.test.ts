import { describe, expect, it } from 'vitest';
import { parseCliBanner, startupErrorOf } from './cliBanner';

describe('parseCliBanner', () => {
  it('reads Codex’s plain banner', () => {
    expect(parseCliBanner(['', '>_ OpenAI Codex (v0.175.0)', '   ~/Documents/claude/aasc/public/website', '', '────────'])).toEqual({
      agent: 'Codex', version: '0.175.0', folder: '~/Documents/claude/aasc/public/website',
    });
  });

  it('reads Codex’s boxed banner, skipping the model row', () => {
    expect(parseCliBanner([
      '╭──────────────────────────────────────╮',
      '│ >_ OpenAI Codex (v0.180.1)           │',
      '│ model:     gpt-5.5   /model to change │',
      '│ directory: ~/code/app                │',
      '╰──────────────────────────────────────╯',
    ])).toEqual({ agent: 'Codex', version: '0.180.1', folder: '~/code/app' });
  });

  it('reads Claude Code’s banner and ignores its /help tip', () => {
    expect(parseCliBanner(['✻ Welcome to Claude Code!', '/help for help, /status for your current setup', 'cwd: /Users/me/project'])).toEqual({
      agent: 'Claude Code', version: null, folder: '/Users/me/project',
    });
  });

  it('leaves out what it cannot read', () => {
    expect(parseCliBanner(['$ ls', 'README.md'])).toEqual({ agent: null, version: null, folder: null });
  });
});

describe('startupErrorOf', () => {
  it('finds Codex’s start-up failure and says the call once', () => {
    expect(startupErrorOf([
      '>_ OpenAI Codex (v0.175.0)',
      '› Error: account/read failed: account/read failed: workspace routing discovery timed out (code -32603)',
      'e2e/3434/4040',
    ])).toBe('account/read failed: workspace routing discovery timed out (code -32603)');
  });

  it('is null on a healthy start', () => {
    expect(startupErrorOf(['>_ OpenAI Codex (v0.175.0)', '~/x'])).toBeNull();
  });
});
