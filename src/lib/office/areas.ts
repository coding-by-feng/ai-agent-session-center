/**
 * The two areas in the middle of the office: Central, where the sessions that steer the others stand on plinths, and
 * Working, where whoever is busy or waits for the person sits, a block of desks per project. Pure sizes and places,
 * from each area's own middle.
 */
/** Width and depth one desk takes, with room to walk. */
export const DESK_W = 1.95;
export const DESK_D = 1.85;
export const PAD = 0.3;
/** From the back wall to the first row of tables: the chair stands behind the table. */
export const FIRST_ROW = 1.12;
/** Floor at the front edge of a room, where its name is painted. */
export const NAME_STRIP = 0.55;

/** The main central in the middle and two rings round it. */
const RINGS = [{ holds: 6, radius: 1.75 }, { holds: 12, radius: 3.15 }] as const;
export const MAX_PODIUMS = 1 + RINGS[0].holds + RINGS[1].holds;
const PLINTH_ROOM = 0.75;
const MAIN_ROOM = 1.6;

export interface Podium { id: string; x: number; z: number; main: boolean }

/** How far Central reaches from its middle for so many centrals. */
export const centralReach = (n: number): number => (n <= 1 ? MAIN_ROOM : n <= 1 + RINGS[0].holds ? RINGS[0].radius + PLINTH_ROOM : RINGS[1].radius + PLINTH_ROOM);

/**
 * Fixed places round the main one, in degrees from the corner nearest the camera, best first: beside it, then behind, then in
 * front, and none straight before or behind it. A central that comes or goes moves nobody but those after it.
 */
const SLOTS = [[96, 264, 152, 208, 40, 320], [105, 255, 75, 285, 135, 225, 165, 195, 45, 315, 15, 345]] as const;
const onRing = (ids: readonly string[], r: 0 | 1): Podium[] => ids.map((id, i) => {
  const angle = Math.PI / 4 + (SLOTS[r][i] * Math.PI) / 180;
  return { id, main: false, x: Math.sin(angle) * RINGS[r].radius, z: Math.cos(angle) * RINGS[r].radius };
});

/** The first of these is the main one. */
export function podiums(ids: readonly string[]): Podium[] {
  const inner = 1 + RINGS[0].holds;
  return [
    ...ids.slice(0, 1).map((id) => ({ id, main: true, x: 0, z: 0 })),
    ...onRing(ids.slice(1, inner), 0),
    ...onRing(ids.slice(inner, MAX_PODIUMS), 1),
  ];
}

export interface Block { id: string; name: string; ids: readonly string[] }
export interface PlacedBlock extends Block { /** Its left edge, in desks from the area's left. */ col: number; row: number; cols: number }

/** Blocks side by side, a new row when one no longer fits; a block wider than the area takes rows of its own. */
export function packBlocks(blocks: readonly Block[], cols: number): { placed: PlacedBlock[]; rows: number } {
  let col = 0;
  let row = 0;
  let rows = 0;
  const placed = blocks.filter((b) => b.ids.length > 0).map((block) => {
    const width = Math.min(cols, block.ids.length);
    if (col > 0 && col + width > cols) { col = 0; row = rows; }
    const spot = { ...block, col, row, cols: width };
    rows = Math.max(rows, row + Math.ceil(block.ids.length / width));
    col += width;
    if (block.ids.length > cols) { col = 0; row = rows; }
    return spot;
  });
  return { placed, rows };
}

/** One row of the Working area: the desks and, in front of them, their projects' names. */
export const BLOCK_ROW = DESK_D + 0.5;

/** The desks Working is built for, from everyone in the office, so it does not change size with every turn that starts. */
export const workingShape = (everyone: number): { cols: number; rows: number } =>
  ({ cols: Math.min(7, Math.max(3, Math.ceil(Math.sqrt(everyone)))), rows: everyone > 12 ? 2 : 1 });
