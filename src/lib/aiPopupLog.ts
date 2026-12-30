/**
 * aiPopupLog — how a saved AI popup (explanation, translation, custom prompt) reads in the AI POPUPS tab:
 * its mode's name and icon, and the language it answered in.
 */
import type { DbTranslationLog } from '@/lib/db';

export const MODE_LABELS: Record<DbTranslationLog['mode'], string> = {
  'explain-learning': 'Explain (learning)',
  'explain-native': 'Explain (native)',
  'vocab-native': 'Vocabulary (native)',
  'translate-selection-learning': 'Translate → learning',
  'translate-selection-native': 'Translate → native',
  'translate-answer': 'Translate answer',
  'translate-file': 'Translate file',
  custom: 'Custom prompt',
  'explain-step': 'Agent step explained',
};

export const MODE_ICONS: Record<DbTranslationLog['mode'], string> = {
  'explain-learning': '🔎',
  'explain-native': '🌐',
  'vocab-native': '📖',
  'translate-selection-learning': '🔤',
  'translate-selection-native': '🔤',
  'translate-answer': '⤴',
  'translate-file': '📝',
  custom: '✦',
  'explain-step': '🤖',
};

/**
 * The language an entry's answer is in, for its "→ …" chip: the learning language for the
 * `-learning` modes, the native one for the rest, none for a custom prompt. The chip used to
 * name the native language on every entry, so an English explanation read "→ 简体中文".
 */
export function popupLanguage(row: Pick<DbTranslationLog, 'mode' | 'nativeLanguage' | 'learningLanguage'>): string | null {
  // An agent step's explanation is in English, whatever the Translation settings say.
  if (row.mode === 'custom' || row.mode === 'explain-step') return null;
  return row.mode.endsWith('-learning') ? row.learningLanguage : row.nativeLanguage;
}
