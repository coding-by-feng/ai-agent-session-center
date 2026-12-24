// test/agentPlace.test.ts — where a terminal's agent runs (Dec 24 2026).
// AASC types a prompt only while an agent takes it: a shell would run the text as a command. A session opened over SSH,
// or inside tmux, only ever shows `ssh` or `tmux` in front, so its screen has to say whether the agent is still there.
// The tmux screens are real (tmux 3.6a around Claude Code 2.1.357, recorded against a local stand-in model).
import { describe, it, expect } from 'vitest';
import { agentPlace, behindOnScreen } from '../server/agentPlace.js';
import { agentScreen as screen, plainScreen as rowsOf } from './helpers/agentScreens.js';

describe('the program in front of the terminal', () => {
  it.each(['claude', '2.1.357', 'codex', 'opencode', '/opt/homebrew/bin/claude'])('%s is an agent', (name) => {
    expect(agentPlace(name)).toBe('here');
  });

  it.each(['ssh', 'mosh-client', 'tmux', 'tmux: client', 'screen', '/usr/bin/ssh', 'SSH'])('%s shows another terminal: an agent may be behind it', (name) => {
    expect(agentPlace(name)).toBe('behind');
  });

  it.each(['zsh', '-zsh', 'bash', 'vim', 'sshd', 'ssh-agent', 'less', '', null, undefined])('%j is no agent', (name) => {
    expect(agentPlace(name)).toBe('none');
  });
});

describe('what a terminal behind ssh or tmux shows', () => {
  it.each(['tmux-claude', 'tmux-claude-typed', 'tmux-claude-question', 'claude-empty', 'claude-busy-typed', 'claude-permission', 'codex-empty', 'codex-approval'])(
    'the agent: %s', (name) => {
      expect(behindOnScreen(screen(name))).toBe('agent');
    });

  it.each(['tmux-shell', 'tmux-claude-left'])('a shell under tmux’s status line: %s', (name) => {
    expect(behindOnScreen(screen(name))).toBe('shell');
  });

  it.each([
    'kason@vps:~$', 'root@vps:/srv/app#', 'vps%', '➜  site git:(main) ✗', '~/site main ❯', 'PS C:\\Users\\k>', 'λ', '[deploy@web-1 ~]$ ',
  ])('a shell waiting for a command: %s', (prompt) => {
    expect(behindOnScreen(rowsOf('Last login: Thu Dec 24 12:00:01 2026', 'Resume this session with:', prompt, '', ''))).toBe('shell');
  });

  it('neither, while something else draws or nothing can be read', () => {
    expect(behindOnScreen(rowsOf('Connecting to vps…'))).toBe('unclear');
    expect(behindOnScreen(rowsOf('kason@vps’s password:'))).toBe('unclear');
    expect(behindOnScreen(rowsOf('', '', ''))).toBe('unclear');
    expect(behindOnScreen(null)).toBe('unclear');
  });
});
