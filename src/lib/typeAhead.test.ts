// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { holdTypeAhead, terminalInputOf } from './typeAhead';

const key = (k: string, init: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init });

describe('typeAhead', () => {
  it('holds what is typed, in order, and hands it back once', () => {
    const hold = holdTypeAhead(window);
    for (const k of ['y', 'p', ' ', 'e', 'Backspace', 'd', 'Enter']) document.body.dispatchEvent(key(k));
    expect(hold.release()).toBe('yp e\x7fd\r');
    expect(hold.release()).toBe('');
  });

  it('keeps held keys from the page (no default action, no shortcut handler) and lets go after release', () => {
    let pageSaw = 0;
    const onPage = () => { pageSaw += 1; };
    document.addEventListener('keydown', onPage);
    const hold = holdTypeAhead(window);
    const held = key(']');
    document.body.dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    expect(pageSaw).toBe(0);
    hold.release();
    document.body.dispatchEvent(key(']'));
    expect(pageSaw).toBe(1);
    document.removeEventListener('keydown', onPage);
  });

  it('leaves shortcuts and navigation keys to the page', () => {
    expect(terminalInputOf(key('c', { metaKey: true }))).toBeNull();
    expect(terminalInputOf(key('k', { ctrlKey: true }))).toBeNull();
    expect(terminalInputOf(key('ArrowUp'))).toBeNull();
    expect(terminalInputOf(key('Tab'))).toBe('\t');
    expect(terminalInputOf(key('Escape'))).toBe('\x1b');
  });
});
