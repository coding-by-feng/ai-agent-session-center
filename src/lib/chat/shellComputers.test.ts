// shellComputers.test.ts — the phone app's computers as this page reads them (Dec 9 2026): untrusted input, taken
// off the address once, kept for the tab, and the link a chip follows.
import { afterEach, describe, expect, it } from 'vitest';
import { computersFromHash, parseShellComputers, readShellComputers, shellOpenComputerUrl } from './shellComputers';

const IOS = 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 AASC-Mobile/1 (ios)';
const A = '6f1c2a10-0000-4000-8000-000000000001';
const B = '6f1c2a10-0000-4000-8000-000000000002';
const two = JSON.stringify([{ id: A, name: 'Macmini', current: true }, { id: B, name: 'MacBook-Air' }]);

afterEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('parseShellComputers', () => {
  it('reads the app’s list', () => {
    expect(parseShellComputers(two)).toEqual([
      { id: A, name: 'Macmini', current: true },
      { id: B, name: 'MacBook-Air', current: false },
    ]);
  });

  it('drops what isn’t the app’s list', () => {
    expect(parseShellComputers(null)).toBeNull();
    expect(parseShellComputers('not json')).toBeNull();
    expect(parseShellComputers('{"id":"x"}')).toBeNull();
    // One computer: nothing to switch to.
    expect(parseShellComputers(JSON.stringify([{ id: A, name: 'Macmini', current: true }]))).toBeNull();
    // No computer in use, or two: not from the app.
    expect(parseShellComputers(JSON.stringify([{ id: A, name: 'a' }, { id: B, name: 'b' }]))).toBeNull();
    expect(parseShellComputers(JSON.stringify([{ id: A, name: 'a', current: true }, { id: B, name: 'b', current: true }]))).toBeNull();
  });

  it('skips bad ids, duplicates and empty names, and cleans and caps the names', () => {
    const list = parseShellComputers(JSON.stringify([
      { id: A, name: ' Mac\u0007mini \n home ', current: true },
      { id: 'bad id!', name: 'x' },
      { id: A, name: 'twice' },
      { id: '6f1c2a10-0000-4000-8000-000000000003', name: '   ' },
      { id: B, name: 'y'.repeat(200) },
    ]));
    expect(list?.map((c) => c.name)).toEqual(['Macmini home', 'y'.repeat(60)]);
  });
});

describe('readShellComputers', () => {
  it('takes the list off the address once and keeps it for the tab', () => {
    window.history.replaceState(null, '', `/?session=s1#aasc-computers=${encodeURIComponent(two)}`);
    expect(readShellComputers()?.map((c) => c.name)).toEqual(['Macmini', 'MacBook-Air']);
    expect(window.location.hash).toBe('');
    expect(window.location.search).toBe('?session=s1');
    // A reload (no fragment) keeps the chips.
    expect(readShellComputers()?.length).toBe(2);
  });

  it('is null in a phone browser (no list ever sent)', () => {
    expect(readShellComputers()).toBeNull();
  });

  it('a later page load with a list the app no longer sends clears the old one', () => {
    window.history.replaceState(null, '', `/#aasc-computers=${encodeURIComponent(two)}`);
    readShellComputers();
    window.history.replaceState(null, '', `/#aasc-computers=${encodeURIComponent('[]')}`);
    expect(readShellComputers()).toBeNull();
    expect(readShellComputers()).toBeNull();
  });

  it('leaves another fragment alone', () => {
    expect(computersFromHash('#other')).toBeNull();
  });
});

describe('shellOpenComputerUrl', () => {
  it('asks the app to open that computer', () => {
    expect(shellOpenComputerUrl(B, IOS)).toBe(`capacitor://localhost/?tap=1&open=${B}`);
  });

  it('is null outside the app or for an id not shaped like one', () => {
    expect(shellOpenComputerUrl(B, 'Mozilla/5.0 (iPhone) Safari/604.1')).toBeNull();
    expect(shellOpenComputerUrl('x&switch=1', IOS)).toBeNull();
  });
});
