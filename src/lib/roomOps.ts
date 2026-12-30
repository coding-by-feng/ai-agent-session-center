/**
 * @module roomOps
 * Room changes as one value (`RoomOp`, AASC-20), applied on the device that owns
 * the rooms and asked for from every other one.
 *
 * The Mac's main window (the workspace writer) owns the room list. On it, a
 * change is a room-store action, as it always was. Anywhere else — a remote
 * phone, a LAN browser, a pop-out — the change goes to the server
 * (`sendRoomOp`), which checks it against what that device may see and hands it
 * to the writer over its socket (`room_op`); the writer applies it here
 * (`applyRoomOp`) and its next push brings the result back to everyone.
 *
 * Only room-store actions are used, and none writes `roomIndex`: that is the
 * room's own colour slot. A colour is `Room.color`, a reorder `Room.listOrder`.
 */
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import { ROOM_COLOR_PALETTE } from '@/lib/roomColor';
import { listOrdersAfterReorder } from '@/lib/roomOrder';
import { isAlertLevel } from '@/lib/attention';
import { isRoomPurpose } from '@/lib/roomPurpose';
import type { RoomOp } from '@/types';

/** What a phone says when no Mac window is connected to apply a change. */
export const NO_WRITER_MESSAGE = 'Open AASC on your Mac to change rooms.';

/** Take a session out of every other room, then into `roomId` (null: no room). */
export function moveSessionToRoom(sessionId: string, roomId: string | null): void {
  const store = useRoomStore.getState();
  for (const r of store.rooms) {
    if (r.id !== roomId && r.sessionIds.includes(sessionId)) store.removeSession(r.id, sessionId);
  }
  if (roomId) store.addSession(roomId, sessionId);
}

const hasRoom = (roomId: string): boolean => useRoomStore.getState().rooms.some((r) => r.id === roomId);
/** Is a session that has not ended in the room, as this window has it now? */
function holdsLiveSession(roomId: string): boolean {
  const { sessions } = useSessionStore.getState();
  const ids = useRoomStore.getState().rooms.find((r) => r.id === roomId)?.sessionIds ?? [];
  return ids.some((id) => (sessions.get(id)?.status ?? 'ended') !== 'ended');
}

const isString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** As many rooms as the server lets a list hold (ROOM_LIMITS.rooms). */
const MAX_REORDER_IDS = 200;

/** A reorder's ids: non-empty strings, none repeated, not more than a list can hold. */
function readRoomIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_REORDER_IDS) return null;
  if (!value.every(isString)) return null;
  return new Set(value).size === value.length ? [...value] : null;
}

/**
 * A room op as the server sent it, or null when it is not one. The server has
 * already validated it; this keeps a malformed message from reaching the store.
 */
export function readRoomOp(value: unknown): RoomOp | null {
  if (!value || typeof value !== 'object') return null;
  const op = value as Record<string, unknown>;
  switch (op.type) {
    case 'create': {
      if (!isString(op.name)) return null;
      if (op.sessionId !== undefined && !isString(op.sessionId)) return null;
      if (op.parentId !== undefined && !isString(op.parentId)) return null;
      if (op.purpose !== undefined && !isRoomPurpose(op.purpose)) return null;
      return {
        type: 'create',
        name: op.name,
        ...(op.sessionId === undefined ? {} : { sessionId: op.sessionId as string }),
        ...(op.parentId === undefined ? {} : { parentId: op.parentId as string }),
        ...(op.purpose === undefined ? {} : { purpose: op.purpose }),
      };
    }
    case 'nest':
      if (!isString(op.roomId)) return null;
      return op.parentId === null || isString(op.parentId) ? { type: 'nest', roomId: op.roomId, parentId: op.parentId } : null;
    case 'rename':
      return isString(op.roomId) && isString(op.name) ? { type: 'rename', roomId: op.roomId, name: op.name } : null;
    case 'color':
      if (!isString(op.roomId)) return null;
      if (op.color === null) return { type: 'color', roomId: op.roomId, color: null };
      return isString(op.color) && ROOM_COLOR_PALETTE.includes(op.color) ? { type: 'color', roomId: op.roomId, color: op.color } : null;
    case 'purpose':
      if (!isString(op.roomId)) return null;
      return op.purpose === null || isRoomPurpose(op.purpose) ? { type: 'purpose', roomId: op.roomId, purpose: op.purpose } : null;
    case 'alert-level':
      if (!isString(op.roomId)) return null;
      if (op.level === null) return { type: 'alert-level', roomId: op.roomId, level: null };
      return isAlertLevel(op.level) ? { type: 'alert-level', roomId: op.roomId, level: op.level } : null;
    case 'delete':
      if (!isString(op.roomId)) return null;
      return { type: 'delete', roomId: op.roomId, ...(op.onlyIfEmpty === undefined ? {} : { onlyIfEmpty: true }) };
    case 'move':
      if (!isString(op.sessionId)) return null;
      return op.roomId === null || isString(op.roomId) ? { type: 'move', sessionId: op.sessionId, roomId: op.roomId } : null;
    case 'reorder': {
      const roomIds = readRoomIds(op.roomIds);
      return roomIds ? { type: 'reorder', roomIds } : null;
    }
    default:
      return null;
  }
}

/** Apply one change with the room store. A room this device doesn't have is skipped. */
export function applyRoomOp(op: RoomOp): void {
  const store = useRoomStore.getState();
  switch (op.type) {
    case 'create': {
      const id = store.createRoom(op.name, op.parentId, op.purpose);
      if (op.sessionId) moveSessionToRoom(op.sessionId, id);
      return;
    }
    case 'rename':
      if (hasRoom(op.roomId)) store.renameRoom(op.roomId, op.name);
      return;
    case 'color':
      if (hasRoom(op.roomId)) store.setRoomColor(op.roomId, op.color ?? undefined);
      return;
    case 'purpose':
      if (hasRoom(op.roomId)) store.setRoomPurpose(op.roomId, op.purpose ?? undefined);
      return;
    case 'alert-level':
      if (hasRoom(op.roomId)) store.setRoomAlertLevel(op.roomId, op.level ?? undefined);
      return;
    case 'delete':
      if (op.onlyIfEmpty && holdsLiveSession(op.roomId)) return;
      if (hasRoom(op.roomId)) store.deleteRoom(op.roomId);
      return;
    case 'move':
      if (op.roomId === null || hasRoom(op.roomId)) moveSessionToRoom(op.sessionId, op.roomId);
      return;
    case 'nest':
      // Refused quietly when the list changed under it (nestProblem): the next push shows what stands.
      if (hasRoom(op.roomId)) store.setRoomParent(op.roomId, op.parentId);
      return;
    case 'reorder': {
      // listOrder only, dense over every room; rooms the asker can't see keep
      // their slot, and ids this device doesn't have are skipped.
      const orders = listOrdersAfterReorder(store.rooms, op.roomIds);
      if (orders) store.setListOrders(orders);
      return;
    }
  }
}

export type RoomOpOutcome = { ok: true } | { ok: false; message: string };

/** Words for a refused change, from the server's answer. */
function refusal(status: number, error: unknown, op: RoomOp): string {
  if (error === 'no-writer') return NO_WRITER_MESSAGE;
  if (error === 'room-has-hidden-sessions') {
    // A delete or a room's alert level reaches the sessions this device can't see (server/roomsRouter.ts).
    const change = op.type === 'alert-level' ? 'Set its alert level' : 'Delete it';
    return `This room holds sessions not shared with this device. ${change} on your Mac.`;
  }
  if (error === 'nest-refused') return 'A sub-room can’t hold sub-rooms, and a room with sub-rooms can’t become one.';
  if (status === 404) return 'That room or session is no longer here.';
  if (status === 429) return 'Too many room changes. Try again in a moment.';
  return 'Couldn’t change rooms. Try again.';
}

/** Ask the Mac for a room change. Resolves once the server has handed it to the Mac's window. */
export async function sendRoomOp(op: RoomOp): Promise<RoomOpOutcome> {
  try {
    const res = await fetch('/api/rooms/ops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(op),
    });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return { ok: false, message: refusal(res.status, body?.error, op) };
  } catch {
    return { ok: false, message: 'Couldn’t reach your Mac. Rooms not changed.' };
  }
}
