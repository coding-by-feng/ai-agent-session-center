/**
 * @module sessionArchive
 * Archive (Dec 17 2026): a kill that remembers the session's room, so HISTORY → Archived can resume it
 * back into that room.
 *
 * Rooms live on the client (the Mac's window owns the list, `roomSync.ts`), so the room is read here and
 * sent with the kill; the server keeps it on the history row (`sessions.archive_room`). A resume answers
 * with the new card's id and that room, and `refileResumed` puts the card back.
 */
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import { roomPathOf } from '@/lib/roomTree';
import { isRoomWriter, requestRoomChange } from '@/lib/roomSync';
import type { DbSessionRow } from '@/types';

/** The room a session was archived from: `path` is the label ("Exmouth › Backend"). */
export interface ArchiveRoom {
  id: string;
  name: string;
  path: string;
}

/** The room this session is in now, as an archive keeps it; null when it is in none. */
export function archiveRoomOf(sessionId: string): ArchiveRoom | null {
  const found = roomPathOf(useRoomStore.getState().rooms, sessionId);
  if (!found) return null;
  return { id: found.room.id, name: found.room.name || 'Unnamed room', path: found.full };
}

/** Take the archived card out of its room: the room is kept on the history row, not in the list. */
export function leaveRoomForArchive(sessionId: string, room: ArchiveRoom | null): void {
  if (!room) return;
  void requestRoomChange({ type: 'move', sessionId, roomId: null }, isRoomWriter());
}

/** An archived row's room, read from `archive_room`; null when it had none or it can't be read. */
export function archiveRoomOfRow(row: Pick<DbSessionRow, 'archive_room'>): ArchiveRoom | null {
  if (!row.archive_room) return null;
  try {
    const v = JSON.parse(row.archive_room) as Partial<ArchiveRoom>;
    if (typeof v.id !== 'string' || !v.id) return null;
    return { id: v.id, name: typeof v.name === 'string' ? v.name : '', path: typeof v.path === 'string' ? v.path : '' };
  } catch {
    return null;
  }
}

export type RefileOutcome = 'refiled' | 'room-gone' | 'refused';

/** Put a resumed card (its id for now: the terminal's) back into the room it was archived from. */
export async function refileResumed(cardId: string, room: ArchiveRoom): Promise<RefileOutcome> {
  if (!useRoomStore.getState().rooms.some((r) => r.id === room.id)) return 'room-gone';
  // The CLI's first hook may already have re-keyed the card from its terminal id: move it by the id it has now.
  // (The server also resolves aliases for a move asked from another device.)
  const current = [...useSessionStore.getState().sessions.values()].find((s) => s.terminalId === cardId)?.sessionId ?? cardId;
  const outcome = await requestRoomChange({ type: 'move', sessionId: current, roomId: room.id }, isRoomWriter());
  return outcome.ok ? 'refiled' : 'refused';
}

export interface ArchiveGroup {
  /** The room id, or '' for sessions archived from no room. */
  key: string;
  label: string;
  /** The room has since been deleted (its sessions resume into no room). */
  gone: boolean;
  rows: DbSessionRow[];
}

/** Archived rows grouped by their room, in first-seen order; "No room" last. */
export function groupArchivedByRoom(rows: readonly DbSessionRow[], liveRoomIds: ReadonlySet<string>): ArchiveGroup[] {
  const groups = new Map<string, ArchiveGroup>();
  for (const row of rows) {
    const room = archiveRoomOfRow(row);
    const key = room?.id ?? '';
    let group = groups.get(key);
    if (!group) {
      group = room
        ? { key, label: room.path || room.name || 'Unnamed room', gone: !liveRoomIds.has(room.id), rows: [] }
        : { key, label: 'No room', gone: false, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  const list = [...groups.values()];
  return [...list.filter((g) => g.key), ...list.filter((g) => !g.key)];
}
