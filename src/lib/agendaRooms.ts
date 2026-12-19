/**
 * @module agendaRooms
 * A task's room (Dec 18 2026): which room or sub-room an agenda task is filed under, for grouping on the AGENDA tab and
 * for a room central's reach. A task keeps a snapshot (`AgendaTaskRoom`: id, name, ancestors top first) because room ids
 * belong to one Mac and rooms come and go: a task whose room was deleted falls back to the nearest ancestor still
 * there, else Ungrouped. Nothing is ever rewritten on a delete. Pure; shared by the server (MCP scope) and the client.
 */
import type { AgendaTask, AgendaTaskRoom } from '../types/agenda.js';
import { ancestorsOf, roomsInTreeOrder, subtreeRoomIds, type TreeRoom } from './roomTree.js';

/** The group key for tasks with no room, or whose rooms are all gone. */
export const UNGROUPED = '__ungrouped__';

type NamedRoom = TreeRoom & { name: string; listOrder?: number; roomIndex?: number };

/** The strip's list order (src/lib/roomOrder.ts `roomsInListOrder`, which the server can't import: it uses `@/`). */
const inListOrder = <T extends NamedRoom>(rooms: readonly T[]): T[] =>
  [...rooms].sort((a, b) => (a.listOrder ?? a.roomIndex ?? Number.MAX_SAFE_INTEGER) - (b.listOrder ?? b.roomIndex ?? Number.MAX_SAFE_INTEGER));

const nameOf = (r: { name?: string }): string => (typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Unnamed room');

/** A snapshot of the room for a task, or null for an unknown id. */
export function agendaRoomRef(rooms: readonly NamedRoom[], roomId: string): AgendaTaskRoom | null {
  const room = rooms.find((r) => r.id === roomId);
  if (!room) return null;
  const ups = ancestorsOf(rooms, room).reverse().map((r) => ({ id: r.id, name: nameOf(r) }));
  return ups.length > 0 ? { id: room.id, name: nameOf(room), ancestors: ups } : { id: room.id, name: nameOf(room) };
}

/** The room the task sits in now: its own, else the nearest ancestor still there, else null. */
export function resolveAgendaRoom<T extends NamedRoom>(rooms: readonly T[], ref: AgendaTaskRoom | undefined): T | null {
  if (!ref) return null;
  for (const id of [ref.id, ...(ref.ancestors ?? []).map((a) => a.id).reverse()]) {
    const found = rooms.find((r) => r.id === id);
    if (found) return found;
  }
  return null;
}

/** "Exmouth › Deploy": the current names where the rooms still exist, the saved ones where not. */
export function agendaRoomPath(rooms: readonly NamedRoom[], ref: AgendaTaskRoom): string {
  const live = rooms.find((r) => r.id === ref.id);
  if (live) return [...ancestorsOf(rooms, live).reverse().map(nameOf), nameOf(live)].join(' › ');
  return [...(ref.ancestors ?? []).map((a) => a.name), ref.name].join(' › ');
}

/** Is the task filed under `roomId` or one of its sub-rooms (as the rooms are now)? */
export function taskInRoomTree(rooms: readonly NamedRoom[], task: Pick<AgendaTask, 'room'>, roomId: string): boolean {
  const at = resolveAgendaRoom(rooms, task.room);
  return at !== null && subtreeRoomIds(rooms, roomId).includes(at.id);
}

export interface AgendaRoomGroup {
  /** The room id, or UNGROUPED. */
  key: string;
  name: string;
  /** 0 for a top-level room, 1 for its sub-room, and so on. */
  depth: number;
  /** The tasks filed directly here. */
  tasks: AgendaTask[];
  /** Tasks here and in every sub-room. */
  count: number;
}

/**
 * The tasks grouped by room in the rooms' list order, each sub-room after its parent; rooms with no task anywhere in
 * them are left out, and Ungrouped comes last. A task keeps its order within its group.
 */
export function groupTasksByRoom(tasks: readonly AgendaTask[], rooms: readonly NamedRoom[]): AgendaRoomGroup[] {
  const ordered = inListOrder(rooms);
  const direct = new Map<string, AgendaTask[]>();
  for (const t of tasks) {
    const key = resolveAgendaRoom(rooms, t.room)?.id ?? UNGROUPED;
    direct.set(key, [...(direct.get(key) ?? []), t]);
  }
  const groups: AgendaRoomGroup[] = [];
  for (const r of roomsInTreeOrder(ordered)) {
    const count = subtreeRoomIds(rooms, r.id).reduce((n, id) => n + (direct.get(id)?.length ?? 0), 0);
    if (count === 0) continue;
    groups.push({ key: r.id, name: nameOf(r), depth: ancestorsOf(rooms, r).length, tasks: direct.get(r.id) ?? [], count });
  }
  const loose = direct.get(UNGROUPED) ?? [];
  if (loose.length > 0) groups.push({ key: UNGROUPED, name: 'Ungrouped', depth: 0, tasks: loose, count: loose.length });
  return groups;
}

/** The rooms as picker options, in the strip's order with each sub-room after its parent, labelled by path. */
export function agendaRoomOptions(rooms: readonly NamedRoom[]): Array<{ value: string; label: string }> {
  return roomsInTreeOrder(inListOrder(rooms)).map((r) => ({ value: r.id, label: agendaRoomPath(rooms, { id: r.id, name: nameOf(r) }) }));
}

/** The room a card names: where the task shows now (its room, or the nearest one still there); null: Ungrouped. */
export function agendaRoomLabel(rooms: readonly NamedRoom[], ref: AgendaTaskRoom | undefined): string | null {
  const at = resolveAgendaRoom(rooms, ref);
  return at ? agendaRoomPath(rooms, { id: at.id, name: nameOf(at) }) : null;
}
