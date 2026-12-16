import { describe, expect, it } from 'vitest';
import {
  roomPathOf,
  childRoomsOf,
  nestProblem,
  normalizeRoomTree,
  roomsAfterDelete,
  roomsInTreeOrder,
  slotRoomOf,
  subtreeRoomIds,
  subtreeSessionIds,
  topLevelRooms,
} from './roomTree';

type R = { id: string; sessionIds: string[]; parentId?: string; roomIndex?: number };
const rooms: R[] = [
  { id: 'a', sessionIds: ['s1'], roomIndex: 0 },
  { id: 'a1', sessionIds: ['s2'], parentId: 'a', roomIndex: 3 },
  { id: 'a2', sessionIds: ['s3', 's4'], parentId: 'a' },
  { id: 'b', sessionIds: [], roomIndex: 1 },
];

describe('roomTree', () => {
  it('lists a room’s sub-rooms and the top-level rooms', () => {
    expect(childRoomsOf(rooms, 'a').map((r) => r.id)).toEqual(['a1', 'a2']);
    expect(childRoomsOf(rooms, 'b')).toEqual([]);
    expect(topLevelRooms(rooms).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('treats a sub-room whose parent is gone as top-level', () => {
    const orphan: R[] = [{ id: 'x', sessionIds: [], parentId: 'gone' }];
    expect(topLevelRooms(orphan).map((r) => r.id)).toEqual(['x']);
  });

  it('a parent’s subtree holds its own and its sub-rooms’ sessions; a sub-room only its own', () => {
    expect(subtreeRoomIds(rooms, 'a')).toEqual(['a', 'a1', 'a2']);
    expect([...subtreeSessionIds(rooms, 'a')].sort()).toEqual(['s1', 's2', 's3', 's4']);
    expect([...subtreeSessionIds(rooms, 'a1')]).toEqual(['s2']);
    expect([...subtreeSessionIds(rooms, 'nope')]).toEqual([]);
  });

  it('a sub-room stands in its parent’s 3D slot, never its own roomIndex', () => {
    expect(slotRoomOf(rooms, rooms[1])?.id).toBe('a');
    expect(slotRoomOf(rooms, rooms[0])?.id).toBe('a');
    expect(slotRoomOf(rooms, { id: 'o', sessionIds: [], parentId: 'gone' })?.id).toBe('o');
  });

  describe('nestProblem', () => {
    it('allows a top-level room with no sub-rooms under another top-level room', () => {
      expect(nestProblem(rooms, 'b', 'a')).toBeNull();
      expect(nestProblem(rooms, 'a1', null)).toBeNull();
    });
    it('refuses a missing room or parent', () => {
      expect(nestProblem(rooms, 'zz', 'a')).toBe('no-room');
      expect(nestProblem(rooms, 'b', 'zz')).toBe('no-parent');
    });
    it('refuses nesting a room in itself', () => {
      expect(nestProblem(rooms, 'a', 'a')).toBe('self');
    });
    it('refuses a parent that is itself a sub-room (one level only)', () => {
      expect(nestProblem(rooms, 'b', 'a1')).toBe('parent-is-sub-room');
    });
    it('refuses nesting a room that has sub-rooms of its own', () => {
      expect(nestProblem(rooms, 'a', 'b')).toBe('has-sub-rooms');
    });
  });

  it('deleting a parent promotes its sub-rooms to top-level and keeps every session', () => {
    const after = roomsAfterDelete(rooms, 'a');
    expect(after.map((r) => r.id)).toEqual(['a1', 'a2', 'b']);
    expect(after.every((r) => r.parentId === undefined)).toBe(true);
    expect('parentId' in after[0]).toBe(false);
    expect(after[0].roomIndex).toBe(3);
    expect(rooms[1].parentId).toBe('a'); // never mutated
  });

  it('deleting a sub-room leaves its parent and siblings alone', () => {
    const after = roomsAfterDelete(rooms, 'a1');
    expect(after.map((r) => r.id)).toEqual(['a', 'a2', 'b']);
    expect(after[1].parentId).toBe('a');
  });

  it('normalizeRoomTree drops a parentId that names itself, a missing room or a sub-room', () => {
    const list: R[] = [
      { id: 'p', sessionIds: [] },
      { id: 'c', sessionIds: [], parentId: 'p' },
      { id: 'g', sessionIds: [], parentId: 'c' },
      { id: 's', sessionIds: [], parentId: 's' },
      { id: 'm', sessionIds: [], parentId: 'missing' },
    ];
    const out = normalizeRoomTree(list);
    expect(out.map((r) => r.parentId)).toEqual([undefined, 'p', undefined, undefined, undefined]);
    expect(normalizeRoomTree(rooms)).toBe(rooms);
  });
});

describe('roomsInTreeOrder', () => {
  it('puts each sub-room right under its parent, keeping the given order at both levels', () => {
    const list: R[] = [
      { id: 'docs', sessionIds: [], parentId: 'ex' },
      { id: 'am', sessionIds: [] },
      { id: 'ex', sessionIds: [] },
      { id: 'rel', sessionIds: [], parentId: 'ex' },
      { id: 'web', sessionIds: [] },
    ];
    expect(roomsInTreeOrder(list).map((r) => r.id)).toEqual(['am', 'ex', 'docs', 'rel', 'web']);
  });

  it('keeps a sub-room whose parent is gone at the top level, in its place', () => {
    const list: R[] = [{ id: 'a', sessionIds: [] }, { id: 'orphan', sessionIds: [], parentId: 'gone' }, { id: 'b', sessionIds: [] }];
    expect(roomsInTreeOrder(list).map((r) => r.id)).toEqual(['a', 'orphan', 'b']);
  });
});

// Dec 16 2026: the room a session sits in, with its parent when it is a sub-room (RECENT and PINNED cards show it).
describe('roomPathOf', () => {
  const rooms = [
    { id: 'p', name: 'Lessons', sessionIds: ['a'] },
    { id: 'c', name: 'IT', sessionIds: ['b'], parentId: 'p' },
    { id: 'o', name: 'Orphan', sessionIds: ['c'], parentId: 'gone' },
  ];
  it('names the room, and the parent before a sub-room', () => {
    expect(roomPathOf(rooms, 'a')).toMatchObject({ room: { id: 'p' }, label: 'Lessons' });
    expect(roomPathOf(rooms, 'b')).toMatchObject({ room: { id: 'c' }, parent: { id: 'p' }, label: 'Lessons › IT' });
    expect(roomPathOf(rooms, 'c')).toMatchObject({ label: 'Orphan' });
    expect(roomPathOf(rooms, 'nowhere')).toBeNull();
  });
});

