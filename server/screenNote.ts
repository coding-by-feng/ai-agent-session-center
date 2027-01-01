/**
 * @module screenNote
 * A note Claude Code shows above its input box, with answers of one digit each, read off the screen so a chat can offer
 * them as buttons (Jan 2 2027).
 *
 * Claude's built-in "You should know" plugin lets a side agent flag something the person may miss. No hook says so, and
 * it asks for nothing: Claude works on, the box takes prompts as ever. Recorded from Claude Code 2.1.358
 * (test/fixtures/agent-screens.json, `claude-note*`):
 *
 *                                                          [-]   ← folds it
 *     Heads up · Orders can carry a price up to 24 hours old,     ← or "You should know · …"
 *     because `cache.py` reuses saved prices.
 *     1: Learn more   2: Knew this already   0: Dismiss           ← one row each on a narrow terminal
 *
 *   ─────────────────────────────────────────────────────────────
 *   ❯                                                             ← a digit counts only while this is empty
 *   ─────────────────────────────────────────────────────────────
 *
 * After `1` the explanation stands under the note's first words, with other answers ("Understood", "Chat in main
 * session"), so the answers are read as drawn. Only Claude's own two labels count: an agent's text above the box must
 * never turn into buttons that press keys.
 */
import { createHash } from 'node:crypto';
import type { ScreenCell } from './headlessScreen.js';
import { inputBoxOnScreen, menuOnScreen } from './promptOnScreen.js';

export interface ScreenNote {
  /** Names this note by every word of it: an answer to another one is refused. */
  id: string;
  /** "Heads up", "You should know". */
  label: string;
  text: string;
  /** What "Learn more" added, in paragraphs and bullets. */
  more?: string;
  /** Its answers as drawn, with the digit each one takes. */
  options: { key: string; label: string }[];
  /** The input box is empty, so a digit answers the note. Otherwise it would be typed into the box. */
  ready: boolean;
}

/** One answer: `1: Learn more`. */
const OPTION_RE = /^(\d): (\S.*)$/u;
/** The note's first row. Claude writes these labels in English whatever language the note is in. */
const FIRST_ROW_RE = /^ {1,4}(Heads up|You should know) · (\S.*)$/u;
/** Words of a script without spaces: a row that wraps there joins the next one without a blank. */
const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;
const BULLET_RE = /^[-•*] /u;
/** A row of the conversation, which a note never holds: text at the edge, or behind one of Claude's marks. */
const PAST_NOTE_RE = /^(?:\S|\s*[❯›⏺●⎿✻])/u;
/** Claude doesn't always wipe a dialog it closed: a last option over the box, its key hints inside it. */
const LEFT_OPTION_RE = /^\s+(?:❯\s*)?\d\. \S/u;
const LEFT_HINTS_RE = / · .*\besc to cancel\b|\bto amend · /iu;
/** Rows such a dialog may have left there. */
const MAX_LEFT_ROWS = 3;
/** The tallest note looked for. */
const MAX_ROWS = 40;
/** One per digit. */
const MAX_OPTIONS = 10;
const MAX_TEXT = 1_000;
const MAX_MORE = 4_000;

const textOf = (cells: readonly ScreenCell[]): string => cells.map((c) => c.ch).join('').replace(/\s+$/u, '');

/** The answers on one row (two or more blanks between them), or null when it holds anything else. */
function optionsOf(row: string): ScreenNote['options'] | null {
  const parts = row.trim().split(/(?<!\s)\s{2,}(?=\d: )/u).map((part) => OPTION_RE.exec(part));
  return parts.every((m): m is RegExpExecArray => m !== null) ? parts.map((m) => ({ key: m[1], label: m[2].trim() })) : null;
}

/** Two rows of one sentence. */
function join(a: string, b: string): string {
  return CJK_RE.test([...a].at(-1) ?? '') && CJK_RE.test([...b][0] ?? '') ? a + b : `${a} ${b}`;
}

/** Rows as running text: a wrapped row joins the one above it, a bullet and a paragraph start a new line. */
function paragraphs(rows: readonly string[]): string {
  const lines: string[] = [];
  let open = false;
  for (const row of rows) {
    const text = row.trim();
    if (text === '') {
      open = false;
      continue;
    }
    if (open && !BULLET_RE.test(text)) lines[lines.length - 1] = join(lines[lines.length - 1], text);
    else lines.push(text);
    open = true;
  }
  return lines.join('\n');
}

/** The note above the input box, or null. Pure. */
export function noteOnScreen(cells: readonly ScreenCell[][]): ScreenNote | null {
  const box = inputBoxOnScreen(cells);
  if (!box?.whole || menuOnScreen(cells)) return null;
  const rows = cells.map(textOf);
  let y = box.top - 1;
  for (let left = 0; y >= 0 && (rows[y].trim() === '' || (LEFT_OPTION_RE.test(rows[y]) && left < MAX_LEFT_ROWS)); y -= 1) {
    if (rows[y].trim() !== '') left += 1;
  }

  const options: ScreenNote['options'] = [];
  for (let found = y >= 0 ? optionsOf(rows[y]) : null; found; found = y >= 0 ? optionsOf(rows[y]) : null) {
    options.unshift(...found);
    if (options.length > MAX_OPTIONS) return null;
    y -= 1;
  }
  const keys = options.map((o) => o.key);
  if (options.length < 2 || keys[keys.length - 1] !== '0' || new Set(keys).size !== keys.length) return null;

  const floor = Math.max(0, y - MAX_ROWS);
  let top = y;
  while (top >= floor && !FIRST_ROW_RE.test(rows[top]) && !PAST_NOTE_RE.test(rows[top])) top -= 1;
  const first = top >= floor ? FIRST_ROW_RE.exec(rows[top]) : null;
  if (!first) return null;
  const body = rows.slice(top + 1, y + 1);
  const gap = body.findIndex((row) => row.trim() === '');
  const text = [first[2], ...body.slice(0, gap < 0 ? body.length : gap)].map((row) => row.trim()).reduce(join).slice(0, MAX_TEXT);
  const more = gap < 0 ? '' : paragraphs(body.slice(gap)).slice(0, MAX_MORE);
  return {
    id: createHash('sha256').update(JSON.stringify([first[1], text, more, options])).digest('hex').slice(0, 16),
    label: first[1],
    text,
    ...(more === '' ? {} : { more }),
    options,
    ready: (box.text === '' || (box.rows === 1 && LEFT_HINTS_RE.test(box.text))) && !box.aside,
  };
}
