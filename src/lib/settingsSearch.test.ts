import { describe, it, expect } from 'vitest';
import { matchesQuery, queryWords } from './settingsSearch';

describe('settings search (Dec 15 2026)', () => {
  it('matches every word, in any order and case, across the whole section text', () => {
    const text = 'VOICE CALLS\n Talk to AASC. OpenAI API key  [sk-…]';
    expect(matchesQuery(text, queryWords('voice key'))).toBe(true);
    expect(matchesQuery(text, queryWords('KEY openai'))).toBe(true);
    expect(matchesQuery(text, queryWords('voice google'))).toBe(false);
  });
  it('a blank query matches everything', () => {
    expect(queryWords('   ')).toEqual([]);
    expect(matchesQuery('anything', [])).toBe(true);
  });
});
