import { describe, expect, it } from 'vitest';
import { parseKeys } from '../electron/browserKeys.js';

describe('parseKeys (browser_press)', () => {
  it('reads named keys, with the character they type', () => {
    expect(parseKeys('Enter')).toEqual({ key: 'Enter', code: 'Enter', keyCode: 13, modifiers: 0, text: '\r' });
    expect(parseKeys('PageDown')).toMatchObject({ key: 'PageDown', keyCode: 34, text: null });
    expect(parseKeys('escape')).toMatchObject({ key: 'Escape', keyCode: 27 });
    expect(parseKeys('F5')).toMatchObject({ key: 'F5', keyCode: 116 });
  });

  it('reads modifiers: a held Meta/Control/Alt types nothing, Shift capitalises', () => {
    expect(parseKeys('Meta+A')).toEqual({ key: 'a', code: 'KeyA', keyCode: 65, modifiers: 4, text: null });
    expect(parseKeys('Shift+a')).toEqual({ key: 'A', code: 'KeyA', keyCode: 65, modifiers: 8, text: 'A' });
    expect(parseKeys('Control+Shift+Tab')).toMatchObject({ key: 'Tab', modifiers: 10 });
    expect(parseKeys('7')).toMatchObject({ code: 'Digit7', text: '7' });
  });

  it('refuses two keys, a modifier alone, or a name it does not know', () => {
    expect(parseKeys('A+B')).toBeNull();
    expect(parseKeys('Shift')).toBeNull();
    expect(parseKeys('Hyper+Q')).toBeNull();
    expect(parseKeys('')).toBeNull();
  });
});
