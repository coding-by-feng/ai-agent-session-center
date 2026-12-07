// contextPack.test.ts — the words a voice call should expect, and where they go (Dec 8 2026).
import { describe, it, expect } from 'vitest';
import {
  BRIEFING_LEXICON_MAX, briefingLexicon, dictationPrompt, instructionsVocabulary, packTerms,
} from '../../server/voice/contextPack.js';
import { frontInstructions, sessionInstructions } from '../../server/voice/voiceText.js';
import { briefing } from '../../server/voice/voiceContext.js';

describe('packTerms', () => {
  it('orders corrections, names, the typed lexicon, then skills, each once', () => {
    const terms = packTerms({
      corrections: ['agent-manager'],
      names: ['Content Central', 'Agent-Manager', 'website'],
      lexicon: ['e2e', 'AASC', 'website'],
      skills: ['rar', 'e2e'],
    }, 1_000);
    expect(terms).toEqual(['agent-manager', 'Content Central', 'website', 'e2e', 'AASC', 'rar']);
  });

  it('stops at the budget, keeping what comes first, and skips a title that is a sentence', () => {
    const long = 'Fix the thing where the queue tab forgets what I typed after a restart';
    const terms = packTerms({ corrections: ['AASC'], names: [long, 'website'], lexicon: ['cyberdrome'], skills: ['x'.repeat(30)] }, 22);
    expect(terms).toEqual(['AASC', 'website']);
    expect(terms.join(', ').length).toBeLessThanOrEqual(22);
  });

  it('strips quotes and control characters from a term', () => {
    expect(packTerms({ corrections: [], names: ['say "hi"\u0007 now'], lexicon: [], skills: [] }, 100)).toEqual(['say hi now']);
  });
});

describe('where the words go', () => {
  it('the voice: a language line when pinned, then the words to expect', () => {
    expect(instructionsVocabulary([], 'auto')).toBe('');
    expect(instructionsVocabulary([], 'zh')).toContain('Mandarin Chinese');
    const text = instructionsVocabulary(['AASC', 'agent-manager'], 'en');
    expect(text.split('\n')[0]).toBe('The user speaks English.');
    expect(text).toContain('AASC, agent-manager');
    expect(frontInstructions(text).endsWith(text)).toBe(true);
    expect(sessionInstructions('My session', text).endsWith(text)).toBe(true);
    expect(frontInstructions()).not.toContain('Words and names');
  });

  it('dictation: a glossary line', () => {
    expect(dictationPrompt([])).toBe('');
    expect(dictationPrompt(['AASC', 'e2e'])).toBe('Glossary: AASC, e2e.');
  });

  it('the central: the typed words, kept short, in the briefing', () => {
    const line = briefingLexicon(Array.from({ length: 200 }, (_, i) => `term-${i}`));
    expect(line.length).toBeLessThan(BRIEFING_LEXICON_MAX + 120);
    const text = briefing({ request: 'run e2e', sessions: [], skills: [], now: 0, lexicon: briefingLexicon(['cyberdrome']) });
    expect(text).toContain('Words this person often types');
    expect(text).toContain('cyberdrome');
    expect(briefingLexicon([])).toBe('');
  });
});
