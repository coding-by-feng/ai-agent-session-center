/**
 * roomOptions — the room pickers' options (session header, New session; Dec 27 2026): "No room", then every room with
 * its sub-rooms under it, in the session list's order. Rooms are told apart by id, so two of the same name both work.
 */
import type { SelectOption } from '@/components/ui/Select';
import type { Room } from '@/types';
import { roomsInListOrder } from './roomOrder';
import { ancestorsOf, depthOf, roomsInTreeOrder } from './roomTree';

/** Deeper rooms stop moving right here, so a narrow menu keeps space for the name. */
const MAX_DEPTH = 4;

export function roomSelectOptions(rooms: readonly Room[]): SelectOption[] {
  return [
    { value: '', label: 'No room', depth: 0 },
    ...roomsInTreeOrder(roomsInListOrder(rooms)).map((room): SelectOption => {
      const parents = ancestorsOf(rooms, room).reverse().map((r) => r.name);
      return {
        value: room.id,
        label: room.name,
        depth: Math.min(depthOf(rooms, room), MAX_DEPTH),
        ...(parents.length > 0 ? { parentLabel: parents.join(' / ') } : {}),
      };
    }),
  ];
}
