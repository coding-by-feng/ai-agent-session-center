// test/headlessScreen.test.ts — a terminal's screen, read off its raw output (Dec 24 2026).
// Reading takes a moment. A question the agent draws meanwhile must be on the screen that comes back: AASC presses Enter
// by what it sees there, and an Enter in an open permission question allows it.
import { describe, it, expect, vi } from 'vitest';
import { renderScreenCells, type ScreenCell } from '../server/headlessScreen.js';

const rowsOf = (cells: ScreenCell[][]): string[] => cells.map((row) => row.map((c) => c.ch).join('').trimEnd());
const BOX = '❯ run the tests';
const QUESTION = '\x1b[2J\x1b[HDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No';

describe('the screen as it is when the answer comes', () => {
  it('shows what the terminal printed while it was being read', async () => {
    let draw: (chunk: string) => void = () => {};
    const stop = vi.fn();
    const reading = renderScreenCells({ bytes: Buffer.from(BOX), cols: 40, rows: 4 }, (d) => { draw = d; return stop; });
    draw(QUESTION);
    expect(rowsOf(await reading)).toEqual(['Do you want to proceed?', '❯ 1. Yes', '  2. No', '']);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('also what only arrives once the long part has been read', async () => {
    let draw: (chunk: string) => void = () => {};
    const history = 'an earlier line\r\n'.repeat(20_000);
    const reading = renderScreenCells({ bytes: Buffer.from(`${history}\x1b[2J\x1b[H${BOX}`), cols: 40, rows: 4 }, (d) => { draw = d; return () => {}; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    draw(QUESTION);
    expect(rowsOf(await reading)[1]).toBe('❯ 1. Yes');
  });

  it('and is the plain replay when nothing follows', async () => {
    expect(rowsOf(await renderScreenCells({ bytes: Buffer.from(BOX), cols: 40, rows: 2 }))).toEqual([BOX, '']);
  });
});
