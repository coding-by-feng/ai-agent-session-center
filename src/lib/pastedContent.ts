/**
 * @module pastedContent
 * Claude Code writes a long typed or pasted prompt into its transcript (and hooks) wrapped as
 * `<pasted_content id="6cfb">…</pasted_content>`. The chat shows the person's text, not the tags, and the "just sent"
 * bubble matches the row through them (Dec 16 2026: the raw tag showed, and the bubble never cleared). Pure, shared by
 * the server's transcript reader and the page.
 */

const OPEN = /<pasted_content\b[^>]*>[ \t]*\n?/g;
const CLOSE = /\n?[ \t]*<\/pasted_content>/g;

/** The text without the wrapper's tags; typed text around the pastes is kept. */
export function unwrapPastedContent(text: string): string {
  if (!text.includes('pasted_content')) return text;
  return text.replace(OPEN, '').replace(CLOSE, '').trim();
}
