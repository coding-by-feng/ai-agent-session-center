// @vitest-environment jsdom
// rowSheet.test.ts — editing one "Not sent yet" row on the phone (Jan 2 2027).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openRowSheet } from './rowSheet.js';

const box = (): HTMLTextAreaElement => document.querySelector('.call-row-box') as HTMLTextAreaElement;
const press = (name: string): void => { Array.from(document.querySelectorAll('button')).find((b) => b.textContent === name)?.click(); };
const type = (text: string): void => { box().value = text; box().dispatchEvent(new Event('input')); };

describe('openRowSheet', () => {
  afterEach(() => { document.body.replaceChildren(); });

  it('starts with the words, and saves them trimmed', () => {
    const save = vi.fn();
    const onClosed = vi.fn();
    openRowSheet('make it blu', { save, onClosed });
    expect(box().value).toBe('make it blu');
    expect(document.activeElement).toBe(box());
    type(' make it blue ');
    press('Save');
    expect(save).toHaveBeenCalledWith('make it blue');
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(box()).toBeNull();
  });

  it('can not save nothing; Cancel and Escape leave it as it was', () => {
    const save = vi.fn();
    openRowSheet('a', { save, onClosed: vi.fn() });
    type('   ');
    press('Save');
    expect(box()).not.toBeNull();
    press('Cancel');
    expect(box()).toBeNull();
    openRowSheet('a', { save, onClosed: vi.fn() });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(box()).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });
});
