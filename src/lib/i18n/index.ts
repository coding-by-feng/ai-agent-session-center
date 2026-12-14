/**
 * i18n — the UI's translation layer (Dec 10 2026, phase 1: nav, header, Settings, phone tab bar).
 *
 *   const t = useT();
 *   t('nav.live')                         // 'LIVE' or '实时'
 *   t('phone.tab.waiting', { count: 3 })  // '{count}' filled in
 *
 * English is bundled; every other language is a lazy chunk (`LOADERS`), so the entry chunk
 * grows by the English table only. A key a language lacks reads in English. The choice lives in
 * `languageStore` ('system' by default, which follows `navigator.languages`).
 */
import { en, type MessageKey, type Messages } from './en';

export type { MessageKey, Messages } from './en';

export const LANGUAGES = [
  // Each name in its own language, so it can be found by someone who can't read the current one.
  { id: 'en', name: 'English' },
  { id: 'zh-CN', name: '简体中文' },
] as const;

export type LanguageId = (typeof LANGUAGES)[number]['id'];
export type LanguageChoice = 'system' | LanguageId;

export const DEFAULT_LANGUAGE: LanguageId = 'en';

export const LOADERS: Record<Exclude<LanguageId, 'en'>, () => Promise<Messages>> = {
  'zh-CN': () => import('./zh-CN').then((m) => m.default),
};

export function isLanguageChoice(value: unknown): value is LanguageChoice {
  return value === 'system' || LANGUAGES.some((l) => l.id === value);
}

export function languageName(id: LanguageId): string {
  return LANGUAGES.find((l) => l.id === id)?.name ?? id;
}

/**
 * The supported language for one BCP 47 tag, or null. Chinese counts as Simplified unless the tag
 * says Traditional (Hant, or a TW / HK / MO region): Traditional readers get English until a
 * zh-TW table exists, rather than a script they didn't ask for.
 */
export function matchLanguage(tag: string): LanguageId | null {
  const lower = tag.toLowerCase();
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  if (lower === 'zh' || lower.startsWith('zh-')) {
    return /(^|-)(hant|tw|hk|mo)($|-)/.test(lower) ? null : 'zh-CN';
  }
  return null;
}

/** The first of the system's languages AASC has, else English. */
export function systemLanguage(tags: readonly string[]): LanguageId {
  for (const tag of tags) {
    const match = matchLanguage(tag);
    if (match) return match;
  }
  return DEFAULT_LANGUAGE;
}

export function navigatorLanguages(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  if (navigator.languages?.length) return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

export function resolveLanguage(choice: LanguageChoice, tags: readonly string[] = navigatorLanguages()): LanguageId {
  return choice === 'system' ? systemLanguage(tags) : choice;
}

export type TranslateVars = Readonly<Record<string, string | number>>;

/** Fill `{name}` placeholders; an unknown one is left as written so the gap is visible. */
export function formatMessage(template: string, vars?: TranslateVars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole,
  );
}

export function translate(messages: Messages, key: MessageKey, vars?: TranslateVars): string {
  return formatMessage(messages[key] ?? en[key], vars);
}

export type Translate = (key: MessageKey, vars?: TranslateVars) => string;

/**
 * The Language setting's heading: "语言 · Language" in any language but English, so someone who
 * switched to a language they can't read can still find the way back.
 */
export function languageHeading(t: Translate, language: LanguageId): string {
  const word = t('settings.language');
  return language === 'en' ? word : `${word} · Language`;
}
