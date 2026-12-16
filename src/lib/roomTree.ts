/**
 * @module roomTree
 * Sub-rooms (Dec 14 2026): a normal room can hold sub-rooms, one level deep. A sub-room names its parent in
 * `Room.parentId`; a parent is a top-level room (no `parentId`). The built-in frames (CENTRAL, PINNED, RECENT) are not
 * rooms, so they never take part.
 *
 * Pure and import-free, so the server's room mirror, the MCP scope and the browser share it.
 *
 * - A sub-room whose parent is gone counts as top-level, so a half-synced list never hides a room.
 * - A sub-room has no 3D slot of its own: its robots stand in the parent's room (`slotRoomOf`). Nesting never writes
 *   `roomIndex`; a room taken out of its parent gets its old slot back.
 * - Deleting a parent promotes its sub-rooms to top-level (`roomsAfterDelete`); every session stays where it was.
 */

/** The fields this module reads. */
export interface TreeRoom {
  id: string;
  sessionIds: readonly string[];
  parentId?: string;
}

/** The room's parent, when it is a sub-room of a room that still exists. */
export function parentRoomOf<T extends TreeRoom>(rooms: readonly T[], room: Pick<TreeRoom, 'parentId'>): T | undefined {
  if (room.parentId === undefined) return undefined;
  return rooms.find((r) => r.id === room.parentId);
}

/** Is this room drawn and scoped as a sub-room (its parent exists)? */
export function isSubRoom(rooms: readonly TreeRoom[], room: Pick<TreeRoom, 'parentId'>): boolean {
  return parentRoomOf(rooms, room) !== undefined;
}

/** The sub-rooms of `roomId`, in array order. */
export function childRoomsOf<T extends TreeRoom>(rooms: readonly T[], roomId: string): T[] {
  return rooms.filter((r) => r.parentId === roomId && r.id !== roomId);
}

/** Rooms with no parent (or a parent that is gone), in array order. */
export function topLevelRooms<T extends TreeRoom>(rooms: readonly T[]): T[] {
  return rooms.filter((r) => !isSubRoom(rooms, r));
}

/**
 * A picker's order (Dec 15 2026, phone Move to room / Rooms): each top-level room followed by its sub-rooms, keeping
 * the order of `ordered` (already sorted, e.g. by roomsInListOrder) at both levels. A sub-room whose parent is gone
 * stays at the top level in its own place.
 */
export function roomsInTreeOrder<T extends TreeRoom>(ordered: readonly T[]): T[] {
  const out: T[] = [];
  for (const room of ordered) {
    if (isSubRoom(ordered, room)) continue;
    out.push(room, ...ordered.filter((r) => r.parentId === room.id && r.id !== room.id));
  }
  return out;
}

/** The room and its sub-rooms' ids (just the room for a sub-room); empty for an unknown id. */
export function subtreeRoomIds(rooms: readonly TreeRoom[], roomId: string): string[] {
  const room = rooms.find((r) => r.id === roomId);
  if (room === undefined) return [];
  if (isSubRoom(rooms, room)) return [room.id];
  return [room.id, ...childRoomsOf(rooms, room.id).map((r) => r.id)];
}

/** Every session in the room or one of its sub-rooms. */
export function subtreeSessionIds(rooms: readonly TreeRoom[], roomId: string): Set<string> {
  const ids = new Set(subtreeRoomIds(rooms, roomId));
  const out = new Set<string>();
  for (const r of rooms) if (ids.has(r.id)) r.sessionIds.forEach((s) => out.add(s));
  return out;
}

/** The room whose 3D slot (`roomIndex`) and slot colour this room uses: its parent for a sub-room, else itself. */
export function slotRoomOf<T extends TreeRoom>(rooms: readonly T[], room: T): T {
  return parentRoomOf(rooms, room) ?? room;
}

export type NestProblem = 'no-room' | 'no-parent' | 'self' | 'parent-is-sub-room' | 'has-sub-rooms';

/**
 * Why `roomId` can't go under `parentId` (null: back to top level), or null when it can. One level only: the parent
 * must be a top-level room, and a room that already has sub-rooms can't become one.
 */
export function nestProblem(rooms: readonly TreeRoom[], roomId: string, parentId: string | null): NestProblem | null {
  const room = rooms.find((r) => r.id === roomId);
  if (room === undefined) return 'no-room';
  if (parentId === null) return null;
  if (parentId === roomId) return 'self';
  const parent = rooms.find((r) => r.id === parentId);
  if (parent === undefined) return 'no-parent';
  if (isSubRoom(rooms, parent)) return 'parent-is-sub-room';
  if (childRoomsOf(rooms, roomId).length > 0) return 'has-sub-rooms';
  return null;
}

/** Words for a refused nest, for a toast or a tool's refusal. */
export const NEST_PROBLEM_TEXT: Readonly<Record<NestProblem, string>> = {
  'no-room': 'That room is no longer here.',
  'no-parent': 'The room to put it in is no longer here.',
  self: 'A room can’t go inside itself.',
  'parent-is-sub-room': 'A sub-room can’t hold sub-rooms of its own.',
  'has-sub-rooms': 'This room has sub-rooms, so it can’t become one.',
};

/** The list after deleting `roomId`: its sub-rooms become top-level rooms. Never changes `rooms`. */
export function roomsAfterDelete<T extends TreeRoom>(rooms: readonly T[], roomId: string): T[] {
  return rooms
    .filter((r) => r.id !== roomId)
    .map((r) => {
      if (r.parentId !== roomId) return r;
      const next = { ...r };
      delete next.parentId;
      return next;
    });
}

/**
 * The list with every `parentId` that breaks the one-level rule dropped: one naming the room itself, a room that is
 * gone, or a room that is itself a sub-room. What a pushed list is cleaned to, so no reader meets a deeper tree.
 * Returns `rooms` itself when nothing changes.
 */
export function normalizeRoomTree<T extends TreeRoom>(rooms: readonly T[]): readonly T[] {
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const validParent = (r: T): boolean => {
    if (r.parentId === undefined) return true;
    const parent = byId.get(r.parentId);
    return parent !== undefined && parent.id !== r.id && parent.parentId === undefined;
  };
  if (rooms.every(validParent)) return rooms;
  return rooms.map((r) => {
    if (validParent(r)) return r;
    const next = { ...r };
    delete next.parentId;
    return next;
  });
}

/**
 * The room `sessionId` sits in, with its parent when that room is a sub-room, and the words a card shows for it
 * ("Lessons › IT"; Dec 16 2026, RECENT and PINNED cards). Null for a session in no room.
 */
export function roomPathOf<T extends TreeRoom & { name?: string }>(
  rooms: readonly T[], sessionId: string,
): { room: T; parent?: T; label: string } | null {
  const room = rooms.find((r) => Array.isArray(r.sessionIds) && r.sessionIds.includes(sessionId));
  if (!room) return null;
  const nameOf = (r: T) => (typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Unnamed room');
  const parent = parentRoomOf(rooms, room);
  return parent ? { room, parent, label: `${nameOf(parent)} › ${nameOf(room)}` } : { room, label: nameOf(room) };
}

