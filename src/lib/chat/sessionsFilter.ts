/**
 * sessionsFilter.ts — the rooms and projects a phone's Sessions list is narrowed to (Dec 25 2026), by the desktop
 * rail's own rules: any of the chosen rooms (a parent brings its sub-rooms), and any of the chosen projects. Pure.
 */
import type { Room, Session } from '@/types';
import { filterByProjects, type RailTagChip } from '@/lib/railTags';
import { filterByRooms } from '@/lib/sessionStrip';

/** The listed sessions, and whether a choice narrows them. A chosen room that is gone (deleted) counts as no choice. */
export function narrowSessions(
  sessions: Session[], rooms: readonly Room[], roomIds: ReadonlySet<string>, projectKeys: ReadonlySet<string>,
): { sessions: Session[]; active: boolean } {
  const live = new Set(rooms.filter((r) => roomIds.has(r.id)).map((r) => r.id));
  return {
    sessions: filterByProjects(filterByRooms(sessions, live, rooms), projectKeys),
    active: live.size > 0 || projectKeys.size > 0,
  };
}

/** The first `max` chips and every chosen one, and how many are left out. A single one left over is simply shown. */
export function capTags(chips: readonly RailTagChip[], max: number): { shown: RailTagChip[]; hidden: number } {
  if (chips.length <= max + 1) return { shown: [...chips], hidden: 0 };
  const shown = chips.filter((c, i) => i < max || c.selected);
  return { shown, hidden: chips.length - shown.length };
}
