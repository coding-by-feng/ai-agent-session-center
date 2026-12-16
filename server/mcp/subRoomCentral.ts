// subRoomCentral.ts — sub-rooms and room centrals (Dec 14 2026). A room central's scope takes in its room's sub-rooms
// (scope.ts), but a sub-room with a live room central of its own is that central's to drive: its parent's central
// hands work down to it (task_delegate to its central id) rather than typing into its sessions. This is the one
// lookup the policy's rail needs (policy.ts `SteerContext.subRoomCentral`), pure over the rooms and live centrals.

import { ancestorsOf, parentRoomOf } from '../../src/lib/roomTree.js';
import type { Room } from '../../src/types/room.js';
import type { Session } from '../../src/types/session.js';
import type { CentralRecord } from './types.js';

/**
 * The live central of the room below the caller's that should drive `session`, when `caller` is a room central: the
 * nearest room on the way up from the session's room to the caller's (any depth, Dec 17 2026) that has a live room
 * central of its own. Null for a global or project caller, a session in the caller's own room or outside its tree, or
 * when no room in between has a central.
 */
export function subRoomCentralOf(
  caller: Pick<CentralRecord, 'kind' | 'scopeRef' | 'centralId'>,
  session: Pick<Session, 'sessionId'>,
  rooms: readonly Room[],
  centrals: readonly CentralRecord[],
): CentralRecord | null {
  if (caller.kind !== 'room' || caller.scopeRef === null) return null;
  const home = rooms.find((r) => r.sessionIds.includes(session.sessionId));
  if (home === undefined || home.id === caller.scopeRef) return null;
  const ups = ancestorsOf(rooms, home);
  const at = ups.findIndex((r) => r.id === caller.scopeRef);
  if (at === -1) return null;
  for (const room of [home, ...ups.slice(0, at)]) {
    const own = centrals.find((c) => c.kind === 'room' && c.scopeRef === room.id && c.centralId !== caller.centralId);
    if (own !== undefined) return own;
  }
  return null;
}

/** The parent room of `roomId`, or null when it is top-level or unknown (policy.ts `SteerContext.parentRoomId`). */
export function parentRoomIdOf(rooms: readonly Room[], roomId: string): string | null {
  const room = rooms.find((r) => r.id === roomId);
  return room === undefined ? null : parentRoomOf(rooms, room)?.id ?? null;
}
