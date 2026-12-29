import { describe, it, expect, beforeEach } from 'vitest';
import { useRoomStore } from './roomStore';
import { clearLocalStorage } from '../__tests__/setup';

describe('roomStore', () => {
  beforeEach(() => {
    clearLocalStorage();
    useRoomStore.setState({ rooms: [] });
  });

  describe('createRoom', () => {
    it('creates a room and returns its id', () => {
      const id = useRoomStore.getState().createRoom('Review');
      expect(id).toMatch(/^room-/);
      const { rooms } = useRoomStore.getState();
      expect(rooms).toHaveLength(1);
      expect(rooms[0].name).toBe('Review');
      expect(rooms[0].sessionIds).toEqual([]);
      expect(rooms[0].collapsed).toBe(false);
    });

    it('creates multiple rooms', () => {
      useRoomStore.getState().createRoom('Room A');
      useRoomStore.getState().createRoom('Room B');
      expect(useRoomStore.getState().rooms).toHaveLength(2);
    });

    it('persists to localStorage', () => {
      useRoomStore.getState().createRoom('Persistent');
      const stored = JSON.parse(localStorage.getItem('session-rooms') ?? '[]');
      expect(stored).toHaveLength(1);
      expect(stored[0].name).toBe('Persistent');
    });
  });

  describe('renameRoom', () => {
    it('renames a room', () => {
      const id = useRoomStore.getState().createRoom('Old Name');
      useRoomStore.getState().renameRoom(id, 'New Name');
      expect(useRoomStore.getState().rooms[0].name).toBe('New Name');
    });

    it('does not affect other rooms', () => {
      const id1 = useRoomStore.getState().createRoom('A');
      useRoomStore.getState().createRoom('B');
      useRoomStore.getState().renameRoom(id1, 'AA');
      expect(useRoomStore.getState().rooms[1].name).toBe('B');
    });
  });

  describe('deleteRoom', () => {
    it('removes a room', () => {
      const id = useRoomStore.getState().createRoom('ToDelete');
      useRoomStore.getState().deleteRoom(id);
      expect(useRoomStore.getState().rooms).toHaveLength(0);
    });

    it('persists deletion to localStorage', () => {
      const id = useRoomStore.getState().createRoom('ToDelete');
      useRoomStore.getState().deleteRoom(id);
      const stored = JSON.parse(localStorage.getItem('session-rooms') ?? '[]');
      expect(stored).toHaveLength(0);
    });
  });

  describe('addSession / removeSession', () => {
    it('adds a session to a room', () => {
      const id = useRoomStore.getState().createRoom('R1');
      useRoomStore.getState().addSession(id, 's1');
      expect(useRoomStore.getState().rooms[0].sessionIds).toEqual(['s1']);
    });

    it('does not add duplicate session ids', () => {
      const id = useRoomStore.getState().createRoom('R1');
      useRoomStore.getState().addSession(id, 's1');
      useRoomStore.getState().addSession(id, 's1');
      expect(useRoomStore.getState().rooms[0].sessionIds).toEqual(['s1']);
    });

    it('removes a session from a room', () => {
      const id = useRoomStore.getState().createRoom('R1');
      useRoomStore.getState().addSession(id, 's1');
      useRoomStore.getState().addSession(id, 's2');
      useRoomStore.getState().removeSession(id, 's1');
      expect(useRoomStore.getState().rooms[0].sessionIds).toEqual(['s2']);
    });
  });

  describe('toggleCollapse', () => {
    it('toggles collapsed state', () => {
      const id = useRoomStore.getState().createRoom('R1');
      expect(useRoomStore.getState().rooms[0].collapsed).toBe(false);
      useRoomStore.getState().toggleCollapse(id);
      expect(useRoomStore.getState().rooms[0].collapsed).toBe(true);
      useRoomStore.getState().toggleCollapse(id);
      expect(useRoomStore.getState().rooms[0].collapsed).toBe(false);
    });
  });

  describe('loadFromStorage', () => {
    it('loads rooms from localStorage', () => {
      const data = [
        { id: 'r1', name: 'Loaded', sessionIds: ['s1'], collapsed: false, createdAt: 1 },
      ];
      localStorage.setItem('session-rooms', JSON.stringify(data));
      useRoomStore.getState().loadFromStorage();
      expect(useRoomStore.getState().rooms).toHaveLength(1);
      expect(useRoomStore.getState().rooms[0].name).toBe('Loaded');
    });

    it('returns empty array if localStorage is empty', () => {
      useRoomStore.getState().loadFromStorage();
      expect(useRoomStore.getState().rooms).toEqual([]);
    });
  });
});

describe('roomStore — setRoomColor (AASC-20)', () => {
  beforeEach(() => {
    clearLocalStorage();
    useRoomStore.setState({ rooms: [] });
  });

  it('sets and clears a room colour without touching its colour slot', () => {
    const id = useRoomStore.getState().createRoom('Work');
    const before = useRoomStore.getState().rooms[0];
    useRoomStore.getState().setRoomColor(id, '#ff69b4');
    const coloured = useRoomStore.getState().rooms[0];
    expect(coloured.color).toBe('#ff69b4');
    expect(coloured.roomIndex).toBe(before.roomIndex);
    expect(before.color).toBeUndefined(); // a new object, the old one untouched

    useRoomStore.getState().setRoomColor(id, undefined);
    expect('color' in useRoomStore.getState().rooms[0]).toBe(false);
    expect(JSON.parse(localStorage.getItem('session-rooms') ?? '[]')[0].color).toBeUndefined();
  });
});

describe('roomStore sub-rooms (Dec 14 2026)', () => {
  beforeEach(() => {
    clearLocalStorage();
    useRoomStore.setState({ rooms: [] });
  });

  it('a sub-room gets the parent id and no colour slot of its own', () => {
    const parent = useRoomStore.getState().createRoom('Exmouth');
    const child = useRoomStore.getState().createRoom('Payments', parent);
    const made = useRoomStore.getState().rooms.find((r) => r.id === child)!;
    expect(made.parentId).toBe(parent);
    expect(made.roomIndex).toBeUndefined();
    // The next top-level room still takes the next free slot.
    const next = useRoomStore.getState().createRoom('Other');
    expect(useRoomStore.getState().rooms.find((r) => r.id === next)!.roomIndex).toBe(1);
  });

  it('makes a sub-room of a sub-room (any depth, Dec 17 2026), and moves sub-rooms up one level when a middle room goes', () => {
    const parent = useRoomStore.getState().createRoom('P');
    const child = useRoomStore.getState().createRoom('C', parent);
    const grand = useRoomStore.getState().createRoom('G', child);
    const g = useRoomStore.getState().rooms.find((r) => r.id === grand)!;
    expect(g.parentId).toBe(child);
    expect(g.roomIndex).toBeUndefined();
    useRoomStore.getState().deleteRoom(child);
    expect(useRoomStore.getState().rooms.find((r) => r.id === grand)!.parentId).toBe(parent);
  });

  it('nests and un-nests without touching roomIndex, and refuses a bad nest', () => {
    const a = useRoomStore.getState().createRoom('A');
    const b = useRoomStore.getState().createRoom('B');
    expect(useRoomStore.getState().setRoomParent(b, a)).toBe(true);
    let room = useRoomStore.getState().rooms.find((r) => r.id === b)!;
    expect(room.parentId).toBe(a);
    expect(room.roomIndex).toBe(1);
    expect(useRoomStore.getState().setRoomParent(a, b)).toBe(false); // b is a sub-room
    expect(useRoomStore.getState().setRoomParent(b, null)).toBe(true);
    room = useRoomStore.getState().rooms.find((r) => r.id === b)!;
    expect('parentId' in room).toBe(false);
  });

  it('deleting a parent promotes its sub-rooms and keeps their sessions', () => {
    const a = useRoomStore.getState().createRoom('A');
    const c = useRoomStore.getState().createRoom('C', a);
    useRoomStore.getState().addSession(c, 's1');
    useRoomStore.getState().deleteRoom(a);
    const { rooms } = useRoomStore.getState();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].id).toBe(c);
    expect(rooms[0].parentId).toBeUndefined();
    expect(rooms[0].sessionIds).toEqual(['s1']);
    expect(rooms[0].roomIndex).toBe(0); // a promoted sub-room takes a free colour slot
  });

  it('a sub-room made as one gets a free colour slot when taken out of its parent', () => {
    const a = useRoomStore.getState().createRoom('A');
    const c = useRoomStore.getState().createRoom('C', a);
    useRoomStore.getState().setRoomParent(c, null);
    expect(useRoomStore.getState().rooms.find((r) => r.id === c)!.roomIndex).toBe(1);
  });
});
