// voiceSettings.ts — the voice call's own settings file (`voice.json` beside server-config.json): the Gemini API key
// calls use (Dec 20 2026), the OpenAI key dictation still uses, the Gemini voice, and which central answers calls.
//
// The keys are the person's own and live only on this Mac: written owner-only (0600), atomically, and never sent to
// any client (publicVoiceSettings carries only whether each is set and its last four characters). There is no
// fallback to an ambient OPENAI_API_KEY or GEMINI_API_KEY.

import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { LANGUAGES, type Language } from './contextPack.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** The call voice: one of Gemini's prebuilt voices (the API reference's own example). */
export const DEFAULT_VOICE = 'Kore';

/**
 * A Gemini prebuilt voice name: capitalised (Kore, Puck, Zephyr…). GPT-Live's lowercase names (marin, the old default)
 * fail it, so a voice.json from before Dec 20 2026 falls back to DEFAULT_VOICE instead of a voice Gemini refuses.
 */
export const VOICE_NAME_RE = /^[A-Z][A-Za-z0-9_-]{1,31}$/;

export interface VoiceSettings {
  /** The OpenAI key: dictation only since Dec 20 2026 (dictation.ts). */
  apiKey: string | null;
  /** The Gemini API key voice calls use (geminiLive.ts). */
  geminiApiKey: string | null;
  voice: string;
  /** The central that answers calls; null picks the only global central (none when several run). */
  brainCentralId: string | null;
  /** The language the person speaks on calls and in dictation (Dec 8 2026); auto lets the models detect it. */
  language: Language;
  /** Whether words mined from the prompts they typed help speech-to-text (lexicon.ts, Dec 8 2026); on by default. */
  vocabularyFromPrompts: boolean;
}

export type VoiceSettingsPatch = Partial<VoiceSettings>;

export interface PublicVoiceSettings {
  /** A Gemini key is set: calls can start. */
  configured: boolean;
  keyHint: string | null;
  /** An OpenAI key is set: dictation works. */
  dictationConfigured: boolean;
  dictationKeyHint: string | null;
  voice: string;
  brainCentralId: string | null;
  language: Language;
  vocabularyFromPrompts: boolean;
}

export function voiceSettingsFile(): string {
  if (process.env.AASC_VOICE_FILE) return process.env.AASC_VOICE_FILE;
  return process.env.APP_USER_DATA
    ? join(process.env.APP_USER_DATA, 'voice.json')
    : join(__dirname, '..', '..', 'data', 'voice.json');
}

const DEFAULTS: VoiceSettings = { apiKey: null, geminiApiKey: null, voice: DEFAULT_VOICE, brainCentralId: null, language: 'auto', vocabularyFromPrompts: true };

function fromStored(raw: unknown): VoiceSettings {
  if (!raw || typeof raw !== 'object') return DEFAULTS;
  const r = raw as Record<string, unknown>;
  return {
    apiKey: typeof r.apiKey === 'string' && r.apiKey.length > 0 ? r.apiKey : null,
    geminiApiKey: typeof r.geminiApiKey === 'string' && r.geminiApiKey.length > 0 ? r.geminiApiKey : null,
    voice: typeof r.voice === 'string' && VOICE_NAME_RE.test(r.voice) ? r.voice : DEFAULT_VOICE,
    brainCentralId: typeof r.brainCentralId === 'string' && r.brainCentralId.length > 0 ? r.brainCentralId : null,
    language: LANGUAGES.includes(r.language as Language) ? (r.language as Language) : 'auto',
    vocabularyFromPrompts: r.vocabularyFromPrompts !== false,
  };
}

export function readVoiceSettings(file: string = voiceSettingsFile()): VoiceSettings {
  try {
    return fromStored(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return DEFAULTS;
  }
}

/** Saves the fields `patch` names (null clears the key or the central); temp file, then rename. */
export function saveVoiceSettings(patch: VoiceSettingsPatch, file: string = voiceSettingsFile()): VoiceSettings {
  const next: VoiceSettings = { ...readVoiceSettings(file), ...patch };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return next;
}

const hintOf = (key: string | null): string | null => (key !== null && key.length >= 12 ? `…${key.slice(-4)}` : null);

/** What a client may see: never a key. */
export function publicVoiceSettings(s: VoiceSettings): PublicVoiceSettings {
  return {
    configured: s.geminiApiKey !== null,
    keyHint: hintOf(s.geminiApiKey),
    dictationConfigured: s.apiKey !== null,
    dictationKeyHint: hintOf(s.apiKey),
    voice: s.voice,
    brainCentralId: s.brainCentralId,
    language: s.language,
    vocabularyFromPrompts: s.vocabularyFromPrompts,
  };
}
