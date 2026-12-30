/**
 * The office camera as plain numbers: a fixed downward angle, no tilt; it moves, zooms and turns in quarters. Three.js
 * only copies this onto its camera, so labels, picking and the tests need no 3D.
 */
export interface OfficeViewState { /** Ground point in the middle of the window. */ x: number; z: number; /** Pixels per world unit. */ zoom: number; /** Compass angle of the camera, radians. */ az: number }
export interface Size { width: number; height: number }
export interface Bounds { minX: number; maxX: number; minZ: number; maxZ: number; height: number }
export interface Padding { top: number; right: number; bottom: number; left: number }
export type Point3 = readonly [number, number, number];
export type Side = 'n' | 'e' | 's' | 'w';

/** Downward angle of the camera. */
export const ELEVATION = 0.56;
const SIN_EL = Math.sin(ELEVATION);
const COS_EL = Math.cos(ELEVATION);
const QUARTER = Math.PI / 2;
const MIN_ZOOM = 14;
const MAX_ZOOM = 260;
/** Names show from this many pixels per unit: closer than a whole office of nine desks on a laptop. */
export const NAMES_ZOOM = 112;
/** What everyone is doing shows from here: any further out the bubbles would cover the names of the row behind. */
export const BUBBLES_ZOOM = 172;

export const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
/** Quarter turns are counted without wrapping, so the camera always turns the way that was asked. */
export const azimuthOf = (turns: number): number => Math.PI / 4 + turns * QUARTER;
export const turnBy = (turns: number, by: 1 | -1): number => turns + by;

/** Screen axes of a camera angle: how far right and how far up a world point lies from the point looked at. */
function axes(v: OfficeViewState, p: Point3): { right: number; up: number } {
  const dx = p[0] - v.x;
  const dz = p[2] - v.z;
  const sin = Math.sin(v.az);
  const cos = Math.cos(v.az);
  return { right: dx * cos - dz * sin, up: p[1] * COS_EL - SIN_EL * (dx * sin + dz * cos) };
}

/** World point → pixels from the window's top left. */
export function project(v: OfficeViewState, size: Size, p: Point3): { x: number; y: number } {
  const { right, up } = axes(v, p);
  return { x: size.width / 2 + right * v.zoom, y: size.height / 2 - up * v.zoom };
}

/** The point of the floor under a pixel. */
export function groundAt(v: OfficeViewState, size: Size, sx: number, sy: number): { x: number; z: number } {
  const right = (sx - size.width / 2) / v.zoom;
  const near = (sy - size.height / 2) / v.zoom / SIN_EL;
  const sin = Math.sin(v.az);
  const cos = Math.cos(v.az);
  return { x: v.x + right * cos + near * sin, z: v.z - right * sin + near * cos };
}

/** Zooms with the floor point under the cursor held still. */
export function zoomAt(v: OfficeViewState, size: Size, sx: number, sy: number, factor: number): OfficeViewState {
  const zoom = clampZoom(v.zoom * factor);
  const from = groundAt(v, size, sx, sy);
  const to = groundAt({ ...v, zoom }, size, sx, sy);
  return { ...v, zoom, x: v.x + from.x - to.x, z: v.z + from.z - to.z };
}

/** Moves by a drag of so many pixels. */
export function panBy(v: OfficeViewState, size: Size, dx: number, dy: number): OfficeViewState {
  const p = groundAt(v, size, size.width / 2 - dx, size.height / 2 - dy);
  return { ...v, x: p.x, z: p.z };
}

/** The view that shows a whole box, as large as it goes inside the padding. */
export function fitView(box: Bounds, size: Size, az: number, pad: Padding, maxZoom = MAX_ZOOM): OfficeViewState {
  const origin: OfficeViewState = { x: 0, z: 0, zoom: 1, az };
  const spots = [box.minX, box.maxX].flatMap((x) => [box.minZ, box.maxZ].flatMap((z) => [0, box.height].map((y) => axes(origin, [x, y, z]))));
  const rights = spots.map((s) => s.right);
  const ups = spots.map((s) => s.up);
  const [left, right, low, high] = [Math.min(...rights), Math.max(...rights), Math.min(...ups), Math.max(...ups)];
  const w = Math.max(40, size.width - pad.left - pad.right);
  const h = Math.max(40, size.height - pad.top - pad.bottom);
  const zoom = Math.min(maxZoom, MAX_ZOOM, Math.min(w / (right - left), h / (high - low)));
  // The middle of the box goes to the middle of the free area, which the padding may push off the window's centre.
  const midX = size.width / 2 - ((pad.left - pad.right) / 2);
  const midY = size.height / 2 - ((pad.top - pad.bottom) / 2);
  const centre = { ...origin, zoom };
  const g = groundAt(centre, size, midX + ((left + right) / 2) * zoom, midY - ((low + high) / 2) * zoom);
  return { ...centre, x: g.x, z: g.z };
}

const near = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) < tolerance;
/** One frame of the camera's glide; lands exactly, so the loop can tell it has arrived. */
export function ease(v: OfficeViewState, to: OfficeViewState, dt: number): OfficeViewState {
  const k = 1 - Math.exp(-dt * 9);
  const next = { x: v.x + (to.x - v.x) * k, z: v.z + (to.z - v.z) * k, zoom: v.zoom * (to.zoom / v.zoom) ** k, az: v.az + (to.az - v.az) * k };
  const there = near(next.x, to.x, 0.004) && near(next.z, to.z, 0.004) && near(next.zoom, to.zoom, 0.05) && near(next.az, to.az, 0.001);
  return there ? { ...to } : next;
}

const NORMALS: Readonly<Record<Side, readonly [number, number]>> = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };
/** Is this side of the office away from the camera? Its walls stand tall; the near ones stay low. */
export function sideIsBack(side: Side, turns: number): boolean {
  const az = azimuthOf(turns);
  const [nx, nz] = NORMALS[side];
  return nx * Math.sin(az) + nz * Math.cos(az) < 0;
}

export interface RobotSpot { id: string; x: number; y: number; z: number; /** 0 gone, 1 full size. */ grow: number }
/** How much of a robot a click takes: half its width, and from its feet up past the word above its head. */
const HIT_HALF_WIDTH = 0.52;
const HIT_LOW = -0.35;
const HIT_HIGH = 1.75;

/** The robot under a pixel, the one nearest the camera when several overlap. */
export function pickRobot(spots: Iterable<RobotSpot>, v: OfficeViewState, size: Size, sx: number, sy: number): string | null {
  let best: { id: string; depth: number } | null = null;
  for (const s of spots) {
    if (s.grow < 0.5) continue;
    const p = project(v, size, [s.x, s.y, s.z]);
    const up = (p.y - sy) / v.zoom;
    if (Math.abs(p.x - sx) / v.zoom > HIT_HALF_WIDTH || up < HIT_LOW || up > HIT_HIGH) continue;
    if (!best || p.y > best.depth) best = { id: s.id, depth: p.y };
  }
  return best?.id ?? null;
}

/** The part of the window a robot takes for the mouse, in the scene's own pixels. */
export function robotBox(spot: RobotSpot, v: OfficeViewState, size: Size): { left: number; top: number; right: number; bottom: number } {
  const p = project(v, size, [spot.x, spot.y, spot.z]);
  return { left: p.x - HIT_HALF_WIDTH * v.zoom, right: p.x + HIT_HALF_WIDTH * v.zoom, top: p.y - HIT_HIGH * v.zoom, bottom: p.y - HIT_LOW * v.zoom };
}

/** From this width on, the office moves aside for the open style menu; in a narrower view the menu lies over it. */
const ROOM_FOR_MENU = 1000;
/** The style menu's width, its distance from the edge and a gap (OfficeScene.module.css `.panel`). */
const MENU = 440;

/** What the new-room pads take of the bottom while a robot is carried: one row, or two (NewRoomPads.module.css). */
const PADS = 140;
const PADS_NARROW = 172;

/** The part of the view the buttons and the open style menu leave free, and the pads while a robot is carried. */
export function paddingFor({ width }: Size, menuOpen: boolean, carrying = false): Padding {
  if (width < 700) return { top: 76, right: 12, bottom: carrying ? PADS_NARROW : 24, left: 12 };
  return { top: 48, right: menuOpen && width >= ROOM_FOR_MENU ? MENU : 76, bottom: carrying ? PADS : 28, left: 76 };
}
