/**
 * @module sessionStrip
 * What the session strip lists and in what order: the frames (PINNED, ACTIVE NOW,
 * rooms, projects) and the loose cards between them, for each of the three views
 * (Rooms / Projects / Recent activity). Pure; the store-reading half is
 * hooks/useSessionStrip.ts.
 *
 * One function for the desktop strip (SessionSwitcher) and the phone's session
 * drawer (AASC-18), so a session sits in the same frame, in the same place, on
 * both, and the phone's swipe walks the list the drawer shows.
 */
import { groupSessionsByProject, orderProjectGroups, type ProjectGroup } from '@/lib/projectGroups';
import { ROOM_COLOR_PALETTE, roomColor } from '@/lib/roomColor';
import { roomsInListOrder } from '@/lib/roomOrder';
import { childRoomsOf, subtreeSessionIds, topLevelRooms } from '@/lib/roomTree';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import type { Room } from '@/stores/roomStore';
import type { SessionSortMode } from '@/stores/uiStore';
import type { Session } from '@/types';

export type StripItem =
  | { type: 'session'; session: Session }
  // `sub`: a sub-room's frame (Dec 14 2026), drawn right after its parent's and indented; it takes no part in room
  // reordering (it follows its parent). `subtreeCount`: a parent's sessions plus its sub-rooms' (what its header counts).
  | { type: 'room'; room: Room; sessions: Session[]; color: string; sub?: boolean; subtreeCount?: number; depth?: number }
  // The built-in ACTIVE NOW frame. Not a Room: nothing stores it, and it is not
  // part of room reordering (only type 'room' is).
  | { type: 'recent'; sessions: Session[] }
  // The built-in FINISHED frame (Jan 2 2027, finishedRoom.ts): finished and not
  // opened since. Not a Room either, for the same reasons as ACTIVE NOW.
  | { type: 'finished'; sessions: Session[] }
  // The built-in PINNED frame: every pinned session, worked out from the pin
  // flag. Not a Room either, for the same reasons as ACTIVE NOW.
  | { type: 'pinned'; sessions: Session[] }
  // The built-in CENTRAL frame: every central session (server/mcp), worked out
  // from the card's `central` marker. Not a Room either, for ACTIVE NOW's reasons.
  | { type: 'central'; sessions: Session[] }
  // One project's frame (Projects view). Worked out from the sessions' paths,
  // so, like ACTIVE NOW, it is not a Room and takes no part in room reordering.
  | { type: 'project'; group: ProjectGroup; color: string };

/**
 * The room filter: only sessions in one of the selected rooms. An empty
 * selection shows everything.
 */
export function filterByRooms(
  sorted: Session[],
  selectedRoomIds: ReadonlySet<string>,
  rooms: readonly Room[],
): Session[] {
  if (selectedRoomIds.size === 0) return sorted;
  const allowedIds = new Set<string>();
  // Picking a parent room shows its sub-rooms' sessions too (Dec 14 2026).
  for (const roomId of selectedRoomIds) subtreeSessionIds(rooms, roomId).forEach((id) => allowedIds.add(id));
  return sorted.filter((s) => allowedIds.has(s.sessionId));
}

/** Document event the `searchSessions` shortcut fires: SessionSwitcher focuses its search box. */
export const SESSION_SEARCH_FOCUS_EVENT = 'sessionStrip:focusSearch';

/** What the strip search reads beside the session itself. */
export interface StripSearchContext {
  /** The number the session's card carries (useSessionStrip's index map). */
  numberOf: (sessionId: string) => number | undefined;
  /** The session's client-side label (labelStore), if any. */
  labelOf: (sessionId: string) => string | undefined;
}

const CARD_NUMBER_RE = /^(#)?(\d+)$/;

/**
 * The strip search box: sessions whose name, project, path, remark or label
 * holds every typed word (ignoring case), in their strip order. `#12` is card
 * number 12 exactly; a bare `12` is that card or any text holding "12". An
 * empty query returns `sorted` itself, so a memo downstream does not rerun.
 */
export function filterBySearch(sorted: Session[], query: string, ctx: StripSearchContext): Session[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return sorted;
  return sorted.filter((session) => {
    const haystack = [
      sessionDisplayTitle(session),
      session.projectName,
      session.projectPath,
      session.remark,
      ctx.labelOf(session.sessionId),
    ].filter(Boolean).join('\n').toLowerCase();
    const number = ctx.numberOf(session.sessionId);
    return words.every((word) => {
      const asNumber = CARD_NUMBER_RE.exec(word);
      if (asNumber && number === Number(asNumber[2])) return true;
      if (asNumber?.[1]) return false;
      return haystack.includes(word);
    });
  });
}

export interface StripItemsInput {
  /** What the room filter lets through, in strip order. */
  filtered: Session[];
  /** Every listed session in strip order: project colours are handed out among all of them. */
  all: Session[];
  rooms: readonly Room[];
  mode: SessionSortMode;
  /** The ACTIVE NOW frame's ids in order (Rooms and Projects views; empty for none). */
  recentIds: readonly string[];
  /** The FINISHED frame's ids in order (Rooms and Projects views; none draws no frame). */
  finishedIds?: readonly string[];
  /** Rooms view: list this sub-room though it has no session (under a parent that shows). The desktop strip asks for
   *  it unless a search or the room filter hides it (Dec 15 2026); the phone lists every empty room itself. */
  showEmptySubRoom?: (sub: Room) => boolean;
  /** Draw the PINNED frame (Rooms and Projects views). The desktop strip's
   *  toggle; the phone's list draws it By room only. */
  showPinned?: boolean;
  /** Draw the CENTRAL frame (Rooms view only). The desktop strip and the phone's
   *  list (By room) both draw it. */
  showCentral?: boolean;
  /** Draw CENTRAL even with no central in it: its built-in seats have a Start there. */
  keepCentral?: boolean;
  /** The central that holds the global seat: first in CENTRAL. */
  globalSeatId?: string;
  /** Draw ACTIVE NOW even when it lists nothing: sessions are put down from it today and its header puts them back
   *  (Nov 23 2026). */
  keepRecent?: boolean;
  /** Projects view: the frames' saved order by key (uiStore `projectOrder`); unmoved ones follow alphabetically. */
  projectOrder?: readonly string[];
}

/**
 * The PINNED, ACTIVE NOW and FINISHED frames, for the Rooms and Projects views. PINNED is in
 * strip order (the cards' numbers). Each session in them also stays in its own
 * room or project frame below, and all take from `filtered`, so the room filter
 * narrows them too.
 */
function builtinFrames(
  filtered: Session[], recentIds: readonly string[], showPinned: boolean, keepRecent: boolean, finishedIds: readonly string[],
): StripItem[] {
  const frames: StripItem[] = [];
  const shown = new Map(filtered.map((s) => [s.sessionId, s]));
  const pick = (ids: readonly string[]) => ids.flatMap((id) => shown.get(id) ?? []);
  if (showPinned) {
    const pinned = filtered.filter((s) => s.pinned);
    if (pinned.length > 0) frames.push({ type: 'pinned', sessions: pinned });
  }
  const recent = pick(recentIds);
  if (recent.length > 0 || keepRecent) frames.push({ type: 'recent', sessions: recent });
  const finished = pick(finishedIds);
  if (finished.length > 0) frames.push({ type: 'finished', sessions: finished });
  return frames;
}

/** The card of a central: of several with its id, one with a terminal and not ended, then the newest. */
export function centralCard(sessions: Iterable<Session>, centralId: string): Session | undefined {
  const live = (s: Session): number => (s.status !== 'ended' ? 2 : 0) + (s.terminalId ? 1 : 0);
  let best: Session | undefined;
  for (const s of sessions) {
    if (s.central?.centralId !== centralId) continue;
    if (!best || live(s) > live(best) || (live(s) === live(best) && (s.startedAt ?? 0) > (best.startedAt ?? 0))) best = s;
  }
  return best;
}

/**
 * Group same-room sessions into a room-coloured frame. Room frames appear in
 * their list order (`listOrder`, falling back to `roomIndex`) so they don't
 * shuffle when statuses change; room-less sessions follow the frames.
 *
 * Recent activity skips grouping entirely: room frames would fight the
 * ordering, since a room can only sit in one place while its sessions belong
 * all over a recency-ranked list.
 *
 * The Projects view swaps the room frames for one frame per project directory,
 * under the same PINNED and ACTIVE NOW frames (Oct 28 2026; not CENTRAL). Rooms draw
 * no frames there, though the room filter still narrows `filtered` first. A
 * session with no project path follows the frames as a plain card, like a
 * room-less one does.
 */
export function buildStripItems({
  filtered, all, rooms, mode, recentIds, showPinned = false, showCentral = false, keepCentral = false, globalSeatId, keepRecent = false,
  projectOrder = [], showEmptySubRoom, finishedIds = [],
}: StripItemsInput): StripItem[] {
  if (mode === 'activity') {
    return filtered.map((session) => ({ type: 'session', session }));
  }

  if (mode === 'project') {
    // Colours are resolved among ALL the strip's projects, not only the ones the
    // room filter lets through: otherwise filtering recolours projects that did not change.
    const { groups, ungrouped } = groupSessionsByProject(filtered, ROOM_COLOR_PALETTE.length, all);
    return [
      ...builtinFrames(filtered, recentIds, showPinned, keepRecent, finishedIds),
      ...orderProjectGroups(groups, projectOrder).map((group): StripItem => ({ type: 'project', group, color: ROOM_COLOR_PALETTE[group.colorIndex] })),
      ...ungrouped.map((session): StripItem => ({ type: 'session', session })),
    ];
  }

  const sessionToRoom = new Map<string, Room>();
  for (const room of rooms) {
    for (const sid of room.sessionIds) sessionToRoom.set(sid, room);
  }

  const items: StripItem[] = [];

  // CENTRAL goes first: the sessions that steer the others. Like PINNED and
  // ACTIVE NOW, its sessions stay in their own rooms below and the room filter narrows it.
  if (showCentral) {
    // The global seat, then the Agenda session, then the rest in the strip's order.
    const rank = (s: Session): number =>
      s.central?.centralId === globalSeatId ? 0 : s.central?.kind === 'agenda' ? 1 : 2;
    // A card left from before a restart carries the same central: one of them stands for it.
    const centrals = filtered.filter((s) => s.central && centralCard(filtered, s.central.centralId) === s).sort((a, b) => rank(a) - rank(b));
    if (centrals.length > 0 || keepCentral) items.push({ type: 'central', sessions: centrals });
  }

  items.push(...builtinFrames(filtered, recentIds, showPinned, keepRecent, finishedIds));

  // listOrder is the LIST's own order, independent of roomIndex (the 3D scene's
  // world-space room slot; see Room.roomIndex). Falling back to roomIndex, then
  // array order, keeps existing rooms in their visible order until the user
  // first reorders one.
  // Sub-rooms (Dec 14 2026) follow their parent's frame, in their own list order, depth first (any depth, Dec 17
  // 2026; `depth` 1 for a sub-room, 2 below it…). A room shows when it or a room below it has a session to list; an
  // empty sub-room only when `showEmptySubRoom` keeps it. A sub-room with no colour of its own takes its parent's.
  const inRoom = (room: Room): Session[] => filtered.filter((s) => room.sessionIds.includes(s.sessionId));
  type Node = { room: Room; own: Session[]; count: number; children: Node[] };
  const seen = new Set<string>();
  const build = (room: Room): Node => {
    seen.add(room.id);
    const children = roomsInListOrder(childRoomsOf(rooms, room.id)).filter((c) => !seen.has(c.id)).map(build);
    const own = inRoom(room);
    return { room, own, count: own.length + children.reduce((n, c) => n + c.count, 0), children };
  };
  const emit = (node: Node, depth: number, parentColor: string): void => {
    const color = depth === 0 ? roomColor(node.room) : node.room.color ?? parentColor;
    items.push({
      type: 'room', room: node.room, sessions: node.own, color, subtreeCount: node.count,
      ...(depth > 0 ? { sub: true, depth } : {}),
    });
    for (const child of node.children) {
      if (child.count > 0 || showEmptySubRoom?.(child.room)) emit(child, depth + 1, color);
    }
  };
  for (const room of roomsInListOrder(topLevelRooms(rooms))) {
    const node = build(room);
    if (node.count > 0) emit(node, 0, '');
  }

  for (const session of filtered) {
    if (sessionToRoom.has(session.sessionId)) continue;
    items.push({ type: 'session', session });
  }

  return items;
}

/**
 * The sessions in the order the list shows them, each once: the order the
 * phone's swipe walks. CENTRAL, PINNED, ACTIVE NOW and FINISHED are skipped (their sessions are listed
 * again in their own rooms, which is where they stay put); a folded frame still counts, since
 * folding hides cards, not sessions.
 */
export function stripSessionOrder(items: readonly StripItem[]): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  const add = (s: Session) => {
    if (seen.has(s.sessionId)) return;
    seen.add(s.sessionId);
    order.push(s.sessionId);
  };
  for (const item of items) {
    if (item.type === 'recent' || item.type === 'finished' || item.type === 'pinned' || item.type === 'central') continue;
    if (item.type === 'session') add(item.session);
    else if (item.type === 'room') item.sessions.forEach(add);
    else item.group.sessions.forEach(add);
  }
  return order;
}

/**
 * The session one step from `currentId` in `order` (+1 next, -1 previous), or
 * null at either end: the list does not wrap, so a swipe past the last session
 * stops rather than jumping back to the first. A current session that is not in
 * the list (filtered out) steps onto the list's first or last.
 */
export function neighbourSession(order: readonly string[], currentId: string, step: 1 | -1): string | null {
  if (order.length === 0) return null;
  const at = order.indexOf(currentId);
  if (at === -1) return step === 1 ? order[0] : order[order.length - 1];
  return order[at + step] ?? null;
}
