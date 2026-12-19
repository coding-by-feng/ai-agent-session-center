// A task's room (Dec 18 2026): filed under a room or sub-room, grouped and scoped by it.
import { describe, it, expect } from 'vitest';
import type { Room } from '@/types/room';
import type { AgendaTask } from '@/types/agenda';
import { agendaRoomLabel, agendaRoomOptions, agendaRoomRef, agendaRoomPath, resolveAgendaRoom, taskInRoomTree, groupTasksByRoom, UNGROUPED } from './agendaRooms';

const room = (id: string, name: string, parentId?: string, sessionIds: string[] = []): Room => ({ id, name, sessionIds, collapsed: false, createdAt: 0, ...(parentId ? { parentId } : {}) });
const rooms: Room[] = [room('ex', 'Exmouth'), room('dep', 'Deploy', 'ex', ['s1']), room('aasc', 'AASC')];
const task = (id: string, r?: AgendaTask['room']): AgendaTask => ({ id, title: id, priority: 'medium', tags: [], completed: false, createdAt: '', updatedAt: '', ...(r ? { room: r } : {}) });

describe('agendaRooms', () => {
  it('snapshots a room with its ancestors, top first', () => {
    expect(agendaRoomRef(rooms, 'dep')).toEqual({ id: 'dep', name: 'Deploy', ancestors: [{ id: 'ex', name: 'Exmouth' }] });
    expect(agendaRoomRef(rooms, 'ex')).toEqual({ id: 'ex', name: 'Exmouth' });
    expect(agendaRoomRef(rooms, 'gone')).toBeNull();
  });

  it('resolves to the room, or the nearest surviving ancestor, or nothing', () => {
    const ref = agendaRoomRef(rooms, 'dep')!;
    expect(resolveAgendaRoom(rooms, ref)?.id).toBe('dep');
    expect(resolveAgendaRoom(rooms.filter((r) => r.id !== 'dep'), ref)?.id).toBe('ex');
    expect(resolveAgendaRoom([rooms[2]], ref)).toBeNull();
    expect(resolveAgendaRoom(rooms, undefined)).toBeNull();
  });

  it('names the path as it is now, falling back to the saved names', () => {
    expect(agendaRoomPath(rooms, agendaRoomRef(rooms, 'dep')!)).toBe('Exmouth › Deploy');
    const renamed = rooms.map((r) => (r.id === 'ex' ? { ...r, name: 'Exmouth Pro' } : r));
    expect(agendaRoomPath(renamed, agendaRoomRef(rooms, 'dep')!)).toBe('Exmouth Pro › Deploy');
    expect(agendaRoomPath([], agendaRoomRef(rooms, 'dep')!)).toBe('Exmouth › Deploy');
  });

  it('a room counts its sub-rooms\u2019 tasks', () => {
    const t = task('t', agendaRoomRef(rooms, 'dep')!);
    expect(taskInRoomTree(rooms, t, 'ex')).toBe(true);
    expect(taskInRoomTree(rooms, t, 'dep')).toBe(true);
    expect(taskInRoomTree(rooms, t, 'aasc')).toBe(false);
    expect(taskInRoomTree(rooms, task('u'), 'ex')).toBe(false);
  });

  it('groups by room in tree order, sub-rooms under their parent, Ungrouped last', () => {
    const tasks = [task('a', agendaRoomRef(rooms, 'dep')!), task('b', agendaRoomRef(rooms, 'ex')!), task('c'), task('d', agendaRoomRef(rooms, 'aasc')!)];
    const groups = groupTasksByRoom(tasks, rooms);
    expect(groups.map((g) => [g.key, g.depth, g.count, g.tasks.map((t) => t.id)])).toEqual([
      ['ex', 0, 2, ['b']],
      ['dep', 1, 1, ['a']],
      ['aasc', 0, 1, ['d']],
      [UNGROUPED, 0, 1, ['c']],
    ]);
  });

  it('a task whose room is gone goes up to the surviving ancestor, or Ungrouped', () => {
    const t = task('a', agendaRoomRef(rooms, 'dep')!);
    expect(groupTasksByRoom([t], rooms.filter((r) => r.id !== 'dep')).map((g) => [g.key, g.tasks.length])).toEqual([['ex', 1]]);
    expect(groupTasksByRoom([t], [rooms[2]]).map((g) => g.key)).toEqual([UNGROUPED]);
  });
});

describe('agendaRoomOptions', () => {
  it('lists each sub-room after its parent, by path', () => {
    expect(agendaRoomOptions(rooms)).toEqual([
      { value: 'ex', label: 'Exmouth' }, { value: 'dep', label: 'Exmouth › Deploy' }, { value: 'aasc', label: 'AASC' },
    ]);
  });
});

describe('agendaRoomLabel', () => {
  it('names where the task shows now: its room, the surviving parent, or nothing', () => {
    const ref = agendaRoomRef(rooms, 'dep')!;
    expect(agendaRoomLabel(rooms, ref)).toBe('Exmouth › Deploy');
    expect(agendaRoomLabel(rooms.filter((r) => r.id !== 'dep'), ref)).toBe('Exmouth');
    expect(agendaRoomLabel([], ref)).toBeNull();
    expect(agendaRoomLabel(rooms, undefined)).toBeNull();
  });
});
