import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKeyBurst } from './keyBurst';

describe('createKeyBurst', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('sends a key at once, and the next one too when a person types it', () => {
    const sent: string[] = [];
    const keys = createKeyBurst((d) => sent.push(d));
    keys.push('a');
    expect(sent).toEqual(['a']);
    vi.advanceTimersByTime(30);
    keys.push('b');
    expect(sent).toEqual(['a', 'b']);
  });

  it('keeps 900 characters typed by a program whole, in order, under 100 messages, with Enter on its own', () => {
    const sent: string[] = [];
    const keys = createKeyBurst((d) => sent.push(d));
    const text = Array.from({ length: 900 }, (_, i) => String.fromCharCode(0x4e00 + i)).join('');
    for (const c of text) keys.push(c);
    keys.push('\r');
    vi.advanceTimersByTime(1000);
    expect(sent.join('')).toBe(`${text}\r`);
    expect(sent.at(-1)).toBe('\r');
    expect(sent.length).toBeLessThan(100);
  });

  it('never joins Esc to a letter, and sends what waits when the terminal goes', () => {
    const sent: string[] = [];
    const keys = createKeyBurst((d) => sent.push(d));
    ['x', '\u001b', 'b', 'c'].forEach(keys.push);
    keys.flush();
    expect(sent).toEqual(['x', '\u001b', 'bc']);
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(3);
  });
});
