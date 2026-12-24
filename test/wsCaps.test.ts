// What a device says it understands when it opens its socket (`?caps=`), and that server/index.ts reads it.
import { readFile } from 'node:fs/promises';
import { describe, it, expect } from 'vitest';
import { capsOf, KNOWN_CAPS } from '../server/wsCaps.js';

const params = (query: string) => new URL(`http://x/ws?${query}`).searchParams;

describe('capsOf', () => {
  it('reads the capabilities a device names', () => {
    expect(capsOf(params('caps=patch'))).toEqual(['patch']);
    expect(capsOf(params('caps=bin,patch')).sort()).toEqual(['bin', 'patch']);
  });

  it('is empty for a device that names none: it is sent what it always was', () => {
    expect(capsOf(params('clientId=a'))).toEqual([]);
    expect(capsOf(params('caps='))).toEqual([]);
  });

  it('keeps only the names this server knows, once each', () => {
    expect(capsOf(params('caps=patch,patch,telepathy,%00,PATCH'))).toEqual(['patch']);
    expect(capsOf(params(`caps=${'x,'.repeat(5000)}patch`))).toEqual([]); // absurdly long: ignored whole
    expect([...KNOWN_CAPS].sort()).toEqual(['bin', 'patch']);
  });
});

describe('server/index.ts', () => {
  it('hands the device\'s capabilities to the socket manager with its identity', async () => {
    const source = await readFile(new URL('../server/index.ts', import.meta.url), 'utf8');
    const at = source.indexOf('handleConnection(ws, {');
    expect(at).toBeGreaterThan(0);
    expect(source.slice(at, at + 600)).toContain('caps,');
    expect(source).toContain('caps = capsOf(params);');
  });
});
