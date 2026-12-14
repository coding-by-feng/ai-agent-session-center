import { describe, it, expect } from 'vitest';
import { en } from './en';
import zhCN from './zh-CN';
import {
  LANGUAGES,
  LOADERS,
  formatMessage,
  matchLanguage,
  resolveLanguage,
  systemLanguage,
  translate,
  type MessageKey,
} from './index';

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('message tables', () => {
  it('zh-CN has every English key and no key of its own', () => {
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(en).sort());
  });

  it('keeps every {placeholder} through translation', () => {
    for (const [key, text] of Object.entries(zhCN)) {
      expect(placeholders(text), key).toEqual(placeholders(en[key as MessageKey]));
    }
  });

  it('has a loader for every language but English', () => {
    const others = LANGUAGES.map((l) => l.id).filter((id) => id !== 'en').sort();
    expect(Object.keys(LOADERS).sort()).toEqual(others);
  });

  it('the zh-CN loader returns the table', async () => {
    await expect(LOADERS['zh-CN']()).resolves.toEqual(zhCN);
  });
});

describe('matchLanguage / systemLanguage', () => {
  it.each([
    ['en', 'en'], ['en-NZ', 'en'], ['EN-us', 'en'],
    ['zh', 'zh-CN'], ['zh-CN', 'zh-CN'], ['zh-Hans', 'zh-CN'], ['zh-Hans-CN', 'zh-CN'], ['zh-SG', 'zh-CN'],
  ])('%s → %s', (tag, expected) => {
    expect(matchLanguage(tag)).toBe(expected);
  });

  it.each(['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-TW', 'fr', 'de-DE', ''])('%s → none', (tag) => {
    expect(matchLanguage(tag)).toBeNull();
  });

  it('takes the first language AASC has, else English', () => {
    expect(systemLanguage(['fr-FR', 'zh-CN', 'en'])).toBe('zh-CN');
    expect(systemLanguage(['zh-TW', 'en-GB'])).toBe('en');
    expect(systemLanguage(['fr', 'de'])).toBe('en');
    expect(systemLanguage([])).toBe('en');
  });

  it('a fixed choice ignores the system', () => {
    expect(resolveLanguage('en', ['zh-CN'])).toBe('en');
    expect(resolveLanguage('zh-CN', ['en-US'])).toBe('zh-CN');
    expect(resolveLanguage('system', ['zh-CN'])).toBe('zh-CN');
  });
});

describe('translate', () => {
  it('falls back to English for a key the language lacks', () => {
    expect(translate({}, 'nav.live')).toBe('LIVE');
    expect(translate({ 'nav.live': '实时' }, 'nav.live')).toBe('实时');
  });

  it('fills placeholders and leaves unknown ones visible', () => {
    expect(translate(zhCN, 'phone.tab.waiting', { count: 3 })).toBe('3 个等你处理');
    expect(formatMessage('{a} and {b}', { a: 1 })).toBe('1 and {b}');
    expect(formatMessage('no vars')).toBe('no vars');
  });
});
