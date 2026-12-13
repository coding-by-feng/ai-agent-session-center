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
  const width = Math.max(0, ...lines.map((l) => l.trimEnd().length));
  if (width < MIN_WRAP_WIDTH) return text;
  const out: string[] = [];
  let joinNext = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    const blank = line.trim() === '';
    if (joinNext && !blank && !OWN_LINE_RE.test(line) && out.length > 0) {
      out[out.length - 1] = `${out[out.length - 1]} ${line.trimStart()}`;
    } else {
      out.push(line);
    }
    joinNext = !blank && line.length >= width - WRAP_SLACK;
  }
  return out.join('\n');
}
