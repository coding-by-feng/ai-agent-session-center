// apiKeyEnv.test.ts — a session's own API key never reaches another company's agent (Dec 29 2026).
import { describe, expect, it } from 'vitest';
import { relaunchApiKey } from '../server/apiKeyEnv.js';

describe('relaunchApiKey', () => {
  it('goes back to the agent it was given for', () => {
    expect(relaunchApiKey({ cliSource: 'codex' }, 'codex resume x', 'k', 'OPENAI_API_KEY')).toEqual({ apiKey: 'k', apiKeyEnv: 'OPENAI_API_KEY' });
    expect(relaunchApiKey({ cliSource: 'claude' }, 'claude', 'k', 'ANTHROPIC_API_KEY')).toEqual({ apiKey: 'k', apiKeyEnv: 'ANTHROPIC_API_KEY' });
  });
  it('stays behind when Codex was started later in a terminal whose key was Claude’s', () => {
    expect(relaunchApiKey({ cliSource: 'codex' }, 'codex resume x', 'k', 'ANTHROPIC_API_KEY')).toEqual({});
  });
  it('stays behind on a switch to another agent', () => {
    expect(relaunchApiKey({ cliSource: 'claude' }, 'opencode', 'k', 'ANTHROPIC_API_KEY')).toEqual({});
  });
});
