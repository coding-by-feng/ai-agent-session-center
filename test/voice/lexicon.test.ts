// lexicon.test.ts — the words a person types that speech-to-text has never heard of (Dec 8 2026).
import { describe, it, expect } from 'vitest';
import { mineLexicon, shapeOf } from '../../server/voice/lexicon.js';

const DICT = new Set(['open', 'the', 'session', 'queue', 'test', 'tests', 'please', 'manager', 'agent', 'build', 'check']);
const isWord = (w: string) => DICT.has(w);

describe('shapeOf', () => {
  it.each([
    ['agent-manager', 'identifier'],
    ['useVoiceCallStore', 'identifier'],
    ['session_queues', 'identifier'],
    ['voice.json', 'identifier'],
    ['AASC', 'identifier'],
    ['e2e', 'identifier'],
    ['cyberdrome', 'plain'],
  ])('%s is %s', (token, shape) => {
    expect(shapeOf(token, isWord)).toBe(shape);
  });

  it.each(['session', 'API', 'ok', 'sk-proj-abc', 'ghp_x1y2', 'deadbeefcafe', '2026', '1.2.3', 'port3333', 'x'.repeat(40)])(
    'leaves out %s (a dictionary word, a common acronym, a key, a hash, a number or too long)',
    (token) => {
      expect(shapeOf(token, isWord)).toBeNull();
    },
  );

  it('a plain word in another form of a dictionary word is not vocabulary, nor a shouted word', () => {
    const dict = new Set(['feature', 'complete', 'include', 'early', 'new', 'test', 'it']);
    for (const w of ['features', 'completed', 'including', 'earlier', 'newest', 'TEST', 'IT']) expect(shapeOf(w, (x) => dict.has(x))).toBeNull();
  });

  it('using is a form of use, not vocabulary', () => {
    expect(shapeOf('using', (x) => x === 'use')).toBeNull();
  });

  it('without a word list, a plain word is never vocabulary', () => {
    expect(shapeOf('cyberdrome', () => true)).toBeNull();
  });
});

describe('mineLexicon', () => {
  it('ranks by how many prompts typed a term, keeps its usual spelling, and drops one-offs', () => {
    const terms = mineLexicon([
      'open agent-manager and run e2e',
      'check AASC in agent-manager, agent-manager again',
      'AASC queue for Agent-Manager; run e2e',
      'once: zorblax-thing',
    ], isWord);
    expect(terms).toEqual([
      { term: 'agent-manager', count: 3 },
      { term: 'AASC', count: 2 },
      { term: 'e2e', count: 2 },
    ]);
  });

  it('never mines a path, a URL, an email address, a tag, a harness row or an AASC envelope', () => {
    const prompts = [
      'write to some.one@mail-host.com and <pasted_content id="x"> </pasted_content>',
      'see /Users/me/secret-folder/notes-file.md and https://example.test/private-page',
      'see ~/work/hidden-name/x and src/lib/other-name.ts',
      '<system-reminder> harness-only-word harness-only-word',
      '[AASC · voice abc] envelope-word envelope-word',
    ];
    expect(mineLexicon([...prompts, ...prompts], isWord)).toEqual([]);
  });

  it('a plain word is a typo when its one-edit dictionary neighbour is typed at least as often; a name is kept', () => {
    const dict = new Set(['separate', 'wheat', 'the']);
    const prompts = [
      ...Array(3).fill('keep them seperate'), ...Array(5).fill('a separate one'),
      ...Array(3).fill('post on wechat'), 'the wheat',
    ];
    expect(mineLexicon(prompts, (w) => dict.has(w)).map((t) => t.term)).toEqual(['wechat']);
  });

  it('keeps a name before a possessive, and drops a contraction', () => {
    expect(mineLexicon(["XClaude's queue", 'XClaude now', "doesn't", "doesn't"], () => true).map((t) => t.term)).toEqual(['XClaude']);
  });

  it('needs a plain word three times, since "not in the dictionary" also catches typos', () => {
    expect(mineLexicon(['cyberdrome', 'cyberdrome'], isWord)).toEqual([]);
    expect(mineLexicon(['cyberdrome', 'cyberdrome', 'the cyberdrome'], isWord)).toEqual([{ term: 'cyberdrome', count: 3 }]);
  });
});
