import { describe, expect, it } from 'vitest';
import {
  ancestorsOf,
  depthOf,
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

  it('a sub-room stands in its parent’s colour slot, never its own roomIndex', () => {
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
    // Dec 17 2026: any depth. The only rule left is no cycle.
    it('allows a parent that is itself a sub-room, and a room with sub-rooms to go inside another', () => {
      expect(nestProblem(rooms, 'b', 'a1')).toBeNull();
      expect(nestProblem(rooms, 'a', 'b')).toBeNull();
    });
    it('refuses putting a room inside one of its own sub-rooms, at any depth', () => {
      const deep: R[] = [...rooms, { id: 'a1x', sessionIds: [], parentId: 'a1' }];
      expect(nestProblem(deep, 'a', 'a1')).toBe('cycle');
      expect(nestProblem(deep, 'a', 'a1x')).toBe('cycle');
      expect(nestProblem(deep, 'a1', 'a1x')).toBe('cycle');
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

  it('deleting a middle room moves its sub-rooms up one level, into its parent', () => {
    const deep: R[] = [...rooms, { id: 'a1x', sessionIds: ['s9'], parentId: 'a1' }];
    const after = roomsAfterDelete(deep, 'a1');
    expect(after.find((r) => r.id === 'a1x')?.parentId).toBe('a');
  });

  it('deleting a sub-room leaves its parent and siblings alone', () => {
    const after = roomsAfterDelete(rooms, 'a1');
    expect(after.map((r) => r.id)).toEqual(['a', 'a2', 'b']);
    expect(after[1].parentId).toBe('a');
  });

  it('normalizeRoomTree keeps any depth and drops a parentId that names itself, a missing room, or closes a cycle', () => {
    const list: R[] = [
      { id: 'p', sessionIds: [] },
      { id: 'c', sessionIds: [], parentId: 'p' },
      { id: 'g', sessionIds: [], parentId: 'c' },
      { id: 's', sessionIds: [], parentId: 's' },
      { id: 'm', sessionIds: [], parentId: 'missing' },
      { id: 'x', sessionIds: [], parentId: 'y' },
      { id: 'y', sessionIds: [], parentId: 'x' },
    ];
    const out = normalizeRoomTree(list);
    expect(out.map((r) => r.parentId)).toEqual([undefined, 'p', 'c', undefined, undefined, undefined, 'x']);
    expect(normalizeRoomTree(rooms)).toBe(rooms);
    expect(normalizeRoomTree(out)).toBe(out);
  });
});

// Dec 17 2026: rooms nest to any depth.
describe('deep trees', () => {
  const deep: R[] = [
    { id: 'a', sessionIds: ['s1'], roomIndex: 0 },
    { id: 'b', sessionIds: ['s2'], parentId: 'a' },
    { id: 'c', sessionIds: ['s3'], parentId: 'b' },
    { id: 'd', sessionIds: ['s4'], parentId: 'c', roomIndex: 7 },
    { id: 'z', sessionIds: [] },
  ];
  it('a subtree covers every level below', () => {
    expect(subtreeRoomIds(deep, 'a')).toEqual(['a', 'b', 'c', 'd']);
    expect(subtreeRoomIds(deep, 'c')).toEqual(['c', 'd']);
    expect([...subtreeSessionIds(deep, 'b')].sort()).toEqual(['s2', 's3', 's4']);
  });
  it('ancestors run from the parent up to the top, and depth counts them', () => {
    expect(ancestorsOf(deep, deep[3]).map((r) => r.id)).toEqual(['c', 'b', 'a']);
    expect(depthOf(deep, deep[3])).toBe(3);
    expect(depthOf(deep, deep[0])).toBe(0);
  });
  it('every level stands in the top room’s colour slot', () => {
    expect(slotRoomOf(deep, deep[3]).id).toBe('a');
  });
  it('tree order walks depth first', () => {
    expect(roomsInTreeOrder([deep[3], deep[4], deep[2], deep[0], deep[1]]).map((r) => r.id)).toEqual(['z', 'a', 'b', 'c', 'd']);
  });
  it('a corrupt cyclic list still terminates', () => {
    const loop: R[] = [{ id: 'x', sessionIds: ['s'], parentId: 'y' }, { id: 'y', sessionIds: [], parentId: 'x' }];
    expect(subtreeRoomIds(loop, 'x').sort()).toEqual(['x', 'y']);
    expect(ancestorsOf(loop, loop[0]).map((r) => r.id)).toEqual(['y']);
    expect(roomPathOf(loop, 's')).not.toBeNull();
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
  it('names every level, and cuts the middle past three', () => {
    const r = [
      { id: '1', name: 'Lessons', sessionIds: [] },
      { id: '2', name: 'IT', sessionIds: ['x'], parentId: '1' },
      { id: '3', name: 'Week 3', sessionIds: ['y'], parentId: '2' },
      { id: '4', name: 'Quiz', sessionIds: ['z'], parentId: '3' },
    ];
    expect(roomPathOf(r, 'y')?.label).toBe('Lessons › IT › Week 3');
    expect(roomPathOf(r, 'z')).toMatchObject({ label: 'Lessons › … › Week 3 › Quiz', full: 'Lessons › IT › Week 3 › Quiz', parent: { id: '3' } });
  });
});

