/**
 * @module railTags
 * The rail's tag cloud (Dec 24 2026, RailTagCloud): one chip per room and one per project under the search box, each
 * with how many of the listed sessions it holds, and the two-line fold of each row.
 *
 * - Rooms come in the rail's own order: list order (`Room.listOrder`, never `roomIndex` alone, roomOrder.ts), each
 *   sub-room right after its parent (roomTree.ts). A room counts its sub-rooms' sessions too, because picking it in
 *   the room filter shows them (sessionStrip.ts `filterByRooms`).
 * - Projects are projectGroups.ts's: `host|path` keys, labelled with the directory's name, in the order the project
 *   frames were moved to.
 * - Counts are over the sessions passed in: the ones the rail lists for the computers shown. A chip with none is
 *   left out, unless it is chosen (it must stay to be turned off).
 *
 * Pure: imports only other pure modules (no stores, no React).
 */
import type { Room } from '@/types/room';
import type { Session } from '@/types/session';
import { groupSessionsByProject, normalizeProjectPath, orderProjectGroups, projectKey } from './projectGroups';
import { roomColor } from './roomColor';
import { roomsInListOrder } from './roomOrder';
import { ancestorsOf, roomsInTreeOrder, subtreeSessionIds } from './roomTree';

export interface RailTagChip {
  /** The room's id, or the project's `host|path` key. */
  id: string;
  /** What the chip says (it ellipsises). */
  label: string;
  /** The full name, for the tooltip: `Parent › Room`, or the project's path. */
  title: string;
  count: number;
  selected: boolean;
  /** Rooms only: the room's colour, a sub-room without one taking its nearest ancestor's (as its frame does). */
  color?: string;
}

const nameOf = (room: Pick<Room, 'name'>): string => room.name?.trim() || 'Unnamed room';

/** A sub-room's frame colour: its own, else the nearest ancestor's own, else the top room's slot colour. */
function chipColor(rooms: readonly Room[], room: Room): string {
  const ups = ancestorsOf(rooms, room);
  if (ups.length === 0) return roomColor(room);
  const own = [room, ...ups.slice(0, -1)].find((r) => r.color);
  return own?.color ?? roomColor(ups[ups.length - 1]);
}

/** One chip per room holding any of `sessions` (or chosen), in the rail's order. */
export function roomTagChips(
  rooms: readonly Room[], sessions: readonly Session[], selected: ReadonlySet<string>,
): RailTagChip[] {
  const listed = new Set(sessions.map((s) => s.sessionId));
  return roomsInTreeOrder(roomsInListOrder(rooms)).flatMap((room): RailTagChip[] => {
    let count = 0;
    for (const id of subtreeSessionIds(rooms, room.id)) if (listed.has(id)) count++;
    const isSelected = selected.has(room.id);
    if (count === 0 && !isSelected) return [];
    const title = [...ancestorsOf(rooms, room).reverse(), room].map(nameOf).join(' › ');
    return [{ id: room.id, label: nameOf(room), title, count, selected: isSelected, color: chipColor(rooms, room) }];
  });
}

/** `host|path` → the folder's name, `@host` for another machine (a chosen project with no session left). */
function labelOfKey(key: string): { label: string; title: string } {
  const bar = key.indexOf('|');
  const host = bar < 0 ? 'localhost' : key.slice(0, bar);
  const path = normalizeProjectPath(bar < 0 ? key : key.slice(bar + 1));
  const name = path.split('/').filter(Boolean).at(-1) ?? path;
  return host === 'localhost' ? { label: name, title: path } : { label: `${name}@${host}`, title: `${path}@${host}` };
}

/** One chip per project among `sessions`, in the project frames' order; chosen ones with no session follow. */
export function projectTagChips(
  sessions: readonly Session[], selected: ReadonlySet<string>, projectOrder: readonly string[] = [],
): RailTagChip[] {
  const { groups } = groupSessionsByProject(sessions);
  const chips = orderProjectGroups(groups, projectOrder).map((g): RailTagChip => ({
    id: g.key,
    label: g.label,
    title: g.local ? g.path : `${g.path}@${g.host}`,
    count: g.sessions.length,
    selected: selected.has(g.key),
  }));
  const shown = new Set(chips.map((c) => c.id));
  for (const key of selected) {
    if (!shown.has(key)) chips.push({ id: key, ...labelOfKey(key), count: 0, selected: true });
  }
  return chips;
}

/** The sessions in any of the chosen projects; `sessions` itself when none is chosen. */
export function filterByProjects<T extends Session>(sessions: T[], selectedKeys: ReadonlySet<string>): T[] {
  if (selectedKeys.size === 0) return sessions;
  return sessions.filter((s) => {
    const key = projectKey(s);
    return key !== null && selectedKeys.has(key);
  });
}

/**
 * Is the cloud worth drawing? Not with no room and at most one project (nothing to choose between), unless a chip
 * is on: then it stays, so its filter line and ✕ can turn the filter off.
 */
export function showsRailTagCloud(rooms: readonly RailTagChip[], projects: readonly RailTagChip[]): boolean {
  if ([...rooms, ...projects].some((c) => c.selected)) return true;
  return rooms.length > 0 || projects.length > 1;
}

/**
 * How many lines chips of these widths fill in a wrapping row `available` px wide, with `gap` px between them. A
 * chip wider than the row takes a line of its own (CSS shrinks it and its label ellipsises).
 */
export function railTagLines(widths: readonly number[], available: number, gap: number): number {
  let lines = 0;
  let used = 0;
  for (const raw of widths) {
    const w = Math.min(raw, available);
    if (lines === 0 || used + gap + w > available) {
      lines++;
      used = w;
    } else {
      used += gap + w;
    }
  }
  return lines;
}

/**
 * How many chips a folded row shows: all of them when they fit in `maxLines`, else as many as fit with the "+N"
 * chip (`moreWidth`) after them on the last line. All of them while the row has no width yet (not laid out).
 */
export function foldChips(
  widths: readonly number[], available: number, gap: number, moreWidth: number, maxLines = 2,
): number {
  if (available <= 0 || railTagLines(widths, available, gap) <= maxLines) return widths.length;
  for (let n = widths.length - 1; n > 0; n--) {
    if (railTagLines([...widths.slice(0, n), moreWidth], available, gap) <= maxLines) return n;
  }
  return 0;
}

/** The names the "filtering:" line lists: chosen rooms, then chosen projects. */
export function railFilterNames(rooms: readonly RailTagChip[], projects: readonly RailTagChip[]): string[] {
  return [...rooms, ...projects].filter((c) => c.selected).map((c) => c.label);
}
