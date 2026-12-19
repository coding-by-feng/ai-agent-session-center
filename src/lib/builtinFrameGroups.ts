/**
 * builtinFrameGroups — the PINNED and RECENT frames grouped by room (Dec 19 2026).
 *
 * Both frames list second copies of sessions that also sit in their own room frames. In the left rail they now show
 * those copies under their room, with sub-rooms nested one level, and "Ungrouped" last, so a card no longer needs
 * its own room path line. Two levels at most: a deeper sub-room's cards join their level-1 ancestor's group, which
 * keeps the 213px rail readable.
 *
 * - `order: 'rooms'` (PINNED): groups follow the room list (the same order as the room frames below them).
 * - `order: 'first'` (RECENT): groups follow their first card in the frame's own order, so the room with the newest
 *   session stays on top.
 * Cards keep the frame's order inside each group. Pure: no store, no React.
 */
import { ancestorsOf, type TreeRoom } from './roomTree';
import { roomColor } from './roomColor';

export interface GroupRoom extends TreeRoom {
  name?: string;
  color?: string;
  roomIndex?: number;
}

export interface FrameCardGroup<S, R> {
  /** Stable key: the room id, or "ungrouped". */
  key: string;
  /** null for Ungrouped. */
  room: R | null;
  /** 0 a top-level room (or Ungrouped), 1 a sub-room. */
  depth: 0 | 1;
  label: string;
  color: string | null;
  sessions: S[];
}

export const UNGROUPED_KEY = 'ungrouped';

const nameOf = (r: GroupRoom) => (typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Unnamed room');

/**
 * Group `sessions` (already in the frame's order) by room. `rooms` is the room list in list order. Returns rows to
 * draw in order: each top-level room (with its own cards), then its sub-rooms, then Ungrouped. A top-level room
 * holding no card itself still gets a row when a sub-room under it does, so the nesting reads.
 */
export function groupByRoom<S extends { sessionId: string }, R extends GroupRoom>(
  sessions: readonly S[], rooms: readonly R[], order: 'rooms' | 'first',
): FrameCardGroup<S, R>[] {
  const roomOf = new Map<string, R>();
  for (const room of rooms) for (const id of Array.isArray(room.sessionIds) ? room.sessionIds : []) if (!roomOf.has(id)) roomOf.set(id, room);

  interface Top { room: R; own: S[]; children: Map<string, { room: R; sessions: S[] }>; childOrder: string[] }
  const tops = new Map<string, Top>();
  const topOrder: string[] = [];
  const ungrouped: S[] = [];

  for (const s of sessions) {
    const room = roomOf.get(s.sessionId);
    if (!room) { ungrouped.push(s); continue; }
    const chain = [...ancestorsOf(rooms, room).reverse(), room];
    const top = chain[0];
    let entry = tops.get(top.id);
    if (!entry) {
      entry = { room: top, own: [], children: new Map(), childOrder: [] };
      tops.set(top.id, entry);
      topOrder.push(top.id);
    }
    if (chain.length === 1) { entry.own.push(s); continue; }
    const child = chain[1];
    let c = entry.children.get(child.id);
    if (!c) {
      c = { room: child, sessions: [] };
      entry.children.set(child.id, c);
      entry.childOrder.push(child.id);
    }
    c.sessions.push(s);
  }

  const listRank = new Map(rooms.map((r, i) => [r.id, i]));
  const byList = (a: string, b: string) => (listRank.get(a) ?? 0) - (listRank.get(b) ?? 0);
  const orderedTops = order === 'rooms' ? [...topOrder].sort(byList) : topOrder;

  const out: FrameCardGroup<S, R>[] = [];
  for (const topId of orderedTops) {
    const t = tops.get(topId)!;
    const color = roomColor(t.room);
    out.push({ key: t.room.id, room: t.room, depth: 0, label: nameOf(t.room), color, sessions: t.own });
    const kids = order === 'rooms' ? [...t.childOrder].sort(byList) : t.childOrder;
    for (const kid of kids) {
      const c = t.children.get(kid)!;
      out.push({ key: c.room.id, room: c.room, depth: 1, label: nameOf(c.room), color: c.room.color ?? color, sessions: c.sessions });
    }
  }
  if (ungrouped.length > 0) out.push({ key: UNGROUPED_KEY, room: null, depth: 0, label: 'Ungrouped', color: null, sessions: ungrouped });
  return out;
}

/** The cards in the order the groups draw them. */
export function groupedOrder<S extends { sessionId: string }>(groups: readonly FrameCardGroup<S, unknown>[]): string[] {
  return groups.flatMap((g) => g.sessions.map((s) => s.sessionId));
}

/** The group a card is drawn in. */
export function groupIdsOf(groups: readonly FrameCardGroup<{ sessionId: string }, unknown>[], sessionId: string): string[] {
  const g = groups.find((x) => x.sessions.some((s) => s.sessionId === sessionId));
  return g ? g.sessions.map((s) => s.sessionId) : [];
}

/** A new order for one group's cards, put back into the whole list: every other card keeps its place. */
export function mergeGroupOrder(allIds: readonly string[], groupIds: readonly string[], nextGroupIds: readonly string[]): string[] {
  const inGroup = new Set(groupIds);
  let i = 0;
  return allIds.map((id) => (inGroup.has(id) ? nextGroupIds[i++] ?? id : id));
}

/** A group row as drawn: whether it is folded, and how many cards it holds (a room counts its sub-rooms' too). */
export interface FoldedGroup<S, R> extends FrameCardGroup<S, R> {
  folded: boolean;
  total: number;
}

/**
 * The rows to draw once folds apply (Dec 19 2026). A folded row keeps its label and count but draws no cards; a
 * folded room also hides its sub-rooms' rows. `isFolded` gets the row's key.
 */
export function foldGroups<S, R>(groups: readonly FrameCardGroup<S, R>[], isFolded: (key: string) => boolean): FoldedGroup<S, R>[] {
  const out: FoldedGroup<S, R>[] = [];
  let parent: FoldedGroup<S, R> | null = null;
  for (const g of groups) {
    if (g.depth === 1 && parent) {
      parent.total += g.sessions.length;
      if (parent.folded) continue;
      out.push({ ...g, folded: isFolded(g.key), total: g.sessions.length });
      continue;
    }
    parent = { ...g, folded: isFolded(g.key), total: g.sessions.length };
    out.push(parent);
  }
  return out;
}
