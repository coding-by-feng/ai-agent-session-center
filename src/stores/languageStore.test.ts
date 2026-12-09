import { describe, it, expect, beforeEach, vi } from 'vitest';

async function freshStore(stored?: string, systemTags: string[] = ['en-US']) {
  vi.resetModules();
  localStorage.clear();
  if (stored) localStorage.setItem('aasc.language', stored);
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(systemTags);
  const mod = await import('./languageStore');
  await mod.languageReady();
  return mod;
}

describe('languageStore', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    document.documentElement.lang = '';
  });

  it('follows the system by default and falls back to English', async () => {
    const { useLanguageStore, t } = await freshStore(undefined, ['fr-FR']);
    expect(useLanguageStore.getState().choice).toBe('system');
    expect(useLanguageStore.getState().language).toBe('en');
    expect(t('nav.live')).toBe('LIVE');
    expect(document.documentElement.lang).toBe('en');
  });

  it('a Chinese system shows Chinese without a saved choice', async () => {
    const { useLanguageStore, t } = await freshStore(undefined, ['zh-CN']);
    expect(useLanguageStore.getState().language).toBe('zh-CN');
    expect(t('nav.live')).toBe('实时');
    expect(document.documentElement.lang).toBe('zh-CN');
  });

  it('a saved choice wins over the system and survives a reload', async () => {
    const first = await freshStore(undefined, ['en-US']);
    await first.useLanguageStore.getState().setChoice('zh-CN');
    expect(localStorage.getItem('aasc.language')).toBe('zh-CN');
    expect(first.t('settings.title')).toBe('设置');

    vi.restoreAllMocks();
    vi.resetModules();
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
    const reloaded = await import('./languageStore');
    await reloaded.languageReady();
    expect(reloaded.useLanguageStore.getState().choice).toBe('zh-CN');
    expect(reloaded.t('settings.title')).toBe('设置');
  });

  it('going back to system forgets the saved choice', async () => {
    const { useLanguageStore, t } = await freshStore('zh-CN', ['en-US']);
    await useLanguageStore.getState().setChoice('system');
    expect(localStorage.getItem('aasc.language')).toBeNull();
    expect(t('nav.live')).toBe('LIVE');
  });

  it('ignores a stored value it does not know', async () => {
    const { useLanguageStore } = await freshStore('klingon', ['en-US']);
    expect(useLanguageStore.getState().choice).toBe('system');
  });

  it('the latest pick wins when two load at once', async () => {
    const { useLanguageStore } = await freshStore(undefined, ['en-US']);
    const slow = useLanguageStore.getState().setChoice('zh-CN');
    const fast = useLanguageStore.getState().setChoice('en');
    await Promise.all([slow, fast]);
    expect(useLanguageStore.getState().language).toBe('en');
    expect(useLanguageStore.getState().messages).toEqual({});
  });
});
