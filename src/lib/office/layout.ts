/**
 * Where everything stands in the 3D office: one desk per session, up to `MAX_DESKS`, and none left empty. Rooms take the
 * size their sessions need and fill a grid whose front corner is the court with the central robot. A sub-room is a
 * block of rows inside its parent, set off by a low divider. Pure: the same input always gives the same office.
 *
 * World units; x runs right and z towards the front. A desk's own origin is the middle of its table.
 */
export const MAX_DESKS = 100;
/** Width and depth one desk takes, with room to walk. */
const DESK_W = 1.95;
const DESK_D = 1.85;
const PAD = 0.3;
/** Floor at the front edge of a room, where its name is painted. */
const NAME_STRIP = 0.55;
/** Extra depth in front of a sub-room's rows: its divider and its name. */
const DIVIDER_STRIP = 0.5;
/** From the back wall to the first row of tables: the chair stands behind the table. */
const FIRST_ROW = 1.12;
const MIN_ROOM = 2.5;
export const COURT_SIZE = 4.2;
const CORRIDOR = 0.44;

export interface GroupInput { id: string; name: string; ids: readonly string[] }
export interface RoomInput { id: string; name: string; /** The room's own sessions first, then one group per sub-room. */ groups: readonly GroupInput[] }
export interface Box { x: number; z: number; w: number; d: number }
export interface RoomBox extends Box { id: string; name: string }
export interface DeskSpot { id: string; roomId: string; groupId: string; x: number; z: number; /** Which side the monitor stands on, so neighbours differ. */ side: 1 | -1 }
/** A low wall across a room; the sub-room behind it is in front (greater z). */
export interface Divider { id: string; roomId: string; name: string; x: number; z: number; w: number }
export interface OfficeLayout { rooms: RoomBox[]; desks: DeskSpot[]; dividers: Divider[]; court: Box; half: readonly [number, number]; /** Sessions past the desk limit. */ hidden: number }

const columnsFor = (n: number): number => (n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : Math.ceil(Math.sqrt(n)));
const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);

/** The size a room wants for these group sizes (the first is the room's own sessions). */
export function roomSize(groups: readonly number[]): readonly [number, number] {
  const cols = columnsFor(sum(groups));
  const rows = Math.max(1, sum(groups.map((n) => Math.ceil(n / cols))));
  const dividers = groups.length - 1;
  return [Math.max(MIN_ROOM, cols * DESK_W + PAD), Math.max(MIN_ROOM, rows * DESK_D + PAD + NAME_STRIP + dividers * DIVIDER_STRIP)];
}

/** Cuts the list to the desk limit, in order. */
function withinLimit(rooms: readonly RoomInput[]): { rooms: RoomInput[]; hidden: number } {
  let left = MAX_DESKS;
  let hidden = 0;
  const cut = rooms.map((room) => ({
    ...room,
    groups: room.groups.map((group) => {
      const ids = group.ids.slice(0, left);
      left -= ids.length;
      hidden += group.ids.length - ids.length;
      return { ...group, ids };
    }),
  }));
  return { rooms: cut, hidden };
}

function furnish(room: RoomInput, box: Box): { desks: DeskSpot[]; dividers: Divider[] } {
  const cols = columnsFor(sum(room.groups.map((g) => g.ids.length)));
  const step = Math.min(box.w / cols, DESK_W * 1.25);
  const left = box.x - (step * cols) / 2;
  let top = box.z - box.d / 2 + PAD;
  const desks: DeskSpot[] = [];
  const dividers: Divider[] = [];
  room.groups.forEach((group, g) => {
    if (g > 0) {
      dividers.push({ id: group.id, roomId: room.id, name: group.name, x: box.x, z: top + 0.12, w: box.w });
      top += DIVIDER_STRIP;
    }
    group.ids.forEach((id, i) => {
      const col = i % cols;
      desks.push({ id, roomId: room.id, groupId: group.id, x: left + step * (col + 0.5), z: top + FIRST_ROW + Math.floor(i / cols) * DESK_D, side: col % 2 ? 1 : -1 });
    });
    top += Math.ceil(group.ids.length / cols) * DESK_D;
  });
  return { desks, dividers };
}

export function officeLayout(input: readonly RoomInput[]): OfficeLayout {
  const { rooms: list, hidden } = withinLimit(input);
  const cols = Math.max(2, Math.ceil(Math.sqrt(list.length + 1)));
  const rows = Math.max(2, Math.ceil((list.length + 1) / cols));
  const cellOf = (i: number) => ({ col: i % cols, row: Math.floor(i / cols) });
  const sizes = list.map((r) => roomSize(r.groups.map((g) => g.ids.length)));
  const widths = Array.from({ length: cols }, (_, c) =>
    Math.max(c === cols - 1 ? COURT_SIZE : MIN_ROOM, ...sizes.filter((_s, i) => cellOf(i).col === c).map((s) => s[0])));
  const depths = Array.from({ length: rows }, (_, r) =>
    Math.max(r === rows - 1 ? COURT_SIZE : MIN_ROOM, ...sizes.filter((_s, i) => cellOf(i).row === r).map((s) => s[1])));
  const half = [(sum(widths) + CORRIDOR * (cols - 1)) / 2, (sum(depths) + CORRIDOR * (rows - 1)) / 2] as const;
  const boxOf = (col: number, row: number): Box => ({
    x: -half[0] + sum(widths.slice(0, col)) + CORRIDOR * col + widths[col] / 2,
    z: -half[1] + sum(depths.slice(0, row)) + CORRIDOR * row + depths[row] / 2,
    w: widths[col],
    d: depths[row],
  });
  // The last cell is the court, and there is always one: rows and columns are counted for one more than the rooms.
  const rooms = list.map((r, i) => ({ id: r.id, name: r.name, ...boxOf(cellOf(i).col, cellOf(i).row) }));
  const furniture = list.map((r, i) => furnish(r, rooms[i]));
  return {
    rooms,
    desks: furniture.flatMap((f) => f.desks),
    dividers: furniture.flatMap((f) => f.dividers),
    court: boxOf(cols - 1, rows - 1),
    half,
    hidden,
  };
}
