import { describe, expect, it } from 'vitest';
import { typeHidden } from '../hooks/hiddenInput.js';

describe('typing a hidden password', () => {
  it('ends at Enter, also when a pasted password brings its own line break', () => {
    expect(typeHidden('', 'Secret1!\r')).toEqual({ typed: 'Secret1!', done: true, cancelled: false });
    expect(typeHidden('', 'Secret1!\r\nnext')).toEqual({ typed: 'Secret1!', done: true, cancelled: false });
    expect(typeHidden('Secret1!', '\n').done).toBe(true);
  });
  it('takes a key at a time, a whole paste, and backspaces', () => {
    expect(typeHidden('ab', 'c')).toEqual({ typed: 'abc', done: false, cancelled: false });
    expect(typeHidden('ab', '\u007f\bxy').typed).toBe('xy');
    expect(typeHidden('', '\b').typed).toBe('');
  });
  it('ends at Ctrl-D too, and never keeps an arrow key or a paste marker, which no sign-in page can type', () => {
    expect(typeHidden('Secret1!', '\u0004')).toEqual({ typed: 'Secret1!', done: true, cancelled: false });
    expect(typeHidden('ab', '\u001b[D').typed).toBe('ab');
    expect(typeHidden('', '\u001b[200~Secret1!\u001b[201~').typed).toBe('Secret1!');
  });
  it('stops on Ctrl-C', () => { expect(typeHidden('ab', '\u0003').cancelled).toBe(true); });
});
