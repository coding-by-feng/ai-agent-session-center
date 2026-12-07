// contextPack.ts — the words a voice call should expect, gathered once and handed to every place that hears speech
// (Dec 8 2026).
//
//   kept corrections (what was meant)  ┐
//   live names: sessions, projects     ├─ rank, de-duplicate, cut to a budget ─▶ GPT-Live's instructions (the voice)
//   lexicon: what the person types     │                                      ─▶ dictation's transcription prompt
//   skills and commands                ┘                                      ─▶ the Voice central's briefing (lexicon)
//
// GPT-Live has no setting for its own input transcription (its session `audio` holds only `output`, and `session.update`
// accepts only Responses delegation settings: developers.openai.com/api/docs/guides/live-conversations, read Dec 8
// 2026), so on a call the words reach the voice through its instructions. Names that come up mid-call need nothing more:
// the voice is handed each answer's text (`session.commentary.append`) and the central the recent transcript.
//
// Pure: wiring.ts hands in only what the caller may see (canSeeSession), so a remote phone never sends OpenAI the name of
// a session it can't open.

/** The vocabulary in the voice's instructions (they hold 16 384 tokens; this keeps them short). */
export const INSTRUCTIONS_VOCAB_MAX = 1_200;
/** The vocabulary in a dictation's transcription prompt (a prompt guides style and spelling; long ones are cut). */
export const DICTATION_PROMPT_MAX = 800;
/** The typed vocabulary in the Voice central's briefing (it already gets sessions, skills and corrections). */
export const BRIEFING_LEXICON_MAX = 300;
/** One session title in the list: a long title is a sentence, not a name. */
const NAME_MAX = 48;

export type Language = 'auto' | 'en' | 'zh';
export const LANGUAGES: readonly Language[] = ['auto', 'en', 'zh'];

export interface PackSources {
  /** Kept call-memory corrections: the words the person meant. */
  corrections: readonly string[];
  /** Session titles and project names the caller can see, the most recently active first. */
  names: readonly string[];
  /** lexicon.ts, most typed first ([] when the person turned it off). */
  lexicon: readonly string[];
  /** Skill and command names (no sigil). */
  skills: readonly string[];
}

const clean = (term: string): string => term.replace(/[\u0000-\u001f\u007f-\u009f"]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The terms in order of value: corrections (a word already misheard once), then names (what requests are about), then
 * the typed lexicon, then skills. Each term once, case-insensitively, in its first spelling; stops at `max` characters
 * of ", "-joined text.
 */
export function packTerms(sources: PackSources, max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let used = 0;
  const groups = [sources.corrections, sources.names.filter((n) => n.length <= NAME_MAX), sources.lexicon, sources.skills];
  for (const group of groups) {
    for (const raw of group) {
      const term = clean(raw);
      const key = term.toLowerCase();
      if (term.length < 2 || seen.has(key)) continue;
      const cost = term.length + (out.length > 0 ? 2 : 0);
      if (used + cost > max) continue;
      seen.add(key);
      out.push(term);
      used += cost;
    }
  }
  return out;
}

const LANGUAGE_LINE: Readonly<Record<Language, string>> = {
  auto: '',
  en: 'The user speaks English.',
  zh: 'The user speaks Mandarin Chinese and often uses English technical words and names in it.',
};

/** The lines added to the voice's instructions: how the user speaks, and the words to expect ('' for none). */
export function instructionsVocabulary(terms: readonly string[], language: Language): string {
  const lines = [LANGUAGE_LINE[language]];
  if (terms.length > 0) {
    lines.push(
      `Words and names the user often says (their projects, sessions, tools and jargon): ${terms.join(', ')}. ` +
      'When what you hear sounds like one of them, it is that one. Say them back the way they are written here.',
    );
  }
  return lines.filter(Boolean).join('\n');
}

/** A dictation's transcription prompt: a glossary line the transcriber copies spellings from ('' for none). */
export function dictationPrompt(terms: readonly string[]): string {
  return terms.length > 0 ? `Glossary: ${terms.join(', ')}.` : '';
}

/** The briefing's line for the central: how the person writes what they say ('' for none). */
export function briefingLexicon(lexicon: readonly string[]): string {
  const terms = packTerms({ corrections: [], names: [], lexicon, skills: [] }, BRIEFING_LEXICON_MAX);
  return terms.length > 0
    ? `Words this person often types (speech-to-text may mangle them; map a near miss to one of these): ${terms.join(', ')}.`
    : '';
}
