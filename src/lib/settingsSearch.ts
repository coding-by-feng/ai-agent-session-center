/**
 * settingsSearch — which Settings sections a search shows (Dec 15 2026). Pure, so it is tested without a DOM.
 *
 * A query matches a section when every word of it appears in the section's text (its heading, labels, descriptions
 * and option names), in any order and any case: "voice key" finds "Voice calls … OpenAI API key".
 */

/** The query's words, lower case; empty for a blank query. */
export function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function matchesQuery(text: string, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const haystack = text.toLowerCase().replace(/\s+/g, ' ');
  return words.every((w) => haystack.includes(w));
}
