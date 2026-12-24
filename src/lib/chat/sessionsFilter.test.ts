// sessionsFilter.test.ts — the rooms and projects a phone's Sessions list is narrowed to (Dec 25 2026).
import { describe, expect, it } from 'vitest';
import type { Room, Session } from '@/types';
import { projectKey } from '@/lib/projectGroups';
import { capTags, narrowSessions } from './sessionsFilter';

const s = (id: string, projectPath: string) => ({ sessionId: id, projectPath, projectName: projectPath.slice(3), status: 'idle' }) as unknown as Session;
const room = (id: string, sessionIds: string[], parentId?: string) => ({ id, name: id, sessionIds, parentId, roomIndex: 0, createdAt: 0 }) as unknown as Room;
const a = s('a', '/w/web'); const b = s('b', '/w/api'); const c = s('c', '/w/web');
const rooms = [room('r1', ['a']), room('r1a', ['b'], 'r1'), room('r2', ['c'])];
const ids = (list: readonly Session[]) => list.map((x) => x.sessionId);
const none = new Set<string>();

describe('narrowSessions', () => {
  it('lists everything with nothing chosen', () => {
    expect(narrowSessions([a, b, c], rooms, none, none)).toEqual({ sessions: [a, b, c], active: false });
  });
  it('shows any of the chosen rooms, their sub-rooms too', () => {
    expect(ids(narrowSessions([a, b, c], rooms, new Set(['r1']), none).sessions)).toEqual(['a', 'b']);
    expect(ids(narrowSessions([a, b, c], rooms, new Set(['r1a', 'r2']), none).sessions)).toEqual(['b', 'c']);
  });
  it('needs both a chosen room and a chosen project', () => {
    const web = new Set([projectKey(a)!]);
    expect(ids(narrowSessions([a, b, c], rooms, none, web).sessions)).toEqual(['a', 'c']);
    expect(ids(narrowSessions([a, b, c], rooms, new Set(['r2']), web).sessions)).toEqual(['c']);
  });
  it('ignores a chosen room that no longer exists, so a deleted room never leaves an empty list', () => {
    expect(narrowSessions([a, b], rooms, new Set(['gone']), none)).toEqual({ sessions: [a, b], active: false });
  });
});

describe('capTags', () => {
  const chip = (id: string, selected = false) => ({ id, label: id, title: id, count: 1, selected });
  it('shows all when they fit, with no "+N" for a single one', () => {
    expect(capTags([chip('1'), chip('2')], 3).hidden).toBe(0);
    expect(capTags([chip('1'), chip('2'), chip('3'), chip('4')], 3).hidden).toBe(0);
  });
  it('keeps the first ones and every chosen one, and counts the rest', () => {
    const { shown, hidden } = capTags([chip('1'), chip('2'), chip('3'), chip('4'), chip('5'), chip('6', true)], 3);
    expect(shown.map((t) => t.id)).toEqual(['1', '2', '3', '6']);
    expect(hidden).toBe(2);
  });
});
