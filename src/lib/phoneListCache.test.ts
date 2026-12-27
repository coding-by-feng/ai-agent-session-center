// The phone's kept lists (Dec 27 2026): drawn at once, bounded in age, number and size, and never trusted.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LIST_MAX_AGE_MS, MAX_LIST_CHARS, MAX_LISTS, clearLists, dropList, listsEpoch, readList, saveList } from './phoneListCache';

const NOW = 1_800_000_000_000;
const anything = (v: unknown) => v as string[];

beforeEach(() => localStorage.clear());

describe('phoneListCache', () => {
  it('gives back what was kept, per name', () => {
    saveList('a', ['one'], NOW);
    saveList('b', ['two'], NOW);
    expect(readList('a', anything, NOW)).toEqual(['one']);
    expect(readList('b', anything, NOW)).toEqual(['two']);
    expect(readList('c', anything, NOW)).toBeNull();
  });

  it('does not give back a copy older than 7 days, or from the future', () => {
    saveList('a', ['one'], NOW);
    expect(readList('a', anything, NOW + LIST_MAX_AGE_MS)).toEqual(['one']);
    expect(readList('a', anything, NOW + LIST_MAX_AGE_MS + 1)).toBeNull();
    expect(localStorage.length).toBe(0);
    saveList('a', ['one'], NOW);
    expect(readList('a', anything, NOW - 120_000)).toBeNull();
  });

  it('deletes other lists past their age when one is kept', () => {
    saveList('old', ['one'], NOW);
    saveList('new', ['two'], NOW + LIST_MAX_AGE_MS + 1);
    expect(localStorage.length).toBe(1);
  });

  it('keeps the newest MAX_LISTS and touches nothing else in storage', () => {
    localStorage.setItem('other', 'mine');
    for (let i = 0; i <= MAX_LISTS; i += 1) saveList(`l${i}`, [String(i)], NOW + i);
    expect(readList('l0', anything, NOW + 100)).toBeNull();
    expect(readList('l1', anything, NOW + 100)).toEqual(['1']);
    expect(readList(`l${MAX_LISTS}`, anything, NOW + 100)).toEqual([String(MAX_LISTS)]);
    expect(localStorage.getItem('other')).toBe('mine');
  });

  it('does not keep a list that is too large, nor the older copy of it', () => {
    saveList('a', ['old'], NOW);
    saveList('a', ['x'.repeat(MAX_LIST_CHARS)], NOW);
    expect(readList('a', anything, NOW)).toBeNull();
  });

  it('answers null for a broken copy or one the check turns down', () => {
    localStorage.setItem('aasc.list.a', '{nope');
    expect(readList('a', anything, NOW)).toBeNull();
    saveList('b', ['x'], NOW);
    expect(readList('b', () => null, NOW)).toBeNull();
    expect(readList('b', () => { throw new Error('bad'); }, NOW)).toBeNull();
  });

  it('drops one, or all of its own', () => {
    localStorage.setItem('other', 'mine');
    saveList('a', ['1'], NOW);
    saveList('b', ['2'], NOW);
    dropList('a');
    expect(readList('a', anything, NOW)).toBeNull();
    expect(readList('b', anything, NOW)).toEqual(['2']);
    const before = listsEpoch();
    clearLists();
    expect(listsEpoch()).toBeGreaterThan(before);
    expect(readList('b', anything, NOW)).toBeNull();
    expect(localStorage.getItem('other')).toBe('mine');
  });

  it('survives storage that refuses', () => {
    const refuse = () => { throw new Error('SecurityError'); };
    vi.stubGlobal('localStorage', { length: 1, key: refuse, getItem: refuse, setItem: refuse, removeItem: refuse });
    expect(() => { saveList('a', ['1'], NOW); dropList('a'); clearLists(); }).not.toThrow();
    expect(readList('a', anything, NOW)).toBeNull();
    vi.unstubAllGlobals();
  });
});
