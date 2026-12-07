// lexicon.ts — the words this person types that speech-to-text has never heard of (Dec 8 2026).
//
// Mined from the prompts they typed (the `prompts` table, last LEXICON_DAYS days, harness rows starting `<` left out):
// identifiers (camelCase, kebab-case, snake_case, dotted names like `voice.json`), acronyms (AASC, KRT, MCP), words that
// mix letters and digits (e2e, gpt-4o), and, when this machine has a word list (/usr/share/dict/words), plain words it
// doesn't contain (cyberdrome). Ranked by how often they were typed. Only words go anywhere, never a prompt; anything
// shaped like a path, URL, key, hash or id is dropped.
//
// Pure apart from `readWordList`: wiring.ts hands in the prompt texts (all of them for this Mac, only those of sessions
// a remote caller can see) and caches the result (contextPack.ts says where the words go).

import { readFileSync } from 'fs';

/** How far back typed prompts are read. */
export const LEXICON_DAYS = 90;
/** At most this many prompts are read (newest first). */
export const LEXICON_PROMPTS_MAX = 5_000;
/** Each prompt is read only this far. */
export const LEXICON_PROMPT_CHARS = 2_000;
/** At most this many terms are kept. */
export const LEXICON_TERMS_MAX = 200;
/** A term typed fewer times than this is left out (a one-off typo is not vocabulary). */
export const LEXICON_MIN_COUNT = 2;
/** A plain word must be typed this often, since "not in the word list" also catches typos. */
const PLAIN_MIN_COUNT = 3;
const TERM_MIN = 2;
const TERM_MAX = 32;

/** Common short acronyms every ASR already knows: not worth a place in a short prompt. */
const COMMON = new Set([
  'ok', 'ui', 'ux', 'id', 'ids', 'api', 'url', 'urls', 'css', 'html', 'json', 'pdf', 'png', 'jpg', 'ai', 'pr', 'prs', 'cli',
  'tv', 'usa', 'uk', 'nz', 'faq', 'eta', 'asap', 'btw', 'fyi', 'pm', 'am', 'vs', 'etc', 'ie', 'eg', 'mp4', 'ios', 'mac',
]);

/** A secret or a machine string, never a word anyone says. */
const MACHINE = [
  /^(sk|pk|rk|ghp|gho|ghs|xox[abp]|aiza|akia)[-_]?/i, // key prefixes
  /^[0-9a-f]{7,}$/i, // hashes
  /\d{4,}/, // long numbers, dates, ports
  /^[0-9a-f]{8}-[0-9a-f]{4}-/i, // uuids
];

/** Tokens: runs of letters, digits and the joiners `-`, `_`, `.`; paths and URLs are cut out first. */
function tokens(text: string): string[] {
  const cleaned = text
    .replace(/<\/?[A-Za-z][\w-]*[^>]*>/g, ' ') // <pasted_content …> tags inside a prompt
    .replace(/\S+@\S+/g, ' ') // email addresses: no part of one is mined
    .replace(/['’]s\b/g, '') // XClaude's → XClaude
    .replace(/[A-Za-z]+['’][A-Za-z]+/g, ' ') // doesn't, we'll: never a name
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/(^|\s)[~.]?\/\S*/g, ' ') // /abs/path, ~/x, ./x
    .replace(/\S+\/\S+/g, ' '); // a/b/c
  return cleaned.match(/[A-Za-z0-9][A-Za-z0-9._-]*[A-Za-z0-9]|[A-Za-z]{2}/g) ?? [];
}

type Shape = 'identifier' | 'plain' | null;

/** Endings a word list leaves out (it holds "feature", not "features"), each with what may replace it. */
const ENDINGS: ReadonlyArray<[string, string]> = [
  ['s', ''], ['es', ''], ['ies', 'y'], ['ed', ''], ['d', ''], ['ied', 'y'], ['ing', ''], ['ing', 'e'], ['ly', ''],
  ['er', ''], ['r', ''], ['ier', 'y'], ['est', ''], ['st', ''], ['iest', 'y'],
];

/** The word, or the word without a common ending, is in the word list. */
function knownForm(word: string, isWord: (w: string) => boolean): boolean {
  if (isWord(word)) return true;
  return ENDINGS.some(([end, put]) => {
    if (!word.endsWith(end)) return false;
    const stem = word.slice(0, -end.length) + put;
    return stem.length >= 3 && isWord(stem);
  });
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** The dictionary words one letter dropped, added, changed or two swapped away ("seperate" → "separate"). */
function oneEditWords(word: string, isWord: (w: string) => boolean): Set<string> {
  const out = new Set<string>();
  const add = (w: string) => { if (w !== word && isWord(w)) out.add(w); };
  for (let i = 0; i <= word.length; i += 1) {
    const head = word.slice(0, i);
    const tail = word.slice(i);
    if (tail) add(head + tail.slice(1));
    if (tail.length > 1) add(head + tail[1] + tail[0] + tail.slice(2));
    for (const c of LETTERS) {
      if (tail) add(head + c + tail.slice(1));
      add(head + c + tail);
    }
  }
  return out;
}

/** Why a token is vocabulary: it has a shape no dictionary has, or it is a plain word the word list lacks. */
export function shapeOf(token: string, isWord: (w: string) => boolean): Shape {
  if (token.length < TERM_MIN || token.length > TERM_MAX) return null;
  if (MACHINE.some((re) => re.test(token))) return null;
  const lower = token.toLowerCase();
  if (COMMON.has(lower)) return null;
  if (/^\d+(\.\d+)*$/.test(token)) return null; // version numbers
  if (/[a-z][A-Z]/.test(token)) return 'identifier'; // camelCase
  if (/^[A-Z]{2,}[a-z]{2,}/.test(token)) return 'identifier'; // XClaude, MCPServer
  if (/^[A-Za-z0-9]+([-_][A-Za-z0-9]+)+$/.test(token)) return 'identifier'; // kebab-case, snake_case
  if (/^[A-Za-z][A-Za-z0-9-]*\.[a-z]{1,5}$/.test(token)) return 'identifier'; // voice.json, App.tsx
  if (/^[A-Z]{2,6}s?$/.test(token)) return isWord(lower) ? null : 'identifier'; // AASC, KRT, MCPs; not a shouted TEST
  if (/[A-Za-z]/.test(token) && /\d/.test(token) && /^[A-Za-z0-9]+$/.test(token)) return 'identifier'; // e2e, s5b
  if (/^[a-z]{5,}$/.test(lower) && !knownForm(lower, isWord)) return 'plain';
  return null;
}

export interface LexiconTerm {
  term: string;
  count: number;
}

/**
 * The typed vocabulary, most typed first. A term keeps the spelling it was typed most often in ("AASC", not "aasc");
 * counts are per prompt, so a word pasted fifty times in one prompt counts once.
 */
export function mineLexicon(prompts: readonly string[], isWord: (w: string) => boolean = () => true, max = LEXICON_TERMS_MAX): LexiconTerm[] {
  const byKey = new Map<string, { count: number; spellings: Map<string, number>; plain: boolean }>();
  /** Every word typed, for telling a typo from a name: a typo's correct spelling is typed at least as often. */
  const typed = new Map<string, number>();
  for (const prompt of prompts) {
    if (/^\s*</.test(prompt) || /^\s*\[AASC · /.test(prompt)) continue;
    const seen = new Set<string>();
    for (const raw of tokens(prompt.slice(0, LEXICON_PROMPT_CHARS))) {
      const token = raw.replace(/^[._-]+|[._-]+$/g, '');
      if (/^[A-Za-z]+$/.test(token)) typed.set(token.toLowerCase(), (typed.get(token.toLowerCase()) ?? 0) + 1);
      const shape = shapeOf(token, isWord);
      if (!shape) continue;
      const key = token.toLowerCase();
      const entry = byKey.get(key) ?? { count: 0, spellings: new Map<string, number>(), plain: shape === 'plain' };
      entry.spellings.set(token, (entry.spellings.get(token) ?? 0) + 1);
      if (!seen.has(key)) {
        entry.count += 1;
        seen.add(key);
      }
      byKey.set(key, entry);
    }
  }
  const isTypo = (key: string, count: number): boolean =>
    [...oneEditWords(key, isWord)].some((w) => (typed.get(w) ?? 0) >= count);
  return [...byKey.entries()]
    .filter(([key, e]) => e.count >= (e.plain ? PLAIN_MIN_COUNT : LEXICON_MIN_COUNT) && !(e.plain && isTypo(key, e.count)))
    .map(([, e]) => e)
    .map((e) => ({ term: [...e.spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0], count: e.count }))
    .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
    .slice(0, max);
}

let wordList: Set<string> | null | undefined;

/** This machine's English word list, or null when it has none (most Linux servers): then only identifiers are mined. */
export function readWordList(file = '/usr/share/dict/words'): ((w: string) => boolean) | null {
  if (wordList === undefined) {
    try {
      wordList = new Set(readFileSync(file, 'utf8').split('\n').map((w) => w.trim().toLowerCase()).filter(Boolean));
    } catch {
      wordList = null;
    }
  }
  const list = wordList;
  return list ? (w) => list.has(w) : null;
}
