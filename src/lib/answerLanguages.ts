/**
 * answerLanguages — which language an AI popup answers in, for people of any language.
 *
 * The popup offers up to two languages as buttons and the rest under More. Nobody is assumed to read a given language:
 * until someone picks, the buttons are the languages this computer or phone itself uses. (Until Dec 31 2026 everybody
 * started with 简体中文 and English, as a "native" and a "learning" language.)
 *
 * A language is stored and sent to the agent by its own name ("Español"), which every agent understands and a person
 * can recognise; anything typed under More is taken as it is.
 */
import { navigatorLanguages } from '@/lib/i18n';

export interface AnswerLanguage {
  /** Its own name, which is also its id. */
  name: string;
  /** Its English name, so either finds it. */
  english: string;
  /** The BCP 47 tag it stands for. */
  tag: string;
}

const row = (name: string, english: string, tag: string): AnswerLanguage => ({ name, english, tag });

export const ANSWER_LANGUAGES: readonly AnswerLanguage[] = [
  row('English', 'English', 'en'),
  row('简体中文', 'Chinese (Simplified)', 'zh-Hans'),
  row('繁體中文', 'Chinese (Traditional)', 'zh-Hant'),
  row('Español', 'Spanish', 'es'),
  row('हिन्दी', 'Hindi', 'hi'),
  row('العربية', 'Arabic', 'ar'),
  row('Português (Brasil)', 'Portuguese (Brazil)', 'pt-BR'),
  row('Português', 'Portuguese', 'pt'),
  row('Français', 'French', 'fr'),
  row('Deutsch', 'German', 'de'),
  row('日本語', 'Japanese', 'ja'),
  row('한국어', 'Korean', 'ko'),
  row('Русский', 'Russian', 'ru'),
  row('Italiano', 'Italian', 'it'),
  row('Türkçe', 'Turkish', 'tr'),
  row('Tiếng Việt', 'Vietnamese', 'vi'),
  row('Bahasa Indonesia', 'Indonesian', 'id'),
  row('Bahasa Melayu', 'Malay', 'ms'),
  row('ไทย', 'Thai', 'th'),
  row('Filipino', 'Filipino', 'fil'),
  row('বাংলা', 'Bengali', 'bn'),
  row('اردو', 'Urdu', 'ur'),
  row('தமிழ்', 'Tamil', 'ta'),
  row('తెలుగు', 'Telugu', 'te'),
  row('मराठी', 'Marathi', 'mr'),
  row('ਪੰਜਾਬੀ', 'Punjabi', 'pa'),
  row('فارسی', 'Persian', 'fa'),
  row('עברית', 'Hebrew', 'he'),
  row('Nederlands', 'Dutch', 'nl'),
  row('Polski', 'Polish', 'pl'),
  row('Українська', 'Ukrainian', 'uk'),
  row('Čeština', 'Czech', 'cs'),
  row('Română', 'Romanian', 'ro'),
  row('Magyar', 'Hungarian', 'hu'),
  row('Ελληνικά', 'Greek', 'el'),
  row('Svenska', 'Swedish', 'sv'),
  row('Dansk', 'Danish', 'da'),
  row('Norsk', 'Norwegian', 'nb'),
  row('Suomi', 'Finnish', 'fi'),
  row('Kiswahili', 'Swahili', 'sw'),
  row('Te Reo Māori', 'Māori', 'mi'),
];

/** The popup's buttons: two fit beside More at every width. */
export const MAX_ANSWER_LANGUAGES = 2;
/** The spawn route's cap. */
const MAX_NAME = 64;

/** A name fit to store and send: one line, trimmed, within the route's cap. '' when nothing is left. */
export function cleanLanguage(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim() : '';
}

/** Distinct, clean names in order, at most two. Takes whatever storage or an imported file holds. */
export function cleanLanguages(value: unknown): string[] {
  const names = Array.isArray(value) ? value.map(cleanLanguage).filter(Boolean) : [];
  return [...new Set(names)].slice(0, MAX_ANSWER_LANGUAGES);
}

/** The language for one of the system's tags. One that isn't listed gives its own name, when the browser knows it. */
export function languageForTag(tag: string): string | null {
  const lower = tag.toLowerCase();
  if (!/^[a-z]{2,3}(-|$)/.test(lower)) return null;
  const primary = lower.split('-')[0]!;
  if (primary === 'zh' || primary === 'yue') return /(^|-)(hant|tw|hk|mo)($|-)/.test(lower) || primary === 'yue' ? '繁體中文' : '简体中文';
  if (primary === 'no' || primary === 'nn') return 'Norsk';
  if (primary === 'tl') return 'Filipino';
  const listed = ANSWER_LANGUAGES.find((l) => l.tag.toLowerCase() === lower) ?? ANSWER_LANGUAGES.find((l) => l.tag === primary);
  if (listed) return listed.name;
  try {
    const name = new Intl.DisplayNames([primary], { type: 'language', fallback: 'none' }).of(primary);
    return cleanLanguage(name) || null;
  } catch {
    return null;
  }
}

/** The languages this computer or phone uses, most preferred first. English when it names none we can read. */
export function systemAnswerLanguages(tags: readonly string[] = navigatorLanguages()): string[] {
  const names = cleanLanguages(tags.map(languageForTag));
  return names.length > 0 ? names : ['English'];
}

export interface AnswerLanguageChoice {
  /** The popup's buttons, in the order they show. Never empty. */
  languages: string[];
  /** The one answers come in: always one of `languages`. */
  selected: string;
}

/** What the popup shows for what is saved: `languages` empty means nobody has picked, so follow the system. */
export function answerLanguageChoice(saved: { languages: unknown; selected: unknown }, tags?: readonly string[]): AnswerLanguageChoice {
  const kept = cleanLanguages(saved.languages);
  const languages = kept.length > 0 ? kept : systemAnswerLanguages(tags);
  const selected = cleanLanguage(saved.selected);
  return { languages, selected: languages.includes(selected) ? selected : languages[0]! };
}

/** Pick a language. A button already there keeps its place; a new one takes the place of the one not in use. */
export function pickAnswerLanguage(choice: AnswerLanguageChoice, picked: string): AnswerLanguageChoice {
  const name = cleanLanguage(picked);
  if (!name) return choice;
  if (choice.languages.includes(name)) return { ...choice, selected: name };
  if (choice.languages.length < MAX_ANSWER_LANGUAGES) return { languages: [...choice.languages, name], selected: name };
  return { languages: choice.languages.map((l) => (l === choice.selected ? l : name)), selected: name };
}

/** The other button's language, or the same one when there is only one. */
export function otherLanguage(choice: AnswerLanguageChoice): string {
  return choice.languages.find((l) => l !== choice.selected) ?? choice.selected;
}

/** Listed languages whose own or English name holds the words typed (accents and case don't matter). */
export function searchLanguages(query: string): AnswerLanguage[] {
  const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const wanted = fold(query.trim());
  if (!wanted) return [...ANSWER_LANGUAGES];
  return ANSWER_LANGUAGES.filter((l) => fold(l.name).includes(wanted) || fold(l.english).includes(wanted));
}

/** Before Dec 31 2026: a saved "native" and "learning" language, with these for whichever was never set. */
const OLD_NATIVE = '简体中文';
const OLD_LEARNING = 'English';

/**
 * The buttons for someone who used the popup before it asked, or null when nothing shows they did: the languages they
 * saved, or the ones their last popup answered with. The native one stays selected, as the one most answers were in.
 */
export function carriedLanguages(
  settings: { native?: unknown; learning?: unknown },
  lastPopup?: { nativeLanguage?: unknown; learningLanguage?: unknown } | null,
): AnswerLanguageChoice | null {
  const savedNative = cleanLanguage(settings.native);
  const savedLearning = cleanLanguage(settings.learning);
  const usedNative = cleanLanguage(lastPopup?.nativeLanguage);
  const usedLearning = cleanLanguage(lastPopup?.learningLanguage);
  if (!savedNative && !savedLearning && !usedNative) return null;
  const native = savedNative || usedNative || OLD_NATIVE;
  const languages = cleanLanguages([savedLearning || usedLearning || OLD_LEARNING, native]);
  return { languages, selected: native };
}
