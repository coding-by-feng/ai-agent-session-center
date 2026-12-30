import { create } from 'zustand';
import type { Room } from '@/types';
import type { AlertLevel } from '@/lib/attention';
import type { RoomPurpose } from '@/lib/roomPurpose';
import { nestProblem, roomsAfterDelete } from '@/lib/roomTree';

// The shape lives in src/types so the server's room mirror (AASC-20) shares it.
export type { Room };

const STORAGE_KEY = 'session-rooms';

function loadFromLocalStorage(): Room[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as Room[];
  } catch {
    // Ignore parse errors
  }
  return [];
}

/** Rooms that became top-level with no colour slot (a sub-room made as one, then promoted) take the next free slots, as
 *  `createRoom` gives one; every other room is returned as it was. */
function withSlotsForTopLevel(rooms: Room[], promoted: ReadonlySet<string>): Room[] {
  const used = new Set(rooms.map((r) => r.roomIndex).filter((ri) => ri != null));
  let next = 0;
  return rooms.map((r) => {
    if (!promoted.has(r.id) || r.roomIndex != null || r.parentId !== undefined) return r;
    while (used.has(next)) next++;
    used.add(next);
    return { ...r, roomIndex: next };
  });
}

function saveToLocalStorage(rooms: Room[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rooms));
  } catch {
    // Ignore quota errors
  }
}

interface RoomState {
  rooms: Room[];

  /** With `parentId`, a sub-room of that top-level room (src/lib/roomTree.ts): no colour slot of its own. */
  createRoom: (name: string, parentId?: string, purpose?: RoomPurpose) => string;
  renameRoom: (roomId: string, name: string) => void;
  /** Deleting a room moves its sub-rooms up one level (to top level for a top-level room); their sessions stay. */
  deleteRoom: (roomId: string) => void;
  /** Put a room inside another room (any depth, Dec 17 2026), or back to top level (null). Refused (false) by `nestProblem`. Never
   *  touches `roomIndex`. */
  setRoomParent: (roomId: string, parentId: string | null) => boolean;
  addSession: (roomId: string, sessionId: string) => void;
  removeSession: (roomId: string, sessionId: string) => void;
  moveSession: (sessionId: string, fromRoomId: string, toRoomId: string) => void;
  toggleCollapse: (roomId: string) => void;
  /** List-view display order only — see `Room.listOrder`. Never touches
   *  `roomIndex`, so this never changes a room's colour. */
  setListOrder: (roomId: string, listOrder: number | undefined) => void;
  /** Many rooms' list order in one write (a reorder, AASC-55); rooms not in
   *  `orders` keep theirs. Like `setListOrder`, never touches `roomIndex`. */
  setListOrders: (orders: ReadonlyMap<string, number>) => void;
  /** The room's own colour (a ROOM_COLOR_PALETTE entry); undefined = its slot colour. */
  setRoomColor: (roomId: string, color: string | undefined) => void;
  /** The room's alert level (src/lib/attention.ts); undefined: its sessions follow the default. */
  setRoomAlertLevel: (roomId: string, level: AlertLevel | undefined) => void;
  /** What the room is for (src/lib/roomPurpose.ts); undefined: a plain room. */
  setRoomPurpose: (roomId: string, purpose: RoomPurpose | undefined) => void;
  migrateSession: (oldSessionId: string, newSessionId: string) => void;
  getRoomForSession: (sessionId: string) => Room | undefined;
  loadFromStorage: () => void;
  /**
   * Replace the room list wholesale from an authoritative source.
   *
   * Rooms live ONLY in this client's `localStorage`, so a second device (a
   * phone on the LAN) starts with none — its room dropdown showed just
   * "No room" while the desktop had a dozen. That device is also, correctly,
   * DENIED the workspace restore claim (the one-shot gate that stops a second
   * device clear-all'ing the desktop's sessions), so it never ran the import
   * that would otherwise have brought rooms across.
   *
   * This is the rooms-only half of that import: it writes rooms and nothing
   * else. It must NEVER be reachable from a path that also creates or clears
   * sessions — that is exactly the destructive behaviour the restore claim
   * exists to prevent.
   *
   * `persist: false` keeps the list in memory only: a pop-out shares
   * localStorage with its main window, which owns what is written there.
   */
  hydrateRooms: (rooms: Room[], opts?: { persist?: boolean }) => void;
}

export const useRoomStore = create<RoomState>((set, get) => ({
  rooms: loadFromLocalStorage(),

  createRoom: (name, parentId, purpose) => {
    const id = `room-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const currentRooms = get().rooms;
    // A sub-room takes its top room's colour, so it needs no slot. Any room can be the parent (Dec 17 2026); one
    // that is gone makes a top-level room instead.
    const parent = parentId === undefined ? undefined : currentRooms.find((r) => r.id === parentId);
    let room: Room;
    if (parent) {
      room = { id, name, sessionIds: [], collapsed: false, createdAt: Date.now(), parentId: parent.id, ...(purpose && { purpose }) };
    } else {
      // Auto-assign next available room index (no limit)
      const usedRooms = new Set(currentRooms.map((r) => r.roomIndex).filter((ri) => ri != null));
      let roomIndex = 0;
      while (usedRooms.has(roomIndex)) roomIndex++;
      room = { id, name, sessionIds: [], collapsed: false, createdAt: Date.now(), roomIndex, ...(purpose && { purpose }) };
    }
    set((state) => {
      const rooms = [...state.rooms, room];
      saveToLocalStorage(rooms);
      return { rooms };
    });
    return id;
  },

  renameRoom: (roomId, name) =>
    set((state) => {
      const rooms = state.rooms.map((r) => (r.id === roomId ? { ...r, name } : r));
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  deleteRoom: (roomId) =>
    set((state) => {
      const promoted = new Set(state.rooms.filter((r) => r.parentId === roomId).map((r) => r.id));
      const rooms = withSlotsForTopLevel(roomsAfterDelete(state.rooms, roomId), promoted);
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  setRoomParent: (roomId, parentId) => {
    const current = get().rooms;
    if (nestProblem(current, roomId, parentId) !== null) return false;
    const nested = current.map((r) => {
      if (r.id !== roomId) return r;
      const next: Room = { ...r, parentId: parentId ?? undefined };
      if (parentId === null) delete next.parentId;
      return next;
    });
    // Out of its parent, a room made as a sub-room needs a colour slot of its own; nesting never touches one.
    const rooms = parentId === null ? withSlotsForTopLevel(nested, new Set([roomId])) : nested;
    saveToLocalStorage(rooms);
    set({ rooms });
    return true;
  },

  addSession: (roomId, sessionId) =>
    set((state) => {
      const rooms = state.rooms.map((r) => {
        if (r.id !== roomId) return r;
        if (r.sessionIds.includes(sessionId)) return r;
        return { ...r, sessionIds: [...r.sessionIds, sessionId] };
      });
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  removeSession: (roomId, sessionId) =>
    set((state) => {
      const rooms = state.rooms.map((r) => {
        if (r.id !== roomId) return r;
        return { ...r, sessionIds: r.sessionIds.filter((id) => id !== sessionId) };
      });
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  moveSession: (sessionId, fromRoomId, toRoomId) =>
    set((state) => {
      if (fromRoomId === toRoomId) return state;
      const rooms = state.rooms.map((r) => {
        if (r.id === fromRoomId) {
          return { ...r, sessionIds: r.sessionIds.filter((id) => id !== sessionId) };
        }
        if (r.id === toRoomId) {
          if (r.sessionIds.includes(sessionId)) return r;
          return { ...r, sessionIds: [...r.sessionIds, sessionId] };
        }
        return r;
      });
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  toggleCollapse: (roomId) =>
    set((state) => {
      const rooms = state.rooms.map((r) =>
        r.id === roomId ? { ...r, collapsed: !r.collapsed } : r,
      );
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  setListOrder: (roomId, listOrder) =>
    set((state) => {
      const rooms = state.rooms.map((r) =>
        r.id === roomId ? { ...r, listOrder } : r,
      );
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  setListOrders: (orders) =>
    set((state) => {
      const rooms = state.rooms.map((r) => {
        const listOrder = orders.get(r.id);
        return listOrder === undefined || listOrder === r.listOrder ? r : { ...r, listOrder };
      });
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  setRoomColor: (roomId, color) =>
    set((state) => {
      const rooms = state.rooms.map((r) => {
        if (r.id !== roomId) return r;
        const next: Room = { ...r, color };
        // Back to the slot colour: no `color` key at all, as before one was picked.
        if (color === undefined) delete next.color;
        return next;
      });
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  setRoomAlertLevel: (roomId, level) =>
    set((state) => {
      const rooms = state.rooms.map((r) => {
        if (r.id !== roomId || r.alertLevel === level) return r;
        const next: Room = { ...r, alertLevel: level };
        // Back to the default: no `alertLevel` key at all, as before one was picked.
        if (level === undefined) delete next.alertLevel;
        return next;
      });
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  setRoomPurpose: (roomId, purpose) =>
    set((state) => {
      const rooms = state.rooms.map((r) => {
        if (r.id !== roomId || r.purpose === purpose) return r;
        const next: Room = { ...r, purpose };
        if (purpose === undefined) delete next.purpose;
        return next;
      });
      saveToLocalStorage(rooms);
      return { rooms };
    }),

  migrateSession: (oldSessionId, newSessionId) =>
    set((state) => {
      let changed = false;
      const rooms = state.rooms.map((r) => {
        const idx = r.sessionIds.indexOf(oldSessionId);
        if (idx === -1) return r;
        changed = true;
        const ids = [...r.sessionIds];
        ids[idx] = newSessionId;
        return { ...r, sessionIds: ids };
      });
      if (changed) saveToLocalStorage(rooms);
      return changed ? { rooms } : state;
    }),

  getRoomForSession: (sessionId) => {
    return get().rooms.find((r) => r.sessionIds.includes(sessionId));
  },

  loadFromStorage: () => {
    const rooms = loadFromLocalStorage();
    // eslint-disable-next-line no-console
    console.info(`[roomStore] loadFromStorage: ${rooms.length} rooms loaded.`,
      rooms.map((r) => `${r.name}(${r.sessionIds.length})`).join(', '));
    set({ rooms });
    return rooms;
  },

  hydrateRooms: (rooms, opts) => {
    if (opts?.persist !== false) saveToLocalStorage(rooms);
    set({ rooms });
  },
}));
