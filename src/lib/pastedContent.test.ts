// Claude Code's wrapper round a long pasted prompt (Dec 16 2026): the chat shows the text, never the tags.
import { describe, expect, it } from 'vitest';
import { unwrapPastedContent } from './pastedContent';

describe('unwrapPastedContent', () => {
  it('drops the opening and closing tags and the line breaks they sit on', () => {
    expect(unwrapPastedContent('<pasted_content id="6cfb">\nKason, I watched it.\n</pasted_content>')).toBe('Kason, I watched it.');
    expect(unwrapPastedContent('<pasted_content id="6cfb">Kason, I watched it.')).toBe('Kason, I watched it.');
  });

  it('keeps typed text around one or more pastes', () => {
    expect(unwrapPastedContent('Fix this:\n<pasted_content id="a">\nerror 1\n</pasted_content>\nand this\n<pasted_content id="b">error 2</pasted_content>'))
      .toBe('Fix this:\nerror 1\nand this\nerror 2');
  });

  it('leaves text without the wrapper as it is', () => {
    expect(unwrapPastedContent('a <b> c\n\n d')).toBe('a <b> c\n\n d');
  });

  // Dec 18 2026 (Claude Code 2.1.3xx, seen on the Mac mini): a long prompt is cut into ~1,100-character pastes that all
  // share one id, the closing tag carries the id too, and a cut can fall mid-word ("p" | "rompt").
  it('joins the pieces of a long paste and drops closing tags that carry an id', () => {
    const row = '\n\n<pasted_content id="f54a">\ntokens and p\n</pasted_content id="f54a">\n\n\n<pasted_content id="f54a">\nrompt templates.\n</pasted_content id="f54a">\n\nlike are these duplicated?';
    expect(unwrapPastedContent(row)).toBe('tokens and prompt templates.\n\nlike are these duplicated?');
  });
});
