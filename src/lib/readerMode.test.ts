import { describe, it, expect, beforeEach } from 'vitest';
import { migrateReaderMode, readReaderMode, writeReaderMode } from './readerMode';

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

  it('follows a re-keyed session (Dec 10 2026): Terminal stays Terminal under the new id', () => {
    writeReaderMode('old', false);
    migrateReaderMode('old', 'new');
    expect(readReaderMode('new')).toBe(false);
    expect(localStorage.getItem('aasc.terminalReader.old')).toBeNull();
  });

  it('a re-key of a session left on Formatted stays Formatted, and never clears a choice on the new id', () => {
    migrateReaderMode('a', 'b');
    expect(readReaderMode('b')).toBe(true);
    writeReaderMode('c', false);
    migrateReaderMode('d', 'c');
    expect(readReaderMode('c')).toBe(false);
  });

  it('keeps a session turned on before the default changed', () => {
    localStorage.setItem('aasc.terminalReader.s1', '1');
    expect(readReaderMode('s1')).toBe(true);
  });
});
