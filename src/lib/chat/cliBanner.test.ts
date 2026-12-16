import { describe, expect, it } from 'vitest';
import { parseCliBanner, startCardState, startupErrorOf } from './cliBanner';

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

  // Dec 17 2026: AASC's built-in centrals start in "…/Application Support/…", a folder with a space.
  it('reads a folder with a space in it', () => {
    expect(parseCliBanner(['>_ OpenAI Codex (v0.190.0)', '   ~/Library/Application Support/ai-agent-session-center/builtin/global']).folder)
      .toBe('~/Library/Application Support/ai-agent-session-center/builtin/global');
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

// Dec 17 2026: a Codex central sat on "Starting Codex…" for good. Its banner had scrolled out of the 40 lines the phone
// reads (an AASC central prints more at start-up), while the Mac already had it Idle: the Mac sees Codex's `›` input
// row (codexReadyWatch) or a hook. Leaving `connecting` is the ready signal; the banner only fills in the details.
describe('startCardState', () => {
  it('is ready once the Mac has the session out of connecting, banner or not', () => {
    expect(startCardState({ agent: null, version: null, folder: null }, 'idle')).toBe('ready');
    expect(startCardState({ agent: null, version: null, folder: null }, 'waiting')).toBe('ready');
    expect(startCardState({ agent: 'Codex', version: '0.190.0', folder: null }, 'idle')).toBe('ready');
  });

  it('is starting while the Mac still has it connecting, even with a banner on screen', () => {
    expect(startCardState({ agent: 'Codex', version: null, folder: null }, 'connecting')).toBe('starting');
    expect(startCardState({ agent: null, version: null, folder: null }, 'connecting')).toBe('starting');
  });
});
