/**
 * @module promptOnScreen
 * What an agent's terminal shows of a prompt AASC typed (Dec 24 2026): still in the input box, gone from it, or a
 * question where the box was. The Mac looks before it types, before its Enter, and before every Enter it presses again
 * (promptSubmit.ts).
 *
 * Why: after an account switch, an older Claude session answered the first message with a question AASC had never heard
 * of. No hook says so, so the repeated Enter picked an answer in it, and five sessions closed in half an hour. An open
 * `/btw` panel is as bad: it swallows the typed text and the Enter only closes it.
 *
 * Read off the screen, by what Claude Code 2.1.357 and Codex 0.179.0 draw (test/fixtures/agent-screens.json):
 *
 *   ──────────────── Phonedesk ─    ← top rule (Claude puts the session's name in it)
 *   ❯ typed text                    ← Codex: `› typed text`. Dim text is a hint, never typed
 *   ─────────────────────────────
 *     ⏸ manual mode on              ← a short footer, and the list of running agents
 *
 * - A dialog replaces the box, so a menu is only looked for where there is no box: `❯ 1. Yes` among numbered rows, or a
 *   key hint at the bottom ("esc to cancel"). Without such evidence the screen is `unreadable`, never `menu`: a CLI that
 *   one day draws its box differently must not stop every send.
 * - Text compares by letters and digits only: a wrapped row, a drawn `!` glyph or a tab reads differently and is the same
 *   prompt. `[Pasted text #1 +27 lines]` and `[Image #3]` stand for the part of the prompt they hide.
 * - A box with more text than fits shows its end (Claude: `─── ↑ 30 more ───`, Codex: a box as tall as the screen): that
 *   end must be the prompt's own.
 */
import type { ScreenCell } from './headlessScreen.js';
import { RULE_RE, SCROLLED_TOP_RE, TOP_RULE_RE, isHintUnderCursor, readBoxFooter } from './claudeInputBoxRules.js';

export type PromptOnScreen =
  /** Its text is in the input box, unsent: an Enter submits it. */
  | 'in-box'
  /** The input box is there and empty. */
  | 'box-empty'
  /** It holds the prompt, but an Enter must not be pressed: other words are with it, or the keys go elsewhere. */
  | 'mixed'
  /** The input box holds other words (someone typing, or only a part of the prompt so far). */
  | 'other-text'
  /** A question, menu or panel is where the input box was: a key would answer or close it. */
  | 'menu'
  /** None of these can be told. */
  | 'unreadable';

export interface TypedPrompt {
  text: string;
  /** The image files typed under the text. */
  imagePaths?: readonly string[];
}

/** What starts the box's first row: Claude's ❯ (`!` in shell mode, `>` in older versions), Codex's ›. */
const GLYPH_RE = /^\s*[❯›>!#]\s?/u;
/** A box taller than this is not an input box. */
const MAX_BOX_ROWS = 60;
/** Codex keeps one blank row above a box that fills the screen. */
const FULL_BOX_TOP = 1;

/** The CLIs' stand-ins for a pasted text and for an image. */
const PASTE_MARK = String.raw`\[(?:\.{3})?(?:Pasted (?:text|content)|Truncated text)[^\]]*\]`;
const IMAGE_MARK = String.raw`\[Image[^\]]*\]`;
const MARK_RE = new RegExp(`${PASTE_MARK}|${IMAGE_MARK}`, 'giu');
const IMAGE_MARK_RE = new RegExp(IMAGE_MARK, 'iu');
/** A shorter prompt is never folded into a paste marker, so a marker is someone else's paste. */
const FOLDED_MIN_CHARS = 300;
/** The visible end of a scrolled box must match at least this much of the prompt, or all of it. */
const TAIL_MIN_KEY = 16;

/** The top edge of a Claude panel (/status, /config). A long one leaves no room for its key hints. */
const PANEL_TOP_RE = /^\s*▔{20,}\s*$/u;
/** Rows from the bottom in which a menu's options are looked for. */
const MENU_ROWS = 24;
/** The key hints under a menu, on up to this many rows (a narrow terminal wraps them). */
const HINT_ROWS = 3;
const OPTION_RE = /^\s*(?:[❯›]\s*)?\d{1,2}[.)]\s+\S/u;
const PICKED_RE = /^\s*[❯›]\s*\d{1,2}[.)]\s+\S/u;
/** A line of the conversation, or a pointer in some other frame: what comes after a message, never after a menu. */
const PAST_MENU_RE = /^[\s│┃|╎┆]*[❯›⏺⎿✻∷•]/u;
const HINT_RE = /\b(?:esc|escape|enter|return|space|tab|ctrl\+[a-z])\s+(?:to\s+)?(?:cancel|close|confirm|select|submit|save|toggle|continue|exit|back|go back|amend|resume|dismiss)\b|[↑↓][^·]{0,8}\sto navigate\b/iu;

const textOf = (cells: readonly ScreenCell[]): string => cells.map((c) => c.ch).join('');
/** The row's typed characters: dim cells (a hint, a suggested next prompt) become blanks. */
const typedOf = (cells: readonly ScreenCell[]): string => cells.map((c) => (c.dim ? ' ' : c.ch)).join('');

const glyphLength = (row: string): number => [...(GLYPH_RE.exec(row)?.[0] ?? '')].length;

interface InputBox {
  /** The typed text, rows joined with a space. */
  text: string;
  /** How many screen rows it fills. */
  rows: number;
  /** False when only its end is on screen (more text than fits). */
  whole: boolean;
  /** It reaches the top of the screen: its first rows may be hidden without a mark (Codex). */
  full: boolean;
  /** The keys go to the list of agents under it, not to the box (Claude, after ↓). */
  aside: boolean;
  /** The screen row of its top edge; -1 when that is off the screen. */
  top: number;
}

/** The live input box at the bottom of the screen, or null when something else is there. */
export function inputBoxOnScreen(rows: readonly ScreenCell[][]): InputBox | null {
  const shown = rows.map(textOf);
  let close = shown.length - 1;
  while (close >= 0 && !RULE_RE.test(shown[close])) close--;
  if (close < 1) return null;
  const footer = readBoxFooter(shown.slice(close + 1));
  if (!footer) return null;

  let top = close - 1;
  const lowest = Math.max(0, close - 1 - MAX_BOX_ROWS);
  while (top >= lowest && !TOP_RULE_RE.test(shown[top]) && !SCROLLED_TOP_RE.test(shown[top])) top--;
  const ruled = top >= lowest;
  if (ruled && top === close - 1) return null;
  const whole = ruled && GLYPH_RE.test(shown[top + 1]);
  const body = rows.slice(ruled ? top + 1 : lowest, close);
  if (whole && body.length === 1 && isHintUnderCursor(body[0].slice(glyphLength(shown[top + 1])))) return { text: '', rows: 1, whole, full: false, aside: footer.picked, top };
  const text = body.map((cells, i) => typedOf(whole && i === 0 ? cells.slice(glyphLength(shown[top + 1])) : cells).trim()).join(' ').trim();
  return { text, rows: body.length, whole, full: ruled && top <= FULL_BOX_TOP && body.length > 1, aside: footer.picked, top: ruled ? top : -1 };
}

/** What two texts are compared by: their letters and digits, or every character when there are none (an emoji). */
function keyOf(text: string): string {
  const plain = text.normalize('NFKC').toLowerCase();
  return plain.replace(/[^\p{L}\p{N}]+/gu, '') || plain.replace(/\s+/g, '');
}

/** Is `shown` the prompt `ours`, as the box draws it (its folded parts standing in for what they hide)? */
function isPrompt(shown: string, typed: TypedPrompt): boolean {
  const images = typed.imagePaths ?? [];
  const full = [typed.text, ...images].join('\n');
  const ours = keyOf(full);
  const marks = shown.match(MARK_RE) ?? [];
  if (marks.length === 0) return keyOf(shown) === ours;
  const imageMarks = marks.filter((m) => IMAGE_MARK_RE.test(m)).length;
  if (imageMarks > images.length) return false;
  if (marks.length > imageMarks && full.length < FOLDED_MIN_CHARS) return false;

  // What is still readable between the marks must be the prompt's, in order, from its start to its end.
  const parts = shown.split(MARK_RE).map((p) => (/[\p{L}\p{N}]/u.test(p) ? keyOf(p) : ''));
  const [first, ...rest] = parts;
  const last = rest.pop() ?? '';
  if (!ours.startsWith(first)) return false;
  let from = first.length;
  for (const part of rest) {
    const at = ours.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return ours.length - last.length >= from && ours.endsWith(last);
}

/** Is the visible end of a scrolled box the end of this prompt? */
function isPromptEnd(shown: string, typed: TypedPrompt): boolean {
  const ours = keyOf([typed.text, ...(typed.imagePaths ?? [])].join('\n'));
  const end = keyOf(shown);
  return end.length >= Math.min(TAIL_MIN_KEY, ours.length) && end.length > 0 && ours.endsWith(end);
}

/**
 * Is a question, a menu or a panel where the input box should be? Only on what it draws itself: a panel's top edge, a
 * picked option among numbered ones, or key hints on the last rows.
 */
export function menuOnScreen(rows: readonly ScreenCell[][]): boolean {
  const box = inputBoxOnScreen(rows);
  if (box?.whole) return false;
  const shown = rows.map(textOf).filter((r) => r.trim() !== '');
  if (shown.some((r) => PANEL_TOP_RE.test(r))) return true;
  if (HINT_RE.test(shown.slice(-HINT_ROWS).map((r) => r.trim()).join(' '))) return true;
  const low = shown.slice(-MENU_ROWS);
  const lastMark = low.map((r) => PAST_MENU_RE.test(r)).lastIndexOf(true);
  return lastMark >= 0 && PICKED_RE.test(low[lastMark]) && low.filter((r) => OPTION_RE.test(r)).length > 1;
}

/** What the screen shows of the prompt AASC typed. Pure. */
export function promptOnScreen(rows: readonly ScreenCell[][], typed: TypedPrompt): PromptOnScreen {
  const box = inputBoxOnScreen(rows);
  if (box?.whole) {
    if (box.text === '') return 'box-empty';
    if (isPrompt(box.text, typed) || (box.full && isPromptEnd(box.text, typed))) return box.aside ? 'mixed' : 'in-box';
    const ours = keyOf([typed.text, ...(typed.imagePaths ?? [])].join('\n'));
    return ours !== '' && keyOf(box.text).includes(ours) ? 'mixed' : 'other-text';
  }
  if (box && isPromptEnd(box.text, typed)) return box.aside ? 'mixed' : 'in-box';
  return menuOnScreen(rows) ? 'menu' : 'unreadable';
}
