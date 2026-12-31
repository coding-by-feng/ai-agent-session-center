import { describe, it, expect } from 'vitest';
import {
  ANSWER_LANGUAGES, answerLanguageChoice, carriedLanguages, cleanLanguage, cleanLanguages, languageForTag,
  otherLanguage, pickAnswerLanguage, searchLanguages, systemAnswerLanguages,
} from './answerLanguages';

describe('answerLanguages', () => {
  it('has distinct names and tags', () => {
    expect(new Set(ANSWER_LANGUAGES.map((l) => l.name)).size).toBe(ANSWER_LANGUAGES.length);
    expect(new Set(ANSWER_LANGUAGES.map((l) => l.tag)).size).toBe(ANSWER_LANGUAGES.length);
    expect(ANSWER_LANGUAGES.every((l) => cleanLanguage(l.name) === l.name)).toBe(true);
  });

  it.each([
    [['es-MX'], ['Español']],
    [['en-US'], ['English']],
    [['en-US', 'zh-Hans-NZ'], ['English', '简体中文']],
    [['zh-TW', 'en'], ['繁體中文', 'English']],
    [['pt-BR', 'pt-PT'], ['Português (Brasil)', 'Português']],
    [['en-GB', 'en-US', 'en'], ['English']],
    [['nb-NO', 'nn-NO'], ['Norsk']],
    [[], ['English']],
    [['C', '*', ''], ['English']],
  ])('a computer set to %j starts with %j', (tags, names) => {
    expect(systemAnswerLanguages(tags)).toEqual(names);
  });

  it('names a language that is not listed by its own name', () => {
    expect(languageForTag('ca-ES')?.toLowerCase()).toBe('català');
    expect(languageForTag('zz')).toBeNull();
  });

  it('keeps names to one clean line within the route’s cap', () => {
    expect(cleanLanguage('  Klingon\n(formal)  ')).toBe('Klingon (formal)');
    expect(cleanLanguage('x'.repeat(200))).toHaveLength(64);
    expect(cleanLanguage(7)).toBe('');
    expect(cleanLanguages(['English', 'English', ' ', 'Deutsch', 'Français'])).toEqual(['English', 'Deutsch']);
    expect(cleanLanguages('English')).toEqual([]);
  });

  it('follows the system until something is picked, and never selects a language without a button', () => {
    expect(answerLanguageChoice({ languages: [], selected: '' }, ['de-DE'])).toEqual({ languages: ['Deutsch'], selected: 'Deutsch' });
    expect(answerLanguageChoice({ languages: ['English', '简体中文'], selected: 'Deutsch' }).selected).toBe('English');
  });

  it('gives a new language the place of the one not in use', () => {
    const one = { languages: ['English'], selected: 'English' };
    const two = pickAnswerLanguage(one, '简体中文');
    expect(two).toEqual({ languages: ['English', '简体中文'], selected: '简体中文' });
    expect(pickAnswerLanguage(two, 'English')).toEqual({ languages: ['English', '简体中文'], selected: 'English' });
    expect(pickAnswerLanguage(two, 'Deutsch')).toEqual({ languages: ['Deutsch', '简体中文'], selected: 'Deutsch' });
    expect(pickAnswerLanguage(two, '  ')).toBe(two);
    expect(otherLanguage(two)).toBe('English');
    expect(otherLanguage(one)).toBe('English');
  });

  it('finds a language by its own or its English name, whatever the accents', () => {
    expect(searchLanguages('espan').map((l) => l.name)).toEqual(['Español']);
    expect(searchLanguages('chinese').map((l) => l.name)).toEqual(['简体中文', '繁體中文']);
    expect(searchLanguages('  ')).toHaveLength(ANSWER_LANGUAGES.length);
    expect(searchLanguages('klingon')).toEqual([]);
  });

  describe('carriedLanguages', () => {
    it('keeps what was saved, with the old default for what was not', () => {
      expect(carriedLanguages({ native: 'Français', learning: 'Deutsch' })).toEqual({ languages: ['Deutsch', 'Français'], selected: 'Français' });
      expect(carriedLanguages({ native: 'Français' })).toEqual({ languages: ['English', 'Français'], selected: 'Français' });
    });
    it('keeps what the last popup used for someone who never set any', () => {
      expect(carriedLanguages({}, { nativeLanguage: '简体中文', learningLanguage: 'English' })).toEqual({ languages: ['English', '简体中文'], selected: '简体中文' });
    });
    it('assumes nothing for someone who never used it', () => {
      expect(carriedLanguages({}, null)).toBeNull();
      expect(carriedLanguages({}, { nativeLanguage: '', learningLanguage: '' })).toBeNull();
    });
  });
});
