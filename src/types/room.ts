// ---------------------------------------------------------------------------
// Rooms — shared by the browser's room store and the server's room mirror
// ---------------------------------------------------------------------------

import type { AlertLevel } from '../lib/attention.js';
import type { RoomPurpose } from '../lib/roomPurpose.js';

export interface Room {
  id: string;
  name: string;
  sessionIds: string[];
  collapsed: boolean;
  createdAt: number;
  /** The room's slot, given once when it is created. It picks the room's
   *  colour (lib/roomColor.ts) and is the fallback order where `listOrder` is
   *  unset. Reordering a room in a list must NEVER write this field: that
   *  would change its colour. See `listOrder` below. */
  roomIndex?: number;
  /** Display order for LIST views only (`SessionSwitcher`'s room-grouped
   *  strip) — independent of `roomIndex`. Undefined means "no explicit
   *  order yet"; the list falls back to `roomIndex` (then array order) so
   *  existing rooms don't visibly reshuffle until the user actually
   *  reorders one for the first time. The 3D
   *  office lays its rooms out in this order too. */
  listOrder?: number;
  /** A colour the user picked (one of ROOM_COLOR_PALETTE, lib/roomColor.ts),
   *  overriding the slot colour `roomIndex` gives. Undefined = the slot
   *  colour. Picking a colour never touches `roomIndex`. */
  color?: string;
  /** The alert level of the room's sessions that have none of their own (src/lib/attention.ts, Nov 25 2026).
   *  Undefined = they follow the default level. */
  alertLevel?: AlertLevel;
  /** Sub-rooms (Dec 14 2026, src/lib/roomTree.ts): the top-level room this one sits in, one level deep. Undefined =
   *  a top-level room. Nesting never writes `roomIndex`. */
  parentId?: string;
  /** What the room is for (src/lib/roomPurpose.ts, Dec 30 2026): its furniture in the 3D office, nothing else. */
  purpose?: RoomPurpose;
}

/**
 * One room change asked for by a device that does not own the rooms (AASC-20).
 * The server checks it and hands it to the workspace writer (the Mac), which
 * applies it with its room store; the result reaches everyone as `rooms_update`.
 *
 *  - create  a new room; with `sessionId`, the session moves into it; with `parentId`, a sub-room of that room; with
 *            `purpose`, furnished for it
 *  - rename  a room's name
 *  - color   a palette colour, or null for the room's slot colour
 *  - purpose what the room is for, or null for a plain room
 *  - alert-level  the room's alert level, or null to follow the default
 *  - delete  the room; its sessions stay open and leave it
 *  - move    a session into a room, or out of every room (null)
 *  - nest    put a room inside a top-level room (`parentId`), or back to top level (null); one level only
 *  - reorder the rooms' LIST order (`listOrder`, AASC-55): `roomIds` in their new
 *            order. A device names only the rooms it can see; the writer puts
 *            them in the slots they hold and leaves every other room where it
 *            is. Never `roomIndex` (the colour slot).
 */
export type RoomOp =
  | { type: 'create'; name: string; sessionId?: string; parentId?: string; purpose?: RoomPurpose }
  | { type: 'rename'; roomId: string; name: string }
  | { type: 'color'; roomId: string; color: string | null }
  | { type: 'purpose'; roomId: string; purpose: RoomPurpose | null }
  | { type: 'alert-level'; roomId: string; level: AlertLevel | null }
  /** `onlyIfEmpty`: the Mac's window keeps the room when a live session is in it by then (Dec 15 2026, MCP room_delete). */
  | { type: 'delete'; roomId: string; onlyIfEmpty?: true }
  | { type: 'move'; sessionId: string; roomId: string | null }
  | { type: 'nest'; roomId: string; parentId: string | null }
  | { type: 'reorder'; roomIds: string[] };

/** The rooms as one device may see them, with the revision they were cut at. */
export interface RoomList {
  rooms: Room[];
  /** Newer lists replace older ones; a lower revision is a late answer. */
  revision: number;
}
