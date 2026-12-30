// Found on a real iPhone (Oct 2026): an "Explain → In English" popup showed as
// "Explain (learning) → 简体中文". The chip always named the native language, whatever the mode.
import { describe, it, expect } from 'vitest';
import { popupLanguage } from './aiPopupLog';

const row = (mode: Parameters<typeof popupLanguage>[0]['mode']) => ({ mode, nativeLanguage: '简体中文', learningLanguage: 'English' });

describe('popupLanguage', () => {
  it('names the language the popup answered in', () => {
    expect(popupLanguage(row('explain-learning'))).toBe('English');
    expect(popupLanguage(row('translate-selection-learning'))).toBe('English');
    for (const mode of ['explain-native', 'vocab-native', 'translate-selection-native', 'translate-answer', 'translate-file'] as const) {
      expect(popupLanguage(row(mode)), mode).toBe('简体中文');
    }
  });

  it('names none for a custom prompt', () => {
    expect(popupLanguage(row('custom'))).toBeNull();
  });

  it('names none for an explained agent step (always English, whatever the settings)', () => {
    expect(popupLanguage(row('explain-step'))).toBeNull();
  });
});
