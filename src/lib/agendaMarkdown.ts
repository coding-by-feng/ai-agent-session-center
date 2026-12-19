/**
 * agendaMarkdown.ts — pure text helpers for a task's Markdown details (Dec 19 2026). Import-free: the cards that
 * use `detailsSnippet` are on the AGENDA tab's first paint, and the Markdown renderer stays lazy.
 */

/** The agenda's own attachment URLs, as the server makes them (server/agendaMedia.ts). */
export const AGENDA_MEDIA_URL_RE = /\/api\/agenda-media\/([a-f0-9]{32})(?:\.[a-z0-9]{1,8})?/g;

/** Attachment ids a description mentions. */
export function mentionedMediaIds(text: string): string[] {
  return [...new Set([...text.matchAll(AGENDA_MEDIA_URL_RE)].map((m) => m[1]))];
}

/**
 * One plain line or two for a card: images and links lose their Markdown, emphasis and list marks go, code keeps
 * its text. A picture is left out (the card shows its thumbnail instead); a link keeps its words, or its address
 * when it has none, so the card's own linkifier still finds it.
 */
export function detailsSnippet(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_m, words: string, href: string) => (words.trim() ? words : href))
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^*\w])[*_]([^*_\n]+)[*_](?=[^*\w]|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

export type MarkdownAction = 'bold' | 'italic' | 'bullets' | 'numbers' | 'link' | 'code';

/**
 * Apply a toolbar action to the selection [start, end) of `text`. Returns the new text and the selection to set.
 * Wrapping actions wrap the selection (or insert a placeholder); list actions prefix each selected line.
 */
export function applyMarkdown(text: string, start: number, end: number, action: MarkdownAction): { text: string; start: number; end: number } {
  const sel = text.slice(start, end);
  const wrap = (open: string, close: string, placeholder: string) => {
    const inner = sel || placeholder;
    const next = text.slice(0, start) + open + inner + close + text.slice(end);
    return { text: next, start: start + open.length, end: start + open.length + inner.length };
  };
  switch (action) {
    case 'bold': return wrap('**', '**', 'bold text');
    case 'italic': return wrap('_', '_', 'italic text');
    case 'code': return sel.includes('\n') ? wrap('```\n', '\n```', '') : wrap('`', '`', 'code');
    case 'link': {
      const words = sel || 'link text';
      const next = `${text.slice(0, start)}[${words}](https://)${text.slice(end)}`;
      const urlAt = start + words.length + 3;
      return { text: next, start: urlAt, end: urlAt + 'https://'.length };
    }
    case 'bullets':
    case 'numbers': {
      const lineStart = text.lastIndexOf('\n', start - 1) + 1;
      const lines = text.slice(lineStart, end).split('\n');
      const marked = lines.map((line, i) => (action === 'bullets' ? `- ${line}` : `${i + 1}. ${line}`)).join('\n');
      const next = text.slice(0, lineStart) + marked + text.slice(end);
      return { text: next, start: lineStart, end: lineStart + marked.length };
    }
  }
}

/** Remove every Markdown image/link that points at one attachment (when the attachment is removed). */
export function withoutMedia(text: string, id: string): string {
  const url = new RegExp(`!?\\[[^\\]]*\\]\\(/api/agenda-media/${id}(?:\\.[a-z0-9]{1,8})?\\)\\n?`, 'g');
  return text.replace(url, '');
}

/** "1.2 MB", "340 KB", "12 B". */
export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
