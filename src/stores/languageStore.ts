/**
 * languageStore — which language the UI speaks on this device (Settings → Language).
 *
 * The choice is per device (localStorage, like the theme on a phone): 'system' by default,
 * which follows the OS / browser language and falls back to English. Picking a language loads
 * its lazy chunk; until it lands the UI stays in the language it had, so nothing flashes blank.
 * `<html lang>` follows the language actually shown.
 */
import { useCallback } from 'react';
import { create } from 'zustand';
import {
  DEFAULT_LANGUAGE,
  LOADERS,
  isLanguageChoice,
  resolveLanguage,
  translate,
  type LanguageChoice,
  type LanguageId,
  type Messages,
  type Translate,
} from '@/lib/i18n';

export const LANGUAGE_STORAGE_KEY = 'aasc.language';

interface LanguageState {
  choice: LanguageChoice;
  /** The language on screen now (lags `choice` while its chunk loads). */
  language: LanguageId;
  messages: Messages;
  setChoice: (choice: LanguageChoice) => Promise<void>;
}

function readChoice(): LanguageChoice {
  try {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isLanguageChoice(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

function writeChoice(choice: LanguageChoice): void {
  try {
    if (choice === 'system') localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    else localStorage.setItem(LANGUAGE_STORAGE_KEY, choice);
  } catch {
    /* storage off (private window): the choice lasts this page only */
  }
}

function applyHtmlLang(language: LanguageId): void {
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

async function loadMessages(language: LanguageId): Promise<Messages> {
  return language === 'en' ? {} : LOADERS[language]();
}

// The newest request wins: a slow chunk for an earlier pick must not land over a later one.
let requestSeq = 0;

async function show(choice: LanguageChoice): Promise<void> {
  const seq = ++requestSeq;
  const language = resolveLanguage(choice);
  try {
    const messages = await loadMessages(language);
    if (seq !== requestSeq) return;
    useLanguageStore.setState({ language, messages });
    applyHtmlLang(language);
  } catch (err) {
    // A chunk that won't load (offline, stale build) leaves the UI in the language it had.
    console.warn('[i18n] could not load', language, err);
  }
}

const initialChoice = readChoice();

export const useLanguageStore = create<LanguageState>(() => ({
  choice: initialChoice,
  language: DEFAULT_LANGUAGE,
  messages: {},
  setChoice: async (choice) => {
    writeChoice(choice);
    useLanguageStore.setState({ choice });
    await show(choice);
  },
}));

const initialLoad = show(initialChoice);

/** Resolves once the saved language is on screen (main.tsx awaits it before first paint). */
export function languageReady(): Promise<void> {
  return initialLoad;
}

/** The translate function for the language on screen; re-renders the caller when it changes. */
export function useT(): Translate {
  const messages = useLanguageStore((s) => s.messages);
  return useCallback<Translate>((key, vars) => translate(messages, key, vars), [messages]);
}

/** Outside React (toasts, module code): reads the language on screen now. */
export const t: Translate = (key, vars) => translate(useLanguageStore.getState().messages, key, vars);
