import { describe, expect, it } from 'vitest';
import { CENTRAL_NAME_MAX, centralName, centralNameFrom, centralNameKey, freeCentralName, nextGlobalName } from './centralName';

describe('centralName', () => {
  it.each([['Content', 'Content'], ['  Two   words ', 'Two words'], ['研究 中心', '研究 中心'], ['R&D (v2.1)', 'R&D (v2.1)']])('%j is %j', (text, name) => {
    expect(centralName(text)).toBe(name);
  });
  it.each(['', '   ', 'x'.repeat(41), 'a"b', 'a]b', '★ x', 'a​b', 'a‮b', '-flag', 'a<b>', 'a`b', 'a/b', 'a\u0007b', 7, null])('%j is none', (text) => {
    expect(centralName(text)).toBeNull();
  });
  it('a line break is a space, never a second line', () => expect(centralName('a\nb')).toBe('a b'));
});

describe('centralNameFrom', () => {
  it('takes what a name can hold from a title', () => {
    expect(centralNameFrom('Global Central Control')).toBe('Global Central Control');
    expect(centralNameFrom('★ "Main" [ops]')).toBe('Main ops');
    expect(centralNameFrom('x'.repeat(80))).toBe('x'.repeat(CENTRAL_NAME_MAX));
    expect(centralNameFrom('★★')).toBeNull();
  });
});

describe('freeCentralName', () => {
  it('is the same name whatever its case or width, and adds the next free number', () => {
    const taken = new Set([centralNameKey('content'), centralNameKey('CONTENT 2')]);
    expect(freeCentralName('Ｃontent', taken)).toBe('Ｃontent 3');
    expect(freeCentralName('News', taken)).toBe('News');
    const long = 'x'.repeat(CENTRAL_NAME_MAX);
    expect(freeCentralName(long, new Set([long]))).toBe(`${'x'.repeat(CENTRAL_NAME_MAX - 2)} 2`);
  });
});

describe('nextGlobalName (Dec 16 2026: another Global from the CENTRAL frame)', () => {
  it('numbers from 2, skips held names in any case, and ignores unnamed centrals', () => {
    expect(nextGlobalName([])).toBe('Global 2');
    expect(nextGlobalName(['Global Central', null, undefined])).toBe('Global 2');
    expect(nextGlobalName(['Global Central', 'global 2', 'Global 3'])).toBe('Global 4');
    expect(nextGlobalName(['Global 3'])).toBe('Global 2');
  });
});
