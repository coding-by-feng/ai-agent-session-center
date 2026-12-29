/** The office itself: floors, walls, room names, the court and its podium. Rebuilt when a room changes size. */
import * as THREE from 'three';
import type { Box, OfficeLayout } from '@/lib/office/layout';
import { sideIsBack, type Side } from '@/lib/office/view';
import { Builder, type Baked } from './builder';
import type { OfficeStyle, Palette } from './styles/types';

const TALL = 0.62;
const LOW = 0.2;
const THICK = 0.11;
const DOOR = 1.05;
/** World size of one repeat of a drawn floor. */
const FLOOR_REPEAT = 4.14;
/** The podium's middle, from the court's. */
export const PODIUM = -0.75;
export const PODIUM_TOP = 0.2;

const SIDES: readonly Side[] = ['n', 'e', 's', 'w'];

/** The pieces of one wall of a room, as [along, length]: a wall on a corridor side has a doorway in the middle. */
function pieces(side: Side, length: number): ReadonlyArray<readonly [number, number]> {
  if (side === 'n' || side === 'w') return [[0, length]];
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

/** Only the outer walls away from the camera stand tall, so no wall ever hides a desk. */
function isTall(room: Box, side: Side, half: OfficeLayout['half'], turns: number): boolean {
  const edge = { n: room.z - room.d / 2 < 0.1 - half[1], s: room.z + room.d / 2 > half[1] - 0.1, w: room.x - room.w / 2 < 0.1 - half[0], e: room.x + room.w / 2 > half[0] - 0.1 }[side];
  return edge && sideIsBack(side, turns);
}

export function bakeShell(layout: OfficeLayout, style: OfficeStyle, palette: Palette, dark: boolean, turns: number): Baked {
  const b = new Builder();
  const cap = style.cap?.[dark ? 1 : 0];
  const { court, half } = layout;
  b.box([half[0] * 2 + 0.36, 0.05, half[1] * 2 + 0.36], [0, -0.01, 0], palette.slab);
  const floor = style.floor?.(dark);
  const courtFloor = style.court === undefined ? style.floor?.(dark) : style.court?.(dark);
  layout.rooms.forEach((room, i) => {
    b.box([room.w, 0.06, room.d], [room.x, 0, room.z], floor ? palette.slab : palette.rooms[i % palette.rooms.length]);
    if (floor) b.plane(floor, room.w - 0.08, room.d - 0.08, [room.x, 0.034, room.z], { repeat: [room.w / FLOOR_REPEAT, room.d / FLOOR_REPEAT] });
    for (const side of SIDES) wall(b, room, side, isTall(room, side, half, turns) ? TALL : LOW, palette.wall, cap);
  });
  for (const d of layout.dividers) b.box([d.w - 0.3, 0.2, 0.08], [d.x, 0.1, d.z], palette.wall);
  b.box([court.w, 0.05, court.d], [court.x, 0, court.z], courtFloor ? palette.slab : palette.court);
  if (courtFloor) b.plane(courtFloor, court.w - 0.06, court.d - 0.06, [court.x, 0.03, court.z]);
  b.cyl(0.95, 1, 0.14, [court.x + PODIUM, 0.08, court.z + PODIUM], palette.wall, { seg: 56 });
  b.cyl(0.74, 0.74, 0.05, [court.x + PODIUM, 0.17, court.z + PODIUM], palette.soft, { seg: 56 });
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
/** Soft shading along the foot of every wall and round the podium, painted once instead of worked out every frame. */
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
  for (const { x, z, w, d } of [...layout.rooms, layout.court]) {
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
