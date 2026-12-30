/** The office itself: floors, walls, the furniture of rooms with a purpose, Central with its plinths, and the garden. Rebuilt when a room changes size. */
import * as THREE from 'three';
import type { Box, OfficeLayout, RoomBox } from '@/lib/office/layout';
import { sideIsBack, type Side } from '@/lib/office/view';
import { Builder, type Baked } from './builder';
import { furnishNook } from './propsRooms';
import type { OfficeStyle, Palette } from './styles/types';

const TALL = 0.62;
const LOW = 0.2;
const THICK = 0.11;
const DOOR = 1.05;
/** World size of one repeat of a drawn floor. */
const FLOOR_REPEAT = 4.14;

const SIDES: readonly Side[] = ['n', 'e', 's', 'w'];

/** The pieces of one wall of a room, as [along, length]: a wall on a corridor side has a doorway in the middle. */
function pieces(side: Side, length: number): ReadonlyArray<readonly [number, number]> {
  if (side === 'n' || side === 'w' || length < DOOR * 2) return [[0, length]];
  const part = (length - DOOR) / 2;
  return [[-(DOOR + part) / 2, part], [(DOOR + part) / 2, part]];
}

function wall(b: Builder, room: Box, side: Side, height: number, color: string, cap?: string): void {
  const alongX = side === 'n' || side === 's';
  const out = side === 'n' || side === 'w' ? -1 : 1;
  for (const [along, length] of pieces(side, alongX ? room.w : room.d)) {
    const x = room.x + (alongX ? along : (out * room.w) / 2);
    const z = room.z + (alongX ? (out * room.d) / 2 : along);
    b.box(alongX ? [length, height + 0.1, THICK] : [THICK, height + 0.1, length], [x, height / 2 - 0.05, z], color);
    if (cap) b.box(alongX ? [length + 0.07, 0.06, THICK + 0.07] : [THICK + 0.07, 0.06, length + 0.07], [x, height + 0.02, z], cap);
  }
}

const isOuter = (room: Box, side: Side, half: OfficeLayout['half']): boolean =>
  ({ n: room.z - room.d / 2 < 0.1 - half[1], s: room.z + room.d / 2 > half[1] - 0.1, w: room.x - room.w / 2 < 0.1 - half[0], e: room.x + room.w / 2 > half[0] - 0.1 })[side];
/** Only the outer walls away from the camera stand tall, so no wall ever hides a desk. */
const isTall = (room: Box, side: Side, half: OfficeLayout['half'], turns: number): boolean => isOuter(room, side, half) && sideIsBack(side, turns);
/** Central is an open floor: it has a wall only where the office ends. */
const hasWall = (room: RoomBox, side: Side, half: OfficeLayout['half']): boolean => room.kind !== 'central' || isOuter(room, side, half);

export function bakeShell(layout: OfficeLayout, style: OfficeStyle, palette: Palette, dark: boolean, turns: number): Baked {
  const b = new Builder();
  const cap = style.cap?.[dark ? 1 : 0];
  const { garden, half, podiums } = layout;
  b.box([half[0] * 2 + 0.36, 0.05, half[1] * 2 + 0.36], [0, -0.01, 0], palette.slab);
  const floor = style.floor?.(dark);
  const courtFloor = style.court === undefined ? style.floor?.(dark) : style.court?.(dark);
  layout.rooms.forEach((room) => {
    const drawn = room.kind === 'central' ? courtFloor : floor;
    b.box([room.w, 0.06, room.d], [room.x, 0, room.z], drawn ? palette.slab : room.kind === 'central' ? palette.court : palette.rooms[room.tone % palette.rooms.length]);
    if (drawn) b.plane(drawn, room.w - 0.08, room.d - 0.08, [room.x, 0.034, room.z], { repeat: [room.w / FLOOR_REPEAT, room.d / FLOOR_REPEAT] });
    for (const side of SIDES) if (hasWall(room, side, half)) wall(b, room, side, isTall(room, side, half, turns) ? TALL : LOW, palette.wall, cap);
  });
  for (const d of layout.dividers) b.box([d.w - 0.3, 0.2, 0.08], [d.x, 0.1, d.z], palette.wall);
  b.box([garden.w, 0.05, garden.d], [garden.x, 0, garden.z], courtFloor ? palette.slab : palette.court);
  if (courtFloor) b.plane(courtFloor, garden.w - 0.06, garden.d - 0.06, [garden.x, 0.03, garden.z]);
  for (const nook of layout.nooks) furnishNook(b, nook, palette, dark);
  for (const { x, z, main } of podiums) {
    b.cyl(main ? 0.95 : 0.6, main ? 1 : 0.64, main ? 0.14 : 0.08, [x, main ? 0.08 : 0.06, z], palette.wall, { seg: 56 });
    b.cyl(main ? 0.74 : 0.48, main ? 0.74 : 0.48, main ? 0.05 : 0.04, [x, main ? 0.17 : 0.11, z], palette.soft, { seg: 56 });
  }
  return b.bake();
}

/** The block the office stands on and what grows behind it. It turns with the camera, so it is always at the back. */
export function bakeEdge(halfX: number, halfZ: number, style: OfficeStyle, dark: boolean, place: (x: number, z: number) => readonly [number, number]): Baked {
  const b = new Builder(place);
  b.fixed(() => b.box([halfX * 2 + 2.76, 0.5, halfZ * 2 + 2.76], [-0.55, -0.29, -0.55], style.ground[dark ? 1 : 0]));
  style.edge(b, dark);
  return b.bake();
}

export function bakeYard(style: OfficeStyle, dark: boolean): Baked {
  const b = new Builder();
  style.yard(b, dark);
  return b.bake();
}

const SHADE_REACH = 0.7;
/** Soft shading along the foot of every wall, painted once instead of worked out every frame. */
export function shadeGeometry(layout: OfficeLayout, dark: boolean): THREE.BufferGeometry {
  const strength = dark ? 0.42 : 0.2;
  const position: number[] = [];
  const color: number[] = [];
  const index: number[] = [];
  const strip = (corners: ReadonlyArray<readonly [number, number, number]>) => {
    const base = position.length / 3;
    for (const [x, z, alpha] of corners) { position.push(x, 0.045, z); color.push(1, 1, 1, alpha); }
    index.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  };
  for (const { x, z, w, d } of layout.rooms.filter((r) => r.kind !== 'central')) {
    const [l, r, t, m] = [x - w / 2, x + w / 2, z - d / 2, z + d / 2];
    const q = SHADE_REACH;
    strip([[l, t, strength], [l, t + q, 0], [r, t, strength], [r, t + q, 0]]);
    strip([[l + q, t, 0], [l, t, strength], [l + q, m, 0], [l, m, strength]]);
    strip([[l, m - q * 0.5, 0], [l, m, strength * 0.6], [r, m - q * 0.5, 0], [r, m, strength * 0.6]]);
    strip([[r, t, strength * 0.6], [r - q * 0.5, t, 0], [r, m, strength * 0.6], [r - q * 0.5, m, 0]]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 4));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}
