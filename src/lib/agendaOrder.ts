/**
 * agendaOrder — the order a person drags agenda cards into (Dec 8 2026).
 *
 *   FOCUS      always in this order          key = order ?? when it was focused   (oldest first, as before)
 *   task list  only in the "Manual" sort     key = order ?? -(when it was made)   (newest first, as "Newest")
 *
 * A drop stores one number on the moved task only: halfway between its new neighbours' keys, so nothing else is
 * rewritten and two devices dragging different cards never clash. Pure: the store sends it, the board reads it.
 */
import type { AgendaTask } from '@/types';

export type AgendaOrderSection = 'focus' | 'list';

/** A step away from the only neighbour: keys are milliseconds-sized, so a second leaves room for many more drops. */
const EDGE_STEP = 1000;

const time = (iso: string | undefined): number => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : 0;
};

export function agendaOrderKey(task: AgendaTask, section: AgendaOrderSection): number {
  if (typeof task.order === 'number' && Number.isFinite(task.order)) return task.order;
  return section === 'focus' ? time(task.focusedAt) : -time(task.createdAt);
}

/** Lowest key first; equal keys keep their creation order. */
export function sortByAgendaOrder(tasks: readonly AgendaTask[], section: AgendaOrderSection): AgendaTask[] {
  return [...tasks].sort((a, b) => agendaOrderKey(a, section) - agendaOrderKey(b, section) || a.createdAt.localeCompare(b.createdAt));
}

/**
 * The `order` that puts `movedId` at `toIndex` of `shown` (the cards as drawn, moved one included), or null when it
 * would not move. `toIndex` counts the list without the moved card.
 */
export function orderForMove(shown: readonly AgendaTask[], movedId: string, toIndex: number, section: AgendaOrderSection): number | null {
  const from = shown.findIndex((t) => t.id === movedId);
  if (from < 0) return null;
  const rest = shown.filter((t) => t.id !== movedId);
  const at = Math.max(0, Math.min(toIndex, rest.length));
  if (at === from) return null;
  const before = rest[at - 1];
  const after = rest[at];
  if (before && after) return (agendaOrderKey(before, section) + agendaOrderKey(after, section)) / 2;
  if (before) return agendaOrderKey(before, section) + EDGE_STEP;
  if (after) return agendaOrderKey(after, section) - EDGE_STEP;
  return null;
}
