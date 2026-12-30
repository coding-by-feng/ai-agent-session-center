/**
 * Where everything stands in the 3D office. Centrals and whoever is working get the middle; the rooms fill rows behind and
 * in front of them, the fullest at the back, and rooms without a session share a thin strip at the front. A room keeps
 * the size all its sessions need while some of them work in the middle, so its walls stay where they are. A sub-room is
 * a block of rows inside its parent, set off by a low divider. A room with a purpose is wider by a strip for its furniture,
 * so no desk ever makes way for it. Pure: the same input always gives the same office.
 *
 * World units; x runs right and z towards the front. A desk's own origin is the middle of its table.
 */
import type { RoomPurpose } from '@/lib/roomPurpose';
import { BLOCK_ROW, DESK_D, DESK_W, FIRST_ROW, MAX_PODIUMS, NAME_STRIP, PAD, centralReach, packBlocks, podiums, workingShape, type Block, type Podium } from './areas';

export const MAX_DESKS = 100;
/** Extra depth in front of a sub-room's rows: its divider and its name. */
const DIVIDER_STRIP = 0.5;
const MIN_ROOM = 2.5;
/** The corner at the front with the style's own decoration. */
export const GARDEN_SIZE = 4.2;
const EMPTY_DEPTH = 1.1;
/** The strip along the left wall of a room with a purpose, for its furniture. */
export const NOOK_W = 1.05;
const CORRIDOR = 0.44;
/** How much wider than its widest row an office may get to end up more square. */
const WIDTH_STEPS = 32;
const WIDTH_STEP = 0.5;

export const CENTRAL_ID = '__central__';
export const WORKING_ID = '__working__';

export interface GroupInput { id: string; name: string; ids: readonly string[]; /** Desks it needs when everyone is home; at least the ids. */ seats?: number }
export interface RoomInput { id: string; name: string; purpose?: RoomPurpose; /** The room's own sessions first, then one group per sub-room. */ groups: readonly GroupInput[] }
export interface OfficeInput {
  rooms: readonly RoomInput[];
  /** Centrals, the main one first. None: no Central area. */
  central?: { name: string; ids: readonly string[] };
  /** Whoever is busy, by project. Absent (a call's small view): no Working area. */
  working?: { name: string; blocks: readonly Block[] };
}
export interface Box { x: number; z: number; w: number; d: number }
export type RoomKind = 'room' | 'empty' | 'central' | 'working';
export interface RoomBox extends Box { id: string; name: string; kind: RoomKind; /** Its floor colour, from the list's order, so it stays when the rooms change places. */ tone: number }
export interface DeskSpot { id: string; roomId: string; groupId: string; x: number; z: number; /** Which side the monitor stands on, so neighbours differ. */ side: 1 | -1 }
/** A low wall across a room; the sub-room behind it is in front (greater z). */
export interface Divider { id: string; roomId: string; name: string; x: number; z: number; w: number }
/** A project's name on the floor in front of its desks in Working; x is the middle. */
export interface Sign { id: string; name: string; x: number; z: number; w: number }
/** Where a room's furniture goes: the middle of its strip; `d` is how long that is. `small`: a room without a session, one piece at half size. */
export interface Nook { roomId: string; purpose: RoomPurpose; x: number; z: number; d: number; small: boolean }
/** Where the next session of a room or sub-room would sit, when there is a place left without moving anyone. */
export interface FreeDesk { groupId: string; x: number; z: number; side: 1 | -1 }
export interface OfficeLayout { rooms: RoomBox[]; desks: DeskSpot[]; dividers: Divider[]; signs: Sign[]; nooks: Nook[]; free: FreeDesk[]; podiums: Podium[]; garden: Box; half: readonly [number, number]; /** Sessions past the desk limit. */ hidden: number }

const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);
const seatsOf = (g: GroupInput): number => Math.max(g.seats ?? 0, g.ids.length);
const roomSeats = (r: RoomInput): number => sum(r.groups.map(seatsOf));
const columnsFor = (n: number): number => (n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : Math.ceil(Math.sqrt(n)));
const nookOf = (room: RoomInput): number => (room.purpose ? NOOK_W : 0);
const widthFor = (room: RoomInput): number => Math.max(MIN_ROOM, columnsFor(roomSeats(room)) * DESK_W + PAD) + nookOf(room);
/** As many desks side by side as a room of this width takes. */
const columnsIn = (w: number, seats: number): number => Math.max(1, Math.min(seats, Math.floor((w - PAD) / DESK_W + 1e-6)));

function depthFor(room: RoomInput, w: number): number {
  const cols = columnsIn(w - nookOf(room), roomSeats(room));
  const rows = Math.max(1, sum(room.groups.map((g) => Math.ceil(seatsOf(g) / cols))));
  return Math.max(MIN_ROOM, rows * DESK_D + PAD + NAME_STRIP + (room.groups.length - 1) * DIVIDER_STRIP);
}

/** Cuts the lists to the desk limit, whoever is working first. */
function withinLimit(input: OfficeInput): { input: OfficeInput; hidden: number } {
  let left = MAX_DESKS;
  let hidden = 0;
  const cut = (ids: readonly string[]): readonly string[] => {
    const kept = ids.slice(0, left);
    left -= kept.length;
    hidden += ids.length - kept.length;
    return kept;
  };
  const working = input.working && { ...input.working, blocks: input.working.blocks.map((b) => ({ ...b, ids: cut(b.ids) })) };
  const rooms = input.rooms.map((room) => ({
    ...room,
    groups: room.groups.map((g) => {
      const ids = cut(g.ids);
      return { ...g, ids, seats: Math.min(MAX_DESKS, seatsOf(g) - (g.ids.length - ids.length)) };
    }),
  }));
  hidden += Math.max(0, (input.central?.ids.length ?? 0) - MAX_PODIUMS);
  return { input: { ...input, rooms, working }, hidden };
}

function furnish(room: RoomInput, box: Box): { desks: DeskSpot[]; dividers: Divider[]; nooks: Nook[]; free: FreeDesk[] } {
  const nook = nookOf(room);
  const cols = columnsIn(box.w - nook, roomSeats(room));
  const step = Math.min((box.w - nook) / cols, DESK_W * 1.25);
  const left = box.x + nook / 2 - (step * cols) / 2;
  let top = box.z - box.d / 2 + PAD;
  const desks: DeskSpot[] = [];
  const dividers: Divider[] = [];
  const free: FreeDesk[] = [];
  room.groups.forEach((group, g) => {
    if (g > 0) {
      dividers.push({ id: group.id, roomId: room.id, name: group.name, x: box.x, z: top + 0.12, w: box.w });
      top += DIVIDER_STRIP;
    }
    const seat = (i: number) => ({ groupId: group.id, x: left + step * ((i % cols) + 0.5), z: top + FIRST_ROW + Math.floor(i / cols) * DESK_D, side: (i % cols) % 2 ? 1 as const : -1 as const });
    group.ids.forEach((id, i) => desks.push({ id, roomId: room.id, ...seat(i) }));
    const rows = Math.ceil(seatsOf(group) / cols);
    if (group.ids.length < rows * cols) free.push(seat(group.ids.length));
    top += rows * DESK_D;
  });
  // As far as the first sub-room, whose name stands on the floor there.
  const [back, front] = [box.z - box.d / 2 + PAD / 2, dividers[0] ? dividers[0].z - 0.12 : box.z + box.d / 2 - NAME_STRIP];
  const nooks = room.purpose ? [{ roomId: room.id, purpose: room.purpose, x: box.x - box.w / 2 + PAD / 2 + NOOK_W / 2, z: (back + front) / 2, d: front - back, small: false }] : [];
  return { desks, dividers, nooks, free };
}

/** A room in the front strip is too shallow for a strip of its own: one small piece at its right end, behind the name. */
const smallNook = (room: RoomInput, box: Box): Nook[] =>
  (room.purpose ? [{ roomId: room.id, purpose: room.purpose, x: box.x + box.w / 2 - 0.55, z: box.z - 0.16, d: 0.7, small: true }] : []);

/** One thing in a row: it says how deep it has to be for the width it gets. */
interface Item { id: string; name: string; kind: RoomKind | 'garden'; w: number; depth: (w: number) => number; fixed?: boolean }
interface Row { items: { item: Item; w: number }[]; d: number }

const rowWidth = (items: readonly Item[]): number => sum(items.map((i) => i.w)) + CORRIDOR * (items.length - 1);

/** Spreads a row over the whole width; the garden keeps its size. */
function stretch(items: readonly Item[], width: number): Row {
  const extra = width - rowWidth(items);
  const free = sum(items.filter((i) => !i.fixed).map((i) => i.w));
  const sized = items.map((item) => ({ item, w: free === 0 ? item.w + extra / items.length : item.fixed ? item.w : item.w * (1 + extra / free) }));
  return { items: sized, d: Math.max(...sized.map(({ item, w }) => item.depth(w))) };
}

function shelves(items: readonly Item[], width: number): Item[][] {
  const rows: Item[][] = [];
  for (const item of items) {
    const last = rows.at(-1);
    if (last && rowWidth([...last, item]) <= width + 1e-6) last.push(item);
    else rows.push([item]);
  }
  return rows;
}

/** How many rows go behind the middle, so that it is as near the middle as they allow; the garden's row stays in front. */
function rowsBehind(rows: readonly Row[]): number {
  const uneven = (n: number) => Math.abs(sum(rows.slice(0, n).map((r) => r.d)) - sum(rows.slice(n).map((r) => r.d)));
  return rows.slice(1).reduce((best, _row, i) => (uneven(i + 1) < uneven(best) ? i + 1 : best), 0);
}

export function officeLayout(given: OfficeInput): OfficeLayout {
  const { input, hidden } = withinLimit(given);
  const used = input.rooms.filter((r) => roomSeats(r) > 0);
  const empty = input.rooms.filter((r) => roomSeats(r) === 0);
  const centrals = input.central?.ids ?? [];
  const packed = input.working && (() => {
    const shape = workingShape(sum(used.map(roomSeats)));
    const { placed, rows } = packBlocks(input.working.blocks, shape.cols);
    return { placed, cols: shape.cols, rows: Math.max(rows, shape.rows) };
  })();
  const reach = centralReach(centrals.length) * 2;
  const middle: Item[] = [
    ...(input.central && centrals.length > 0 ? [{ id: CENTRAL_ID, name: input.central.name, kind: 'central' as const, w: reach, depth: () => reach + NAME_STRIP }] : []),
    ...(input.working && packed ? [{ id: WORKING_ID, name: input.working.name, kind: 'working' as const, w: packed.cols * DESK_W + PAD, depth: () => packed.rows * BLOCK_ROW + PAD + NAME_STRIP }] : []),
  ];
  const garden: Item = { id: '', name: '', kind: 'garden', w: GARDEN_SIZE, depth: () => GARDEN_SIZE, fixed: true };
  const items: Item[] = [
    ...used.map((r, i) => ({ r, i })).sort((a, b) => roomSeats(b.r) - roomSeats(a.r) || a.i - b.i)
      .map(({ r }) => ({ id: r.id, name: r.name, kind: 'room' as const, w: widthFor(r), depth: (w: number) => depthFor(r, w) })),
    garden,
  ];
  const strip: Item[] = empty.map((r) => ({ id: r.id, name: r.name, kind: 'empty', w: MIN_ROOM, depth: () => EMPTY_DEPTH }));

  const plan = (width: number): Row[] => {
    const rows = shelves(items, width).map((row) => stretch(row, width));
    const behind = rowsBehind(rows);
    return [...rows.slice(0, behind), ...(middle.length > 0 ? [stretch(middle, width)] : []), ...rows.slice(behind), ...shelves(strip, width).map((row) => stretch(row, width))];
  };
  const depthOf = (rows: readonly Row[]): number => sum(rows.map((r) => r.d)) + CORRIDOR * (rows.length - 1);
  const least = Math.max(middle.length > 0 ? rowWidth(middle) : 0, ...items.map((i) => i.w));
  // Seen from a corner, an office takes as much of the window as its width and depth together.
  const width = Array.from({ length: WIDTH_STEPS }, (_, i) => least + i * WIDTH_STEP).reduce((best, w) => (w + depthOf(plan(w)) < best + depthOf(plan(best)) - 1e-6 ? w : best));
  const rows = plan(width);
  const half = [width / 2, depthOf(rows) / 2] as const;

  const boxes: { item: Item; box: Box }[] = [];
  let z = -half[1];
  for (const row of rows) {
    let x = -half[0];
    for (const { item, w } of row.items) {
      boxes.push({ item, box: { x: x + w / 2, z: z + row.d / 2, w, d: row.d } });
      x += w + CORRIDOR;
    }
    z += row.d + CORRIDOR;
  }
  const boxOf = (kind: Item['kind']): Box | undefined => boxes.find((b) => b.item.kind === kind)?.box;
  const byId = new Map(input.rooms.map((r) => [r.id, r]));
  const tones = new Map(input.rooms.map((r, i) => [r.id, i + 1]));
  const furniture = boxes.flatMap(({ item, box }) => (item.kind === 'room' ? [furnish(byId.get(item.id)!, box)] : []));
  const centre = boxOf('central');
  const bench = boxOf('working');
  const { desks, signs } = bench && packed ? seatWorking(packed.placed, packed.cols, bench) : { desks: [], signs: [] };
  return {
    rooms: boxes.flatMap(({ item, box }) => (item.kind === 'garden' ? [] : [{ id: item.id, name: item.name, kind: item.kind, tone: tones.get(item.id) ?? 0, ...box }])),
    desks: [...desks, ...furniture.flatMap((f) => f.desks)],
    dividers: furniture.flatMap((f) => f.dividers),
    nooks: [...furniture.flatMap((f) => f.nooks), ...boxes.flatMap(({ item, box }) => (item.kind === 'empty' ? smallNook(byId.get(item.id)!, box) : []))],
    free: furniture.flatMap((f) => f.free),
    signs,
    podiums: centre ? podiums(centrals).map((p) => ({ ...p, x: centre.x + p.x, z: centre.z - NAME_STRIP / 2 + p.z })) : [],
    garden: boxOf('garden')!,
    half,
    hidden,
  };
}

function seatWorking(blocks: ReturnType<typeof packBlocks>['placed'], cols: number, box: Box): { desks: DeskSpot[]; signs: Sign[] } {
  const step = Math.min((box.w - PAD) / cols, DESK_W * 1.25);
  const left = box.x - (step * cols) / 2;
  const top = box.z - box.d / 2 + PAD;
  const desks = blocks.flatMap((b) => b.ids.map((id, i): DeskSpot => {
    const col = b.col + (i % b.cols);
    return { id, roomId: WORKING_ID, groupId: b.id, x: left + step * (col + 0.5), z: top + FIRST_ROW + (b.row + Math.floor(i / b.cols)) * BLOCK_ROW, side: col % 2 ? 1 : -1 };
  }));
  const signs = blocks.map((b): Sign => {
    const lastRow = b.row + Math.ceil(b.ids.length / b.cols) - 1;
    return { id: b.id, name: b.name, x: left + step * (b.col + b.cols / 2), z: top + FIRST_ROW + lastRow * BLOCK_ROW + 0.86, w: step * b.cols };
  });
  return { desks, signs };
}
