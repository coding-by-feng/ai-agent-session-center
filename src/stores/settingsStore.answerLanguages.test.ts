// The AI popup's languages and the theme shared between windows (Dec 31 2026).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { put, bulkDelete } = vi.hoisted(() => ({ put: vi.fn(async () => undefined), bulkDelete: vi.fn(async () => undefined) }));
vi.mock('@/lib/db', () => ({ db: { settings: { put, bulkDelete } } }));

import { useSettingsStore } from './settingsStore';
import { THEME_STORAGE_KEY } from '@/lib/themeSync';

const saved = (key: string): unknown => (put.mock.calls as unknown as Array<[{ key: string; value: unknown }]>).filter(([r]) => r.key === key).at(-1)?.[0].value;
const load = (settings: Record<string, unknown>, last?: { nativeLanguage: string; learningLanguage: string } | null) =>
  useSettingsStore.getState().loadFromDb(settings as Parameters<ReturnType<typeof useSettingsStore.getState>['loadFromDb']>[0], last);

beforeEach(() => {
  put.mockClear();
  useSettingsStore.setState({ answerLanguages: [], answerLanguage: '' });
});

describe('answer languages', () => {
  it('keeps the two languages someone had saved, once, and drops the old settings', () => {
    load({ translationNativeLanguage: 'Français', translationLearningLanguage: 'Deutsch' });
    expect(useSettingsStore.getState()).toMatchObject({ answerLanguages: ['Deutsch', 'Français'], answerLanguage: 'Français' });
    expect(saved('answerLanguages')).toBe('["Deutsch","Français"]');
    expect(useSettingsStore.getState()).not.toHaveProperty('translationNativeLanguage');
    expect(bulkDelete).toHaveBeenCalledWith(['translationNativeLanguage', 'translationLearningLanguage']);
  });

  it('keeps what the last popup used for someone who saved none', () => {
    load({}, { nativeLanguage: '简体中文', learningLanguage: 'English' });
    expect(useSettingsStore.getState()).toMatchObject({ answerLanguages: ['English', '简体中文'], answerLanguage: '简体中文' });
  });

  it('leaves everyone else on their system’s languages, and doesn’t look again', () => {
    load({}, null);
    expect(useSettingsStore.getState().answerLanguages).toEqual([]);
    expect(saved('answerLanguages')).toBe('[]');
    load({ answerLanguages: [], answerLanguage: '' }, { nativeLanguage: '简体中文', learningLanguage: 'English' });
    expect(useSettingsStore.getState().answerLanguages).toEqual([]);
  });

  it('cleans what an imported settings file holds', () => {
    load({ answerLanguages: ['English', 5, 'English', 'Deutsch', 'Français'], answerLanguage: 9 });
    expect(useSettingsStore.getState()).toMatchObject({ answerLanguages: ['English', 'Deutsch'], answerLanguage: '' });
  });
});

describe('the theme across windows', () => {
  it('is remembered for the next window', () => {
    useSettingsStore.getState().setThemeName('warm');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('warm');
  });

  it('follows another window without saving it again', () => {
    useSettingsStore.getState().setThemeName('warm');
    put.mockClear();
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'nord' }));
    expect(useSettingsStore.getState().themeName).toBe('nord');
    expect(document.body.getAttribute('data-theme')).toBe('nord');
    expect(put).not.toHaveBeenCalled();
    // Nor tells the others: two quick changes would then answer each other for ever.
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('warm');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'no-such-theme' }));
    expect(useSettingsStore.getState().themeName).toBe('nord');
  });
});
