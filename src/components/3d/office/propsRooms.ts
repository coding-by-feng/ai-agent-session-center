/**
 * The furniture of a room with a purpose (lib/roomPurpose.ts). It stands in a strip along the room's left wall that the
 * layout keeps free of desks (`Nook`), two pieces one behind the other, facing into the room. In a room without a session
 * only the first one, at half size. Colours come from the style's palette, so it fits every style and the evening.
 */
import * as THREE from 'three';
import type { RoomPurpose } from '@/lib/roomPurpose';
import type { Nook } from '@/lib/office/layout';
import type { Builder, V3 } from './builder';
import { times } from './propsNature';
import type { Palette } from './styles/types';

const ringShape = () => new THREE.TorusGeometry(0.31, 0.018, 8, 36);

type Piece = (b: Builder, c: Palette, dark: boolean) => void;

const BOOKS = ['#c4553f', '#3f7fb5', '#e0a93b', '#5b9a6b', '#8a63b0', '#d9d2c3'];

/** Every piece: x points into the room, z along the wall, its own middle at 0. At most 0.8 deep and 0.95 long. */
const bookshelves: Piece = (b, c) => {
  b.box([0.05, 1.12, 0.92], [-0.36, 0.56, 0], c.wood);
  for (const z of [-0.44, 0.44]) b.box([0.3, 1.12, 0.05], [-0.22, 0.56, z], c.wood);
  times(4, (row) => {
    const y = 0.04 + row * 0.35;
    b.box([0.3, 0.04, 0.88], [-0.22, y, 0], c.wood);
    if (row === 3) return;
    times(8, (i) => {
      const h = 0.2 + ((i * 7 + row * 3) % 5) * 0.02;
      if ((i + row * 3) % 7 !== 5) b.box([0.17, h, 0.075], [-0.2, y + 0.02 + h / 2, -0.36 + i * 0.1], BOOKS[(i * 5 + row * 2) % BOOKS.length]);
    });
  });
};
const globe: Piece = (b, c) => {
  b.cyl(0.2, 0.23, 0.05, [0, 0.05, 0], c.wood);
  b.cyl(0.03, 0.03, 0.3, [0, 0.2, 0], c.metal);
  b.ball(0.27, [0, 0.6, 0], '#3f8fc4');
  // Land: patches that come just through the sea.
  for (const [x, y, z] of [[0.12, 0.68, 0.13], [-0.05, 0.53, 0.17], [0.16, 0.52, -0.06], [-0.13, 0.7, -0.1]] as const) b.ball(0.14, [x, y, z], '#6fae63');
  b.add('globe-ring', ringShape, [0, 0.6, 0], c.metal, { r: [0.4, 0.5, 0] });
};
const labBench: Piece = (b, c, dark) => {
  b.box([0.5, 0.05, 0.95], [-0.12, 0.6, 0], c.desk);
  b.box([0.42, 0.55, 0.88], [-0.13, 0.3, 0], c.wall);
  const glow = dark ? 0.9 : 0.2;
  b.cone(0.1, 0.2, [-0.1, 0.73, -0.3], '#57c7a5', { e: glow });
  b.cyl(0.03, 0.03, 0.1, [-0.1, 0.86, -0.3], '#e8f4f7');
  b.cyl(0.055, 0.055, 0.2, [0.02, 0.73, -0.08], '#f08a4b', { e: glow });
  b.cyl(0.045, 0.045, 0.26, [-0.2, 0.76, -0.02], '#7f9cf0', { e: glow });
  b.box([0.2, 0.05, 0.2], [-0.12, 0.65, 0.29], c.frame);
  b.cyl(0.03, 0.03, 0.26, [-0.2, 0.78, 0.29], c.frame);
  b.cyl(0.045, 0.055, 0.17, [-0.1, 0.88, 0.29], c.frame, { r: [0, 0, 0.5] });
};
const warningLamp: Piece = (b, c, dark) => {
  b.cyl(0.17, 0.2, 0.06, [0, 0.05, 0], c.frame);
  b.cyl(0.03, 0.03, 0.72, [0, 0.42, 0], c.metal);
  b.cyl(0.12, 0.12, 0.05, [0, 0.8, 0], c.frame);
  b.ball(0.13, [0, 0.9, 0], '#ff9d2e', { e: 1, s: [1, 1.15, 1] });
  if (dark) b.pool([0, 0.06, 0], 0.9, 0.5, '#ff9d2e');
};
/** One piece for the whole strip: it has no second. */
const wallScreen: Piece = (b, c, dark) => {
  for (const z of [-0.55, 0.55]) b.box([0.34, 0.05, 0.07], [-0.25, 0.05, z], c.frame);
  for (const z of [-0.55, 0.55]) b.box([0.05, 0.5, 0.05], [-0.28, 0.28, z], c.frame);
  b.box([0.07, 0.86, 1.5], [-0.28, 0.86, 0], c.frame);
  b.box([0.02, 0.76, 1.4], [-0.238, 0.86, 0], dark ? '#20426b' : '#2f5c8f', { e: 0.5 });
  const lines: ReadonlyArray<readonly [number, number, string]> = [[0.52, 0.5, '#8fe0b0'], [0.34, 0.8, '#dce9ff'], [0.16, 0.65, '#dce9ff'], [-0.02, 0.9, '#ff9c8f'], [-0.2, 0.72, '#dce9ff'], [-0.38, 0.4, '#8fe0b0']];
  // Read from inside the room, left is at the back.
  for (const [at, length, color] of lines) b.box([0.012, 0.055, length], [-0.224, 0.86 + at * 0.62, 0.62 - length / 2], color, { e: 0.7 });
  if (dark) b.pool([0.25, 0.06, 0], 0.9, 0.35, '#7fb4ff');
};
const pinboard: Piece = (b, c) => {
  for (const z of [-0.36, 0.36]) b.box([0.05, 1.1, 0.05], [-0.3, 0.55, z], c.wood);
  b.box([0.05, 0.72, 0.95], [-0.28, 0.82, 0], c.wood);
  b.box([0.03, 0.62, 0.85], [-0.255, 0.82, 0], '#cfa877');
  const notes: ReadonlyArray<readonly [number, number, string]> = [[0.97, -0.27, '#fff3a8'], [0.99, 0.02, '#ffffff'], [0.95, 0.29, '#b9e3ff'], [0.68, -0.2, '#ffd0c2'], [0.66, 0.1, '#fff3a8'], [0.7, 0.32, '#ffffff']];
  notes.forEach(([y, z, color], i) => {
    b.box([0.012, 0.19, 0.17], [-0.232, y, z], color, { r: [i % 2 ? 0.08 : -0.08, 0, 0] });
    b.ball(0.018, [-0.22, y + 0.07, z], '#d64b3c');
  });
};
const readingLamp: Piece = (b, c, dark) => {
  // An armchair and the lamp behind it.
  b.box([0.46, 0.16, 0.44], [0.06, 0.24, 0.08], c.soft);
  b.box([0.14, 0.5, 0.52], [-0.2, 0.4, 0.08], c.soft);
  for (const z of [-0.17, 0.33]) b.box([0.42, 0.18, 0.09], [0.05, 0.36, z], c.soft);
  b.cyl(0.13, 0.15, 0.04, [-0.24, 0.05, -0.36], c.frame);
  b.cyl(0.022, 0.022, 1.05, [-0.24, 0.56, -0.36], c.metal);
  b.cone(0.17, 0.2, [-0.2, 1.12, -0.33], '#ffd98a', { e: dark ? 1 : 0.35 });
  if (dark) b.pool([0, 0.06, -0.1], 1, 0.55);
};
const sofa: Piece = (b, c) => {
  const back = '#d9825b';
  b.box([0.52, 0.2, 0.95], [-0.05, 0.2, 0], back);
  b.box([0.16, 0.42, 0.95], [-0.3, 0.42, 0], back);
  for (const z of [-0.43, 0.43]) b.box([0.5, 0.2, 0.12], [-0.04, 0.36, z], back);
  for (const z of [-0.19, 0.19]) b.box([0.38, 0.08, 0.35], [0, 0.33, z], '#e89b74');
  b.box([0.09, 0.22, 0.24], [-0.17, 0.46, -0.24], c.leaf, { r: [0, 0, 0.25] });
};
const coffeeMachine: Piece = (b, c) => {
  b.box([0.42, 0.52, 0.62], [-0.16, 0.29, 0], c.wood);
  b.box([0.46, 0.04, 0.66], [-0.16, 0.57, 0], c.desk);
  b.box([0.28, 0.36, 0.28], [-0.2, 0.77, -0.12], c.frame);
  b.box([0.12, 0.05, 0.24], [-0.02, 0.62, -0.12], c.metal);
  b.box([0.12, 0.08, 0.28], [-0.02, 0.91, -0.12], c.frame);
  b.ball(0.022, [0.045, 0.92, -0.2], '#ff6b4a', { e: 1 });
  b.cyl(0.04, 0.032, 0.08, [-0.02, 0.68, -0.12], '#ffffff');
  for (const [x, z] of [[-0.22, 0.17], [-0.1, 0.22]] as const) b.cyl(0.045, 0.036, 0.09, [x, 0.635, z], c.accent);
};

const PIECES: Readonly<Record<RoomPurpose, readonly Piece[]>> = {
  research: [bookshelves, globe],
  testing: [labBench, warningLamp],
  review: [wallScreen],
  writing: [pinboard, readingLamp],
  parked: [sofa, coffeeMachine],
};

const SMALL = 0.55;
const FLOOR = 0.03;
/** Room for two pieces one behind the other. */
const TWO_DEEP = 1.9;

export function furnishNook(b: Builder, nook: Nook, palette: Palette, dark: boolean): void {
  const pieces = PIECES[nook.purpose].slice(0, nook.small || nook.d < TWO_DEEP ? 1 : 2);
  const at = (i: number): V3 => [nook.x, FLOOR, nook.z + (pieces.length === 1 ? 0 : (i - 0.5) * nook.d * 0.5)];
  // In a small one the back wall is the nearest: turned to face the front.
  if (nook.small) b.at(at(0), { s: SMALL, r: [0, -Math.PI / 2, 0] }, () => pieces[0](b, palette, dark));
  else pieces.forEach((piece, i) => b.at(at(i), {}, () => piece(b, palette, dark)));
}
