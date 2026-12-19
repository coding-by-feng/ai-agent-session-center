// phoneSessionsCache.test.ts — plan C2 (Dec 19 2026): the phone keeps its last Sessions list from this Mac.
import { describe, it, expect, beforeEach } from 'vitest';
import { CACHE_MAX_AGE_MS, CACHE_MAX_ROWS, readSessionsCache, rowsToCache, saveSessionsCache, updatedAgo } from './phoneSessionsCache';
import type { Session } from '@/types';

const s = (id: string, status: string, at: number, extra: Partial<Session> = {}) =>
  ({ sessionId: id, status, lastActivityAt: at, title: `T ${id}`, projectName: 'proj', ...extra }) as unknown as Session;

beforeEach(() => localStorage.clear());

describe('the kept Sessions list', () => {
  it('keeps live sessions only, newest first, with title, project and status alone', () => {
    const rows = rowsToCache([s('a', 'working', 1), s('b', 'ended', 9), s('c', 'waiting', 5, { title: '' } as Partial<Session>)]);
    expect(rows).toEqual([
      { sessionId: 'c', title: 'proj', projectName: 'proj', status: 'waiting' },
      { sessionId: 'a', title: 'T a', projectName: 'proj', status: 'working' },
    ]);
    expect(Object.keys(rows[0]).sort()).toEqual(['projectName', 'sessionId', 'status', 'title']);
    expect(rowsToCache(Array.from({ length: CACHE_MAX_ROWS + 5 }, (_, i) => s(`x${i}`, 'idle', i)))).toHaveLength(CACHE_MAX_ROWS);
  });

  it('reads back what was saved, and nothing too old, from the future, empty or malformed', () => {
    saveSessionsCache([s('a', 'working', 1)], 1_000);
    expect(readSessionsCache(61_000)).toEqual({ at: 1_000, rows: [{ sessionId: 'a', title: 'T a', projectName: 'proj', status: 'working' }] });
    expect(readSessionsCache(1_000 + CACHE_MAX_AGE_MS + 1)).toBeNull();
    expect(readSessionsCache(1_000 - 120_000)).toBeNull();
    localStorage.setItem('aasc.phoneSessionsCache', '{"at":1,"rows":[{"title":"no id"}]}');
    expect(readSessionsCache(2)).toBeNull();
    localStorage.setItem('aasc.phoneSessionsCache', 'not json');
    expect(readSessionsCache(2)).toBeNull();
  });

  it('says its age in words', () => {
    expect(updatedAgo(0, 30_000)).toBe('Updated just now');
    expect(updatedAgo(0, 3 * 60_000)).toBe('Updated 3 min ago');
    expect(updatedAgo(0, 2 * 3_600_000)).toBe('Updated 2 h ago');
    expect(updatedAgo(0, 24 * 3_600_000)).toBe('Updated 1 day ago');
    expect(updatedAgo(0, 4 * 24 * 3_600_000)).toBe('Updated 4 days ago');
  });
});
