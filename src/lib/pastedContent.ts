/**
 * @module pastedContent
 * Claude Code writes a long typed or pasted prompt into its transcript (and hooks) wrapped as
 * `<pasted_content id="6cfb">…</pasted_content>`. The chat shows the person's text, not the tags, and the "just sent"
 * bubble matches the row through them (Dec 16 2026: the raw tag showed, and the bubble never cleared). Pure, shared by
 * the server's transcript reader and the page.
 */

const OPEN = /<pasted_content\b[^>]*>[ \t]*\n?/g;
// Dec 18 2026: Claude Code also writes the id on the closing tag (`</pasted_content id="f54a">`).
const CLOSE = /\n?[ \t]*<\/pasted_content\b[^>]*>/g;
/**
 * Where Claude Code cut one long paste into pieces (~1,100 characters each, one id): a close, blank lines, an open.
 * The cut falls anywhere, mid-word too ("p" | "rompt"), so the pieces join with nothing between them.
 */
const SEAM = /\n?[ \t]*<\/pasted_content\b[^>]*>\s*<pasted_content\b[^>]*>[ \t]*\n?/g;

/** The text without the wrapper's tags; typed text around the pastes is kept. */
export function unwrapPastedContent(text: string): string {
  if (!text.includes('pasted_content')) return text;
  return text.replace(SEAM, '').replace(OPEN, '').replace(CLOSE, '').trim();
}
