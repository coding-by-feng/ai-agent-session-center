import { describe, it, expect, beforeEach } from 'vitest';
import { readReaderMode, writeReaderMode } from './readerMode';

describe('readerMode', () => {
  beforeEach(() => localStorage.clear());

  it('is on by default (Dec 3 2026), and off for a missing session', () => {
    expect(readReaderMode('s1')).toBe(true);
    expect(readReaderMode(null)).toBe(false);
  });

  it('remembers turning it off per session, and on again', () => {
    writeReaderMode('s1', false);
    expect(readReaderMode('s1')).toBe(false);
    expect(readReaderMode('s2')).toBe(true);
    writeReaderMode('s1', true);
    expect(readReaderMode('s1')).toBe(true);
    expect(localStorage.getItem('aasc.terminalReader.s1')).toBeNull();
  });

  it('keeps a session turned on before the default changed', () => {
    localStorage.setItem('aasc.terminalReader.s1', '1');
    expect(readReaderMode('s1')).toBe(true);
  });
});
