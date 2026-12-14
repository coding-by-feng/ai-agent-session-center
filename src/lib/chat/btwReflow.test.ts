// A /btw answer is read off the terminal screen, so the terminal's soft wraps are hard line breaks (Dec 14 2026).
// The phone reflows only those: a line that ran to the panel's width joins the next; short lines, blank lines and
// list items keep their own line, so the answer's real structure survives (and a copied prompt pastes cleanly).
import { describe, expect, it } from 'vitest';
import { reflowTerminalText } from './btwEntries';

const W = 'x'.repeat(70);

describe('reflowTerminalText', () => {
  it('joins a line that ran to the width with the next', () => {
    const wrapped = `${W} name, link, platforms, what brings users back\nevery day, how it makes money.`;
    const long = `${'a'.repeat(60)} and the rest of a long line that wraps here`;
    const text = [long, 'onto this line.', '', wrapped].join('\n');
    expect(reflowTerminalText(text)).toBe(`${long} onto this line.\n\n${W} name, link, platforms, what brings users back every day, how it makes money.`);
  });

  it('keeps short lines, headings and list items on their own lines', () => {
    const text = [
      `Paste this into ChatGPT with web search on, and keep the table format exactly as it is ${'b'.repeat(10)}`,
      '',
      'MY PRODUCT',
      'A virtual pet app for couples.',
      `- Each person adopts a pet that lives on the desktop or phone and can chat using AI, which ${'c'.repeat(8)}`,
      '- Free plan.',
      '1. Couple apps with a shared pet',
    ].join('\n');
    expect(reflowTerminalText(text)).toBe(text);
  });

  it('joins a wrapped list item but not the next item', () => {
    const item = `- Each person adopts a pet that lives on the desktop or phone and can chat ${'d'.repeat(6)}`;
    const text = [item, '  using AI.', '- Free plan.', 'short'].join('\n');
    expect(reflowTerminalText(text)).toBe(`${item} using AI.\n- Free plan.\nshort`);
  });

  it('leaves short answers alone', () => {
    expect(reflowTerminalText('Yes.\nIt is.')).toBe('Yes.\nIt is.');
  });

  // Dec 14 2026 review: code, tables and Chinese.
  it('never joins lines inside a fenced code block, or table rows', () => {
    const code = ['```', `${'a'.repeat(70)} --flag`, 'second command line', '```'].join('\n');
    expect(reflowTerminalText(code)).toBe(code);
    const table = [`| ${'x'.repeat(66)} |`, `| ${'y'.repeat(66)} |`].join('\n');
    expect(reflowTerminalText(table)).toBe(table);
  });

  it('joins wrapped Chinese without a space, measuring wide characters as two cells', () => {
    const line1 = '这是一个很长的中文回答'.repeat(4); // 44 characters = 88 cells: ran to the edge
    const text = `${line1}\n继续这句话。`;
    expect(reflowTerminalText(text)).toBe(`${line1}继续这句话。`);
  });
});

