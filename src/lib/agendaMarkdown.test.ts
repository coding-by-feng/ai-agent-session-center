import { describe, expect, it } from 'vitest';
import { applyMarkdown, detailsSnippet, formatBytes, mentionedMediaIds, withoutMedia } from './agendaMarkdown';

const ID = 'a'.repeat(32);

describe('detailsSnippet', () => {
  it('drops pictures and Markdown marks, keeps words and link text', () => {
    const md = `## Steps\n- **check** expiry on _prod_\n- see [the runbook](https://x.test/rb)\n![shot](/api/agenda-media/${ID}.png)\n\`kubectl get\``;
    expect(detailsSnippet(md)).toBe('Steps check expiry on prod see the runbook kubectl get');
  });
  it('keeps a bare address so the card can still link it', () => {
    expect(detailsSnippet('[](https://x.test)')).toBe('https://x.test');
  });
  it('leaves snake_case words alone', () => {
    expect(detailsSnippet('rename my_var_name')).toBe('rename my_var_name');
  });
});

describe('applyMarkdown', () => {
  it('wraps the selection, or a placeholder it selects', () => {
    expect(applyMarkdown('make it bold', 8, 12, 'bold')).toEqual({ text: 'make it **bold**', start: 10, end: 14 });
    const empty = applyMarkdown('', 0, 0, 'italic');
    expect(empty.text).toBe('_italic text_');
    expect(empty.text.slice(empty.start, empty.end)).toBe('italic text');
  });
  it('selects the address of a new link', () => {
    const r = applyMarkdown('see docs', 4, 8, 'link');
    expect(r.text).toBe('see [docs](https://)');
    expect(r.text.slice(r.start, r.end)).toBe('https://');
  });
  it('marks every selected line as a list', () => {
    expect(applyMarkdown('a\nb\nc', 0, 3, 'bullets').text).toBe('- a\n- b\nc');
    expect(applyMarkdown('x\na\nb', 3, 5, 'numbers').text).toBe('x\n1. a\n2. b');
  });
  it('fences multi-line code, ticks one line', () => {
    expect(applyMarkdown('a\nb', 0, 3, 'code').text).toBe('```\na\nb\n```');
    expect(applyMarkdown('ls', 0, 2, 'code').text).toBe('`ls`');
  });
});

describe('attachment references', () => {
  it('finds and removes them', () => {
    const md = `top\n![a](/api/agenda-media/${ID}.png)\n[b](/api/agenda-media/${ID})\nend`;
    expect(mentionedMediaIds(md)).toEqual([ID]);
    expect(withoutMedia(md, ID)).toBe('top\nend');
  });
});

describe('formatBytes', () => {
  it('reads as people do', () => {
    expect(formatBytes(12)).toBe('12 B');
    expect(formatBytes(340 * 1024)).toBe('340 KB');
    expect(formatBytes(1.25 * 1024 * 1024)).toBe('1.3 MB');
  });
});
