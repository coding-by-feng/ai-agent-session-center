/**
 * @module claudeInputBoxRules
 * How Claude Code's input box is drawn, shared by the screen readers that look for it
 * (inputBoxCapture.ts, promptSuggestionCapture.ts, promptOnScreen.ts).
 *
 *   ─────────────────────────────── Phonedesk ─   ← top rule: carries the session's `-n` name
 *   ❯ typed text
 *   ────────────────────────────────────────────   ← bottom rule: plain
 *
 * Claude Code 2.1.325 (tmux probe, Nov 16 2026) draws the `-n` name at the right end of the top rule,
 * followed by one ` ─`. Every Claude session the dashboard launches has a name (appendSessionName), so
 * a reader that wants a plain top rule never finds the box. A name too long for the row pushes every
 * leading dash out and is cut with `…`: ` Translate → 简体中文 · … th… ─`.
 */

/** A plain rule: the bottom of the box, or the top of an unnamed session's box. */
export const RULE_RE = /^\s*─{10,}\s*$/;

/**
 * The box's top rule: plain, or any dashes, then the session name, then ` ─` at the end.
 * Only ever tested on the row directly above a `❯` row (or as the first rule found going up from
 * the bottom rule), so a text row ending in ` ─` elsewhere on screen is never taken for it.
 */
export const TOP_RULE_RE = /^(?:\s*─{10,}\s*|\s*─*\s+\S.*\s─\s*)$/u;

/** The prompt glyph that starts the box's first row. */
export const PROMPT_RE = /^\s*[❯>]\s?/u;

/** A row someone could pick: a dialog's, or one in the agents list. */
const POINTER_RE = /^\s*[❯›>]\s?/u;
/** Rows a CLI draws under the box (mode line, hints, notices). A dialog is taller. */
const MAX_FOOTER_ROWS = 6;
/**
 * The list of running agents under the box (Claude Code 2.1.357): `⏺ main`, `◯ general-purpose  Check part 1   4s`,
 * `↓ 4 more`, with `❯` in front of the one picked with ↓. Five agents already made the footer too tall to be one.
 */
const AGENT_ROW_RE = /^\s*(?:[❯›>]\s+)?[⏺◯○●◉◎]\s+\S|^\s*[↑↓]\s+\d+\s+more\s*$/u;

/**
 * The rows under a possible input box: null when they can't be its footer (a dialog's options are there). `picked`: one
 * of the agents listed there is picked, so an Enter opens that agent instead of sending the box's text.
 */
export function readBoxFooter(rows: readonly string[]): { picked: boolean } | null {
  const agents = rows.filter((r) => AGENT_ROW_RE.test(r));
  const rest = rows.filter((r) => r.trim() !== '' && !AGENT_ROW_RE.test(r));
  if (rest.length > MAX_FOOTER_ROWS || rest.some((r) => POINTER_RE.test(r))) return null;
  return { picked: agents.some((r) => POINTER_RE.test(r)) };
}

/** The top rule of a box that holds more rows than it shows: `─── ↑ 30 more ─────` (Claude Code 2.1.357). */
export const SCROLLED_TOP_RE = /^\s*─+\s+↑\s+\d+\s+more\s+─+\s*$/u;

/**
 * Is this row (after its glyph) only a hint? Claude and Codex draw a hint dim, but the cursor sits on its first letter
 * and draws that one bright: `❯ Press up to edit queued messages` has one letter that is not dim (Dec 24 2026; it used to
 * read as a typed "P").
 */
export function isHintUnderCursor(cells: readonly { ch: string; dim: boolean }[]): boolean {
  const drawn = cells.findIndex((c) => c.ch.trim() !== '');
  if (drawn < 0 || cells[drawn].dim) return false;
  return cells[drawn + 1]?.dim === true && cells.slice(drawn + 1).every((c) => c.dim || c.ch.trim() === '');
}
