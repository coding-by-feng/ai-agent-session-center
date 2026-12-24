/**
 * @module screenQuestion
 * The question, menu or panel an agent's terminal shows, read off the screen, so a chat can offer its answers as
 * buttons (Dec 24 2026).
 *
 * The hooks report permission prompts and AskUserQuestion (pendingRequests.ts). They say nothing of the CLI's own
 * dialogs: "Trust this folder?", the one that asks which account a session goes on with, `/model`'s menu, an open
 * `/btw` panel. Such a dialog takes every key, so a prompt sent meanwhile is lost and only the Mac's terminal says why.
 *
 * Read by what Claude Code 2.1.357 and Codex 0.179.0 draw (test/fixtures/agent-screens.json):
 *
 *   ──────────────────────────────────    ← its top edge (`▔▔▔` for a panel; Codex draws none)
 *    Trust this folder?
 *    /Users/…/project
 *
 *    ❯ No, exit                           ← the options start in one column. `❯` is where the keys are
 *      Yes, I trust this folder           ← numbered ones say `2. Yes, …`; a row further in explains the one above it
 *
 *    enter to confirm · esc to cancel     ← the keys it takes
 *
 * Anything that is not plainly such a list keeps `options` empty: a list with a search field, tick boxes, two pointers
 * or a slider can't be answered by picking one row. Then a chat only offers to close it.
 */
import { createHash } from 'node:crypto';
import type { ScreenCell } from './headlessScreen.js';
import { menuOnScreen } from './promptOnScreen.js';

export interface ScreenOption {
  label: string;
  /** What the menu says about it, under it or beside it. */
  detail?: string;
}

export interface ScreenQuestion {
  /** Names this question, by every word of it: an answer to another one (the same buttons under another command) is refused. */
  id: string;
  /** What it asks. Empty when a panel shows no name. */
  title: string;
  detail?: string;
  /** Its answers, as drawn. Empty: it can't be answered by picking one row, or not all of what it asks is on the screen. */
  options: ScreenOption[];
  /** The option the keys are on; -1 without options. */
  at: number;
  /** Esc closes it, by its own words. */
  canClose: boolean;
}

/**
 * A dialog's top edge: Claude draws a rule over a question and a heavier one over a panel, from the first column to the
 * last. Everything inside is set in, so a rule among a command's own lines never counts.
 */
const TOP_EDGE_RE = /^(?:─{10,}|▔{20,})$/u;
/** Lines inside a dialog that carry no words. */
const DRAWN_RE = /^[\s─▔╌═━]+$/u;
const POINTER_RE = /^(\s*)[❯›]\s*(?=\S)/u;
const NUMBER_RE = /^(\d{1,2})[.)]\s+(?=\S)/u;
const CHOSEN_RE = /^[✔✓]\s*/u;
/** The rows of the conversation above a dialog without an edge (Codex). A dialog's own words are set in. */
const CONVERSATION_RE = /^[❯›⏺⎿✻∷•]/u;
/** An option that lets the agent do something: only with all of what it asks in sight. */
const ALLOWS_RE = /^(?:yes|allow|approve|accept|proceed)\b/iu;
/** The keys a dialog takes, at its foot. */
const KEYS_RE = /\b(?:esc|escape|enter|return|space|tab|ctrl\+[a-z])\s+(?:to\s+)?[a-z]+|[↑↓←→][^·]{0,8}\sto\s+[a-z]+/iu;
const CLOSES_RE = /\besc(?:ape)?\s+(?:to\s+)?(?:cancel|close|go back|back|dismiss|exit)\b/iu;
/** A row under an option that only names a key for it ("shift+tab to approve with this feedback"). */
const KEY_HINT_RE = /^(?:shift|ctrl|alt|option|cmd)\+\S+ to /iu;
const TICK_BOX_RE = /^\[[^\]]?\]\s/u;
const SEARCH_RE = /⌕/u;
/** The key a menu names behind an option, `(y)`, `(esc)`, `(shift+tab)`: no use on a button. */
const KEY_NAME_RE = /\s*\((?:[a-z]|esc|enter|(?:shift|ctrl)\+[a-z]+)\)$/iu;

const MAX_OPTIONS = 12;
/** The tallest dialog without an edge. */
const MAX_ROWS = 28;
const MAX_TITLE = 300;
const MAX_DETAIL = 4_000;

const textOf = (cells: readonly ScreenCell[]): string => cells.map((c) => c.ch).join('').replace(/\s+$/u, '');
const indentOf = (row: string): number => row.length - row.trimStart().length;
const isBlank = (row: string): boolean => row.trim() === '' || DRAWN_RE.test(row);

/** One row of a list: where its words start, once the pointer, the number and the check in front of them are gone. */
interface ListRow {
  column: number;
  text: string;
  pointed: boolean;
  number: number | null;
}

function listRow(row: string): ListRow {
  const pointer = POINTER_RE.exec(row);
  let column = pointer ? pointer[0].length : indentOf(row);
  let text = row.slice(column);
  const chosen = CHOSEN_RE.exec(text);
  if (chosen) {
    column += chosen[0].length;
    text = text.slice(chosen[0].length);
  }
  const number = NUMBER_RE.exec(text);
  return { column, text, pointed: !!pointer, number: number ? Number(number[1]) : null };
}

/** Did this row run into the right edge, so that `next` is the rest of its sentence? */
const wraps = (row: string, next: string, cols: number): boolean => row.length + 1 + (next.trim().split(/\s/u)[0]?.length ?? 0) > cols - 2;

interface List {
  first: number;
  options: ScreenOption[];
  at: number;
}

/** The list of options around the pointer, or null when it isn't one. */
function readList(rows: readonly string[], from: number, to: number, cols: number): List | null {
  const pointers = rows.map((row, i) => (i >= from && i < to && POINTER_RE.test(row) ? i : -1)).filter((i) => i >= 0);
  if (pointers.length !== 1) return null;
  const pointed = listRow(rows[pointers[0]]);
  const isOption = (row: string): boolean => {
    const { column, number } = listRow(row);
    return column === pointed.column && (number === null) === (pointed.number === null);
  };

  // Up and down from the pointer, over rows that belong to the list: an option, or words further in than one.
  const belongs = (row: string): boolean => !isBlank(row) && (isOption(row) || indentOf(row) > pointed.column);
  let first = pointers[0];
  while (first > from && belongs(rows[first - 1])) first -= 1;
  while (first < pointers[0] && !isOption(rows[first])) first += 1;
  let end = pointers[0] + 1;
  while (end < to && belongs(rows[end])) end += 1;

  const options: { label: string; detail: string; number: number | null }[] = [];
  let at = -1;
  let lastRow = '';
  for (const row of rows.slice(first, end)) {
    const item = listRow(row);
    if (isOption(row)) {
      if (item.pointed) at = options.length;
      const words = item.number === null ? item.text : item.text.replace(NUMBER_RE, '');
      // Two columns: the name, then what it is.
      const [label, ...rest] = words.split(/\s{2,}/u);
      options.push({ label, detail: rest.join(' '), number: item.number });
    } else if (!KEY_HINT_RE.test(row.trim())) {
      const last = options[options.length - 1];
      const words = row.trim();
      if (last.detail === '' && wraps(lastRow, row, cols)) last.label = `${last.label} ${words}`;
      else last.detail = `${last.detail} ${words}`.trim();
    }
    lastRow = row;
  }
  const inOrder = options.every((o, i) => o.number === null || o.number === (options[0].number ?? 0) + i);
  if (options.length < 2 || options.length > MAX_OPTIONS || !inOrder || options.some((o) => TICK_BOX_RE.test(o.label))) return null;
  return {
    first,
    at,
    options: options.map(({ label, detail }) => {
      const name = label.replace(/\s*[✔✓]$/u, '').replace(KEY_NAME_RE, '');
      return detail === '' ? { label: name } : { label: name, detail };
    }),
  };
}

/** The words above the options: the question itself, and the rest. */
function readWords(rows: readonly string[]): { title: string; detail: string; whole: boolean } {
  const paragraphs: string[][] = [[]];
  for (const row of rows) {
    if (isBlank(row)) paragraphs.push([]);
    else paragraphs[paragraphs.length - 1].push(row.trim());
  }
  const filled = paragraphs.filter((p) => p.length > 0);
  if (filled.length === 0) return { title: '', detail: '', whole: true };
  // The last paragraph that asks something ("Do you want to proceed?"), else the dialog's first row.
  const asks = filled.map((p) => p.join(' ')).map((p) => /[?？]$/u.test(p) && p.length <= MAX_TITLE);
  const question = asks.lastIndexOf(true);
  const [title, rest] = question >= 0
    ? [filled[question].join(' '), filled.filter((_, i) => i !== question)]
    : [filled[0][0], [filled[0].slice(1), ...filled.slice(1)]];
  const detail = rest.filter((p) => p.length > 0).map((p) => p.join('\n')).join('\n');
  return { title: title.slice(0, MAX_TITLE), detail: detail.slice(0, MAX_DETAIL), whole: title.length <= MAX_TITLE && detail.length <= MAX_DETAIL };
}

/** Where the dialog starts: under its top edge, or under the last row of the conversation. */
function topOf(rows: readonly string[], bottom: number, cols: number): { from: number; edged: boolean; found: boolean } {
  for (let y = bottom - 1; y >= 0; y--) {
    if (TOP_EDGE_RE.test(rows[y]) && rows[y].length >= cols - 1) return { from: y + 1, edged: true, found: true };
  }
  const floor = Math.max(0, bottom - MAX_ROWS);
  for (let y = bottom - 1; y >= floor; y--) {
    if (CONVERSATION_RE.test(rows[y]) && listRow(rows[y]).number === null) return { from: y + 1, edged: false, found: true };
  }
  return { from: floor, edged: false, found: false };
}

/** Without an edge (Codex), the words that go with the list at `first` end where two blank rows set them apart. */
function wordsFrom(rows: readonly string[], from: number, first: number): number {
  let y = first;
  while (y > from && isBlank(rows[y - 1])) y -= 1;
  while (y > from && !(isBlank(rows[y - 1]) && (y - 2 < from || isBlank(rows[y - 2])))) y -= 1;
  return y;
}

const idOf = (title: string, detail: string, options: readonly ScreenOption[]): string =>
  createHash('sha256').update(JSON.stringify([title, detail, ...options.map((o) => [o.label, o.detail ?? ''])])).digest('hex').slice(0, 16);

/** The question on this screen, or null when the agent's input box is there (or nothing that can be told). Pure. */
export function questionOnScreen(cells: readonly ScreenCell[][]): ScreenQuestion | null {
  if (!menuOnScreen(cells)) return null;
  const rows = cells.map(textOf);
  const cols = Math.max(0, ...cells.map((r) => r.length));
  let foot = rows.length - 1;
  while (foot >= 0 && !KEYS_RE.test(rows[foot])) foot -= 1;
  const bottom = foot >= 0 ? foot : rows.length;
  // The keys may take two rows on a narrow screen.
  const keys = rows.slice(Math.max(0, bottom - 1), Math.min(rows.length, bottom + 2)).join(' ');

  const { from, edged, found } = topOf(rows, bottom, cols);
  const searching = rows.slice(from, bottom).some((row) => SEARCH_RE.test(row));
  const list = searching ? null : readList(rows, from, bottom, cols);
  const allows = list?.options.some((o) => ALLOWS_RE.test(o.label)) ?? false;
  const pointer = rows.findIndex((row, y) => y >= from && y < bottom && POINTER_RE.test(row));
  const end = list?.first ?? (pointer >= 0 ? pointer : bottom);
  // Without an edge and without a list, the rows above are the conversation's, not the panel's.
  // Above a "Yes" nothing is left out: what looks like the start of the question may be a command's own blank lines.
  const start = edged || allows ? from : wordsFrom(rows, from, end);
  const words = list || edged ? readWords(rows.slice(start, end)) : { title: '', detail: '', whole: true };
  // Its top is off the screen, or it is too long for a card: a "Yes" from there would allow something nobody saw.
  const options = list && !(allows && !(found && words.whole)) ? list.options : [];
  return {
    id: idOf(words.title, list ? words.detail : '', options),
    title: words.title,
    // A panel's own rows (settings, a status) say nothing on a button.
    ...(list && words.detail !== '' ? { detail: words.detail } : {}),
    options,
    at: options.length > 0 ? list!.at : -1,
    // A tall panel leaves no room for its key hints, and Esc closes every panel with an edge.
    canClose: CLOSES_RE.test(keys) || (foot < 0 && edged),
  };
}
