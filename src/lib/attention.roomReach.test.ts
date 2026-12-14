// A room's alert level reaches its own sessions and those of its sub-rooms that have no level of their own
// (roomAlertLevelOf). The guards on changing it must count the same sessions (Dec 14 2026 review).
import { describe, expect, it } from 'vitest';
import { roomAlertLevelOf, sessionsReachedByRoomLevel } from './attention';

const rooms = [
  { id: 'p', sessionIds: ['a'], alertLevel: 'quiet' as const },
  { id: 'c1', sessionIds: ['b'], parentId: 'p' },
  { id: 'c2', sessionIds: ['c'], parentId: 'p', alertLevel: 'urgent' as const },
  { id: 'q', sessionIds: ['d'] },
];

describe('sessionsReachedByRoomLevel', () => {
  it('is exactly the sessions whose level follows the room', () => {
    expect([...sessionsReachedByRoomLevel(rooms, 'p')].sort()).toEqual(['a', 'b']);
    for (const s of ['a', 'b', 'c', 'd']) {
      const follows = roomAlertLevelOf(s, rooms) === 'quiet';
      expect(sessionsReachedByRoomLevel(rooms, 'p').has(s), s).toBe(follows);
    }
  });

  it('a sub-room reaches only its own sessions; an unknown room none', () => {
    expect([...sessionsReachedByRoomLevel(rooms, 'c1')]).toEqual(['b']);
    expect(sessionsReachedByRoomLevel(rooms, 'nope').size).toBe(0);
  });
});
