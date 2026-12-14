/**
 * The session's `/btw` side answers as chat entries (Oct 25 2026). Claude never writes a `/btw`
 * exchange to the transcript, so the server reads it off the terminal (`server/btwCapture.ts`) and
 * sends it on the session; the chat merges it in by time as a `/btw <question>` command row.
 */
import type { BtwAnswer } from '@/types/session';
import type { ChatCommandEntry, ChatEntry } from '@/types/chat';

/** One `/btw` exchange as a command entry. Keyed by its capture time, so a growing answer keeps its row. */
export const btwEntry = (b: BtwAnswer): ChatCommandEntry => ({
  kind: 'command',
  key: `btw:${b.at}`,
  timestamp: b.at,
  name: 'btw',
  args: b.question,
  output: b.answer,
});

/**
 * `entries` (oldest first) with the `/btw` answers placed by time. An answer older than the oldest
 * loaded entry is left out while older pages remain (`hasOlder`): it belongs to a page not loaded yet.
 */
export function withBtwEntries(
  entries: readonly ChatEntry[],
  answers: readonly BtwAnswer[] | undefined,
  hasOlder: boolean,
): readonly ChatEntry[] {
  if (!answers || answers.length === 0) return entries;
  const oldest = entries.length ? entries[0].timestamp : 0;
  const extra = answers.filter((b) => !hasOlder || b.at >= oldest).map(btwEntry);
  if (extra.length === 0) return entries;
  const out: ChatEntry[] = [];
  let i = 0;
  for (const entry of entries) {
    while (i < extra.length && extra[i].timestamp < entry.timestamp) out.push(extra[i++]);
    out.push(entry);
  }
  while (i < extra.length) out.push(extra[i++]);
  return out;
}

/** A list item, numbered step or quote: it starts a line of its own, never continues the one before. */
const OWN_LINE_RE = /^\s*(?:[-*•+]\s|\d+[.)]\s|>\s|#)/;
/** Up to this many characters short of the widest line still counts as run to the panel's edge (a word wrapped). */
const WRAP_SLACK = 15;
/** Narrower answers than this were not wrapped by the terminal. */
const MIN_WRAP_WIDTH = 40;

/**
 * A `/btw` answer with the terminal's soft wraps undone (Dec 14 2026). It is read off the screen, so every wrap at
 * the panel's width became a line break: on a phone that reads ragged, and a copied prompt pastes broken. A line that
 * ran to the widest line's length (within `WRAP_SLACK`) joins the next, unless the next is blank or starts its own
 * line (a list item, step, quote or heading). Short lines keep their breaks: they were the answer's own.
 */
export function reflowTerminalText(text: string): string {
  const lines = text.split('\n');
  const width = Math.max(0, ...lines.map((l) => cells(l.trimEnd())));
  if (width < MIN_WRAP_WIDTH) return text;
  const out: string[] = [];
  let joinNext = false;
  let inFence = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    const blank = line.trim() === '';
    const fence = FENCE_RE.test(line);
    // Code and table rows keep every break: joining them breaks a pasted command or a table (Dec 14 2026 review).
    const keep = inFence || fence || TABLE_ROW_RE.test(line);
    if (joinNext && !blank && !keep && !OWN_LINE_RE.test(line) && out.length > 0) {
      const prev = out[out.length - 1];
      const next = line.trimStart();
      // Chinese, Japanese and Korean run on without a space.
      const gap = WIDE_RE.test(prev.slice(-1)) || WIDE_RE.test(next.charAt(0)) ? '' : ' ';
      out[out.length - 1] = `${prev}${gap}${next}`;
    } else {
      out.push(line);
    }
    if (fence) inFence = !inFence;
    joinNext = !blank && !keep && cells(line) >= width - WRAP_SLACK;
  }
  return out.join('\n');
}

/** A Markdown code fence line. */
const FENCE_RE = /^\s*(?:```|~~~)/;
/** A Markdown table row. */
const TABLE_ROW_RE = /^\s*\|/;
/** A character a terminal draws two cells wide (CJK, Hangul, full-width forms). */
const WIDE_RE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;

/** A line's width in terminal cells, so wrapped Chinese is measured the way the terminal wrapped it. */
function cells(line: string): number {
  let n = 0;
  for (const ch of line) n += WIDE_RE.test(ch) ? 2 : 1;
  return n;
}
