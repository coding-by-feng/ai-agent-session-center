/**
 * @module roomTree
 * Sub-rooms (Dec 14 2026): a normal room can hold sub-rooms. A sub-room names its parent in `Room.parentId`.
 * Dec 17 2026: any depth (a sub-room can hold its own); the one rule left is no cycle. The built-in frames (CENTRAL,
 * PINNED, RECENT) are not rooms, so they never take part.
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
export function parentRoomOf<T extends Pick<TreeRoom, 'id' | 'parentId'>>(rooms: readonly T[], room: Pick<TreeRoom, 'parentId'>): T | undefined {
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
 * A picker's order (Dec 15 2026, phone Move to room / Rooms): each top-level room followed by its sub-rooms, depth
 * first (Dec 17 2026: any depth), keeping the order of `ordered` (already sorted, e.g. by roomsInListOrder) at every
 * level. A sub-room whose parent is gone stays at the top level in its own place.
 */
export function roomsInTreeOrder<T extends TreeRoom>(ordered: readonly T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  const walk = (room: T): void => {
    if (seen.has(room.id)) return;
    seen.add(room.id);
    out.push(room);
    for (const child of ordered) if (child.parentId === room.id && child.id !== room.id) walk(child);
  };
  for (const room of ordered) if (!isSubRoom(ordered, room)) walk(room);
  return out;
}

/** The room and every room below it, depth first; empty for an unknown id. */
export function subtreeRoomIds(rooms: readonly TreeRoom[], roomId: string): string[] {
  if (!rooms.some((r) => r.id === roomId)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push(id);
    for (const child of childRoomsOf(rooms, id)) walk(child.id);
  };
  walk(roomId);
  return out;
}

/** The room's ancestors, from its parent up to its top room (gone parents end the chain; a cycle stops it). */
export function ancestorsOf<T extends Pick<TreeRoom, 'id' | 'parentId'>>(rooms: readonly T[], room: Pick<TreeRoom, 'id' | 'parentId'>): T[] {
  const out: T[] = [];
  const seen = new Set<string>([room.id]);
  let cur: Pick<TreeRoom, 'parentId'> = room;
  for (let parent = parentRoomOf(rooms, cur); parent !== undefined && !seen.has(parent.id); parent = parentRoomOf(rooms, cur)) {
    seen.add(parent.id);
    out.push(parent);
    cur = parent;
  }
  return out;
}

/** How deep the room sits: 0 for a top-level room, 1 for its sub-room, and so on. */
export function depthOf(rooms: readonly TreeRoom[], room: Pick<TreeRoom, 'id' | 'parentId'>): number {
  return ancestorsOf(rooms, room).length;
}

/** Every session in the room or one of its sub-rooms. */
export function subtreeSessionIds(rooms: readonly TreeRoom[], roomId: string): Set<string> {
  const ids = new Set(subtreeRoomIds(rooms, roomId));
  const out = new Set<string>();
  for (const r of rooms) if (ids.has(r.id)) r.sessionIds.forEach((s) => out.add(s));
  return out;
}

/** The room whose 3D slot (`roomIndex`) and slot colour this room uses: its top room for a sub-room, else itself. */
export function slotRoomOf<T extends TreeRoom>(rooms: readonly T[], room: T): T {
  return ancestorsOf(rooms, room).at(-1) ?? room;
}

export type NestProblem = 'no-room' | 'no-parent' | 'self' | 'cycle';

/**
 * Why `roomId` can't go under `parentId` (null: back to top level), or null when it can. Any depth (Dec 17 2026): the
 * parent only may not be the room itself or one of the rooms below it.
 */
export function nestProblem(rooms: readonly TreeRoom[], roomId: string, parentId: string | null): NestProblem | null {
  const room = rooms.find((r) => r.id === roomId);
  if (room === undefined) return 'no-room';
  if (parentId === null) return null;
  if (parentId === roomId) return 'self';
  const parent = rooms.find((r) => r.id === parentId);
  if (parent === undefined) return 'no-parent';
  if (subtreeRoomIds(rooms, roomId).includes(parentId)) return 'cycle';
  return null;
}

/** Words for a refused nest, for a toast or a tool's refusal. */
export const NEST_PROBLEM_TEXT: Readonly<Record<NestProblem, string>> = {
  'no-room': 'That room is no longer here.',
  'no-parent': 'The room to put it in is no longer here.',
  self: 'A room can’t go inside itself.',
  cycle: 'A room can’t go inside one of its own sub-rooms.',
};

/**
 * The list after deleting `roomId`: its sub-rooms move up one level, into its parent (top level when it had none).
 * Never changes `rooms`.
 */
export function roomsAfterDelete<T extends TreeRoom>(rooms: readonly T[], roomId: string): T[] {
  const gone = rooms.find((r) => r.id === roomId);
  const up = gone === undefined ? undefined : parentRoomOf(rooms, gone)?.id;
  return rooms
    .filter((r) => r.id !== roomId)
    .map((r) => {
      if (r.parentId !== roomId) return r;
      const next = { ...r };
      if (up === undefined) delete next.parentId;
      else next.parentId = up;
      return next;
    });
}

/**
 * The list with every `parentId` that can't stand dropped: one naming the room itself, a room that is gone, or one
 * that closes a cycle (walking up from the room comes back to it; the first room of the loop in list order loses its
 * parent). What a pushed list is cleaned to, so no reader meets a loop. Any depth is kept (Dec 17 2026). Returns
 * `rooms` itself when nothing changes.
 */
export function normalizeRoomTree<T extends TreeRoom>(rooms: readonly T[]): readonly T[] {
  const parent = new Map<string, string | undefined>(rooms.map((r) => [r.id, r.parentId]));
  const dropped = new Set<string>();
  for (const r of rooms) {
    const p = parent.get(r.id);
    if (p === undefined) continue;
    if (p === r.id || !parent.has(p)) { parent.set(r.id, undefined); dropped.add(r.id); continue; }
    const seen = new Set<string>([r.id]);
    for (let cur = parent.get(r.id); cur !== undefined; cur = parent.get(cur)) {
      if (seen.has(cur)) { parent.set(r.id, undefined); dropped.add(r.id); break; }
      seen.add(cur);
    }
  }
  if (dropped.size === 0) return rooms;
  return rooms.map((r) => {
    if (!dropped.has(r.id)) return r;
    const next = { ...r };
    delete next.parentId;
    return next;
  });
}

/**
 * The room `sessionId` sits in, with its parent when that room is a sub-room, and the words a card shows for it
 * ("Lessons › IT"; Dec 16 2026, RECENT and PINNED cards). Dec 17 2026: every level is named; past three the middle is
 * cut ("Lessons › … › Week 3 › Quiz") and `full` holds the whole path for a tooltip. Null for a session in no room.
 */
export function roomPathOf<T extends TreeRoom & { name?: string }>(
  rooms: readonly T[], sessionId: string,
): { room: T; parent?: T; label: string; full: string } | null {
  const room = rooms.find((r) => Array.isArray(r.sessionIds) && r.sessionIds.includes(sessionId));
  if (!room) return null;
  const nameOf = (r: T) => (typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Unnamed room');
  const ups = ancestorsOf(rooms, room);
  const names = [...ups.reverse().map(nameOf), nameOf(room)];
  const full = names.join(' › ');
  const label = names.length > 3 ? [names[0], '…', ...names.slice(-2)].join(' › ') : full;
  const parent = parentRoomOf(rooms, room);
  return parent ? { room, parent, label, full } : { room, label, full };
}
