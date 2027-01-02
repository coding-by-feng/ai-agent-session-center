import { describe, expect, it } from 'vitest';
import { cliChoices } from '../hooks/setupChoices.js';

const values = (c: ReturnType<typeof cliChoices>) => c.options.map((o) => o.value.join('+'));

describe("the setup wizard's agent question", () => {
  it('offers each set once, with all four agents under All', () => {
    const c = cliChoices(undefined, 'darwin');
    expect(values(c)).toEqual(['claude', 'claude+codex', 'claude+codex+opencode+antigravity']);
    expect(c.current).toBe(0);
  });

  // Jan 2 2027: pressing Enter through a second setup switched OpenCode and Antigravity off; a list of three crashed it.
  it('keeps what is switched on now when the person just presses Enter', () => {
    for (const on of [['claude'], ['codex', 'claude'], ['claude', 'codex', 'opencode', 'antigravity'], ['claude', 'opencode', 'antigravity'], ['codex']]) {
      const c = cliChoices(on, 'darwin');
      expect([...c.options[c.current].value].sort(), on.join()).toEqual([...on].sort());
      expect(new Set(values(c)).size).toBe(c.options.length);
    }
  });

  it('offers no OpenCode or Antigravity on Windows, where their hooks are not installed', () => {
    expect(values(cliChoices(['claude'], 'win32'))).toEqual(['claude', 'claude+codex']);
  });

  it('treats a damaged setting like a first setup', () => {
    expect(cliChoices('claude' as never, 'darwin').current).toBe(0);
    expect(cliChoices([], 'darwin').current).toBe(0);
    // Only the agents it knows: these names end up on a command line.
    expect(values(cliChoices(['claude; echo hi', 'toString', 'codex'] as never, 'darwin')).at(-1)).toBe('codex');
  });
});
