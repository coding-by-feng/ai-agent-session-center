import { describe, it, expect, beforeEach } from 'vitest';
import { migrateReaderMode, readReaderMode, writeReaderMode } from './readerMode';

describe('readerMode', () => {
  beforeEach(() => localStorage.clear());

  it('is off by default (Dec 17 2026): Formatted opens only once clicked', () => {
    expect(readReaderMode('s1')).toBe(false);
    expect(readReaderMode(null)).toBe(false);
  });

  it('remembers turning it on per session, and off again', () => {
    writeReaderMode('s1', true);
    expect(readReaderMode('s1')).toBe(true);
    expect(readReaderMode('s2')).toBe(false);
    writeReaderMode('s1', false);
    expect(readReaderMode('s1')).toBe(false);
    expect(localStorage.getItem('aasc.terminalReader.s1')).toBeNull();
  });

  it('reads a Terminal choice stored Dec 3–17 (\'0\') as off', () => {
    localStorage.setItem('aasc.terminalReader.s1', '0');
    expect(readReaderMode('s1')).toBe(false);
  });

  it('follows a re-keyed session: Formatted stays Formatted under the new id', () => {
    writeReaderMode('old', true);
    migrateReaderMode('old', 'new');
    expect(readReaderMode('new')).toBe(true);
    expect(localStorage.getItem('aasc.terminalReader.old')).toBeNull();
  });

  it('a re-key of a session on Terminal stays Terminal, and never clears a choice on the new id', () => {
    migrateReaderMode('a', 'b');
    expect(readReaderMode('b')).toBe(false);
    writeReaderMode('c', true);
    migrateReaderMode('d', 'c');
    expect(readReaderMode('c')).toBe(true);
  });
});
