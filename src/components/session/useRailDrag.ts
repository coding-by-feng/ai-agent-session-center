/**
 * useRailDrag — moving the session list's room frames, project frames and pinned cards, by drag or ▲/▼.
 */
import { useMemo, useCallback, useState, useRef } from 'react';
import type { Room } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import { groupByRoom, groupIdsOf, groupedOrder, mergeGroupOrder } from '@/lib/builtinFrameGroups';
import { useRoomDragReorder } from '@/hooks/useRoomDragReorder';
import { mergeProjectOrder } from '@/lib/projectGroups';
import type { RoomDragRect } from '@/lib/roomDragReorder';
import type { StripItem } from '@/lib/sessionStrip';

interface Options {
  items: readonly StripItem[];
  rooms: readonly Room[];
  isVertical: boolean;
  searching: boolean;
}

/** Drag and ▲/▼ over one kind of frame: `ids` in the order shown, `commit` saves a new one. */
function useFrameReorder(ids: string[], commit: (ids: string[]) => void) {
  const els = useRef<Map<string, HTMLElement>>(new Map());
  const register = useCallback((id: string, el: HTMLElement | null) => {
    if (el) els.current.set(id, el);
    else els.current.delete(id);
  }, []);
  const getRects = useCallback((): RoomDragRect[] => ids.flatMap((id) => {
    const el = els.current.get(id);
    if (!el) return [];
    const r = el.getBoundingClientRect();
    return [{ id, top: r.top, bottom: r.bottom }];
  }), [ids]);
  // The frame the hook writes the carry offset onto and settles on drop.
  const getEl = useCallback((id: string) => els.current.get(id), []);
  const { draggingId, shifts, onPointerDown } = useRoomDragReorder(ids, getRects, commit, getEl);
  const move = useCallback((id: string, direction: -1 | 1) => {
    const idx = ids.indexOf(id);
    const swapIdx = idx + direction;
    if (idx === -1 || swapIdx < 0 || swapIdx >= ids.length) return;
    const next = [...ids];
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    commit(next);
  }, [ids, commit]);
  return { ids, register, move, draggingId, shifts, onPointerDown };
}

/**
 * Rooms. Scoped to rooms that actually render a frame right now (a room with no sessions passing the active filter has
 * nothing to grab or drop onto) — "adjacent" must mean visually adjacent, not adjacent in the full rooms array, or a
 * click on ▼ could jump over an invisible room with no observable effect.
 */
function useRoomDrag(items: readonly StripItem[]) {
  const setRoomListOrder = useRoomStore((s) => s.setListOrder);
  const ids = useMemo(
    // Sub-room frames follow their parent (Dec 14 2026): they take no part in room reordering.
    () => items.flatMap((i) => (i.type === 'room' && !i.sub ? [i.room.id] : [])),
    [items],
  );
  /** Writes ONLY listOrder, never roomIndex: a dense 0..N-1 across every visible room. Re-normalizing on every commit
   *  (not just patching the two that moved) means a room's listOrder never depends on a borrowed roomIndex or
   *  MAX_SAFE_INTEGER value from before its first-ever reorder. */
  const commit = useCallback((nextIds: string[]) => {
    nextIds.forEach((id, i) => setRoomListOrder(id, i));
  }, [setRoomListOrder]);
  return useFrameReorder(ids, commit);
}

/** Projects (Dec 3 2026). The order is this device's (uiStore `projectOrder`); a move saves every shown frame's key,
 *  keeping hidden ones' slots. */
function useProjectDrag(items: readonly StripItem[]) {
  const projectOrder = useUiStore((s) => s.projectOrder);
  const setProjectOrder = useUiStore((s) => s.setProjectOrder);
  const keys = useMemo(() => items.flatMap((i) => (i.type === 'project' ? [i.group.key] : [])), [items]);
  const commit = useCallback((next: string[]) => {
    setProjectOrder(mergeProjectOrder(next, projectOrder));
  }, [setProjectOrder, projectOrder]);
  return useFrameReorder(keys, commit);
}

/**
 * PINNED's cards (Nov 18 2026). The whole card is the handle (card mode: a click that never travels is still a click).
 * Rail only, like rooms: the drop maths compares Y. Not while a search or a room filter hides some pinned cards, or the
 * order sent would skip them.
 */
function usePinnedDrag({ items, rooms, isVertical, searching }: Options) {
  const filtered = useUiStore((s) => s.selectedRoomIds.size > 0);
  const flat = useUiStore((s) => s.pinnedRoomFlat);
  const idsKey = useMemo(() => {
    const frame = items.find((i) => i.type === 'pinned');
    return frame && frame.type === 'pinned' ? frame.sessions.map((s) => s.sessionId).join('\n') : '';
  }, [items]);
  const pinnedIds = useMemo(() => (idsKey ? idsKey.split('\n') : []), [idsKey]);
  // Dec 19 2026: in the rail PINNED and RECENT show their cards under their room (builtinFrameGroups.ts).
  const groups = useMemo(() => {
    // Flat: no groups, so cards name their room and a drag reorders the whole list.
    if (!isVertical || flat) return null;
    const frame = items.find((i) => i.type === 'pinned');
    return frame && frame.type === 'pinned' ? groupByRoom(frame.sessions, rooms, 'rooms') : null;
  }, [isVertical, flat, items, rooms]);
  // A drag moves a card within its own group only: the hook sees just that group's cards (set on press).
  const [dragGroup, setDragGroup] = useState<string[] | null>(null);
  const ids = useMemo(() => (groups && dragGroup ? dragGroup : pinnedIds), [groups, dragGroup, pinnedIds]);
  const commit = useCallback((next: string[]) => {
    // Grouped: `next` is one group's new order; every other pinned card keeps its place.
    const all = groups && dragGroup ? mergeGroupOrder(groupedOrder(groups), dragGroup, next) : next;
    useSessionStore.getState().setPinnedOrder(all);
  }, [groups, dragGroup]);
  const { register, draggingId, shifts, onPointerDown } = useFrameReorder(ids, commit);
  const press = (e: React.PointerEvent, id: string) => {
    if (groups) setDragGroup(groupIdsOf(groups, id));
    onPointerDown(e, id, { card: true });
  };
  return { groups, register, draggingId, shifts, press, on: isVertical && !searching && !filtered && pinnedIds.length > 1 };
}

export function useRailDrag(options: Options) {
  return { rooms: useRoomDrag(options.items), projects: useProjectDrag(options.items), pinned: usePinnedDrag(options) };
}
export type RailDrag = ReturnType<typeof useRailDrag>;
