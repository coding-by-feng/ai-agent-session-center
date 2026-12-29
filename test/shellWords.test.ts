// shellWords.test.ts — a stored launch line (`ps` args, quotes gone) is typed as words, never as shell code (Dec 29 2026).
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { shellReadsMore, typedAsWords } from '../server/shellWords.js';
import { relaunchLineOf } from '../server/mcp/relaunchRule.js';
import { buildResumeCommand, buildStartupLaunchCommand } from '../server/apiRouter.js';
import { withoutOpeningPrompt } from '../src/lib/agentKinds.js';

const ID = '11111111-2222-3333-4444-555555555555';

/** The words a real zsh passes to the agent, whose name is replaced by a function that only prints them. */
const argv = (line: string): string[] =>
  execFileSync('/bin/sh', ['-c', `claude() { printf '%s\\n' "$@"; }; codex() { printf '%s\\n' "$@"; }; ${line}`], { encoding: 'utf8' })
    .split('\n').slice(0, -1);

describe('typedAsWords', () => {
  it.each([
    'claude Translate `echo ran` now',
    'claude Translate $(echo ran) now',
    'claude Translate; echo ran',
    'claude Translate && echo ran | cat > x',
    "codex it's `echo ran` here",
    'codex say "hi $(echo ran)"',
  ])('%s reaches the agent word for word, and none of it runs', (line) => {
    expect(argv(typedAsWords(line))).toEqual(line.split(' ').slice(1));
  });

  it('leaves a line alone that a shell reads as words, or that isn’t an agent’s', () => {
    for (const line of [
      'claude --model opus --permission-mode plan',
      `claude 'Translate \`x\`; $(y)' --model opus`,
      `claude --resume '${ID}' || claude`,
      `claude --model opus --resume '${ID}' || claude --model opus`,
      `claude --resume '${ID}' || claude --continue`,
      'cd ~/x && npm start',
    ]) expect(typedAsWords(line)).toBe(line);
  });

  it('a prompt that ends like AASC’s own fallback is still only words', () => {
    expect(argv(typedAsWords('claude do `echo ran` || claude'))).toEqual(['do', '`echo', 'ran`', '||', 'claude']);
  });

  it('an open quote counts as more than words', () => {
    expect(shellReadsMore("claude it's here")).toBe(true);
    expect(shellReadsMore("claude 'it is' here")).toBe(false);
  });
});

describe('every relaunch types a stored popup line safely', () => {
  const popup = 'Translate this: `touch /tmp/x` and $(id); it’s done';
  it('reconnect, restore and resume, for Claude and Codex', () => {
    for (const cli of ['claude', 'codex']) {
      const stored = `${cli} ${popup}`;
      for (const line of [
        relaunchLineOf(stored, 'A title'),
        buildStartupLaunchCommand(stored, 'A title')!,
        buildResumeCommand({ startupCommand: stored }, 'term-1'),
        buildResumeCommand({ startupCommand: stored }, ID).split(' || ')[0],
      ]) expect(shellReadsMore(line), line).toBe(false);
    }
  });

  it('OpenCode and Antigravity come back without the prompt they opened with', () => {
    expect(relaunchLineOf(`opencode --standalone -s ses_1 --prompt ${popup}`, null)).toBe('opencode --standalone -s ses_1');
    expect(buildStartupLaunchCommand(`agy --mode plan --prompt-interactive ${popup}`, null)).toBe('agy --mode plan');
    expect(withoutOpeningPrompt('agy --prompt-interactive=x y')).toBe('agy');
    expect(withoutOpeningPrompt('claude --prompt x')).toBe('claude --prompt x');
  });

  it('a Codex prompt that says “fork” inside its quotes keeps them closed', () => {
    const line = buildResumeCommand({ startupCommand: `codex 'Translate fork '\\''$(id)'\\'' x'` }, ID);
    expect(shellReadsMore(line.split(' || ')[0])).toBe(false);
  });
});
