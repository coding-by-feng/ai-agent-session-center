/**
 * Builds the office's still things out of rounded boxes, cylinders and balls, and hands them over as a few merged
 * meshes: everything matte in one, everything that shines in another, one per picture, and one for the soft pools of
 * light. A whole style is then a handful of draw calls however many trees and lanterns it has.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export type V3 = readonly [number, number, number];
export interface PartOptions { r?: V3; s?: V3; /** Glow: 0 is matte; from `LIT_FROM` the part shines by itself. */ e?: number; seg?: number; /** Takes the robot's own colour (see tintMaterial.ts). */ tint?: boolean }
export interface PlaneOptions { r?: V3; e?: number; /** How often the picture repeats. */ repeat?: readonly [number, number]; /** Lies on the floor: drawn just over it. */ flat?: boolean; both?: boolean }
export interface GroupOptions { r?: V3; s?: number }
/** Moves a thing's own spot, so decoration placed round a small office keeps to the edge of a big one. */
export type Placement = (x: number, z: number) => readonly [number, number];

interface Part { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; color: THREE.Color; tint: number }
interface PlanePart { matrix: THREE.Matrix4; repeat: readonly [number, number] }
export interface Picture { texture: THREE.Texture; geometry: THREE.BufferGeometry; glow: number; both: boolean; flat: boolean }
export interface Baked { solid: THREE.BufferGeometry | null; lit: THREE.BufferGeometry | null; pools: THREE.BufferGeometry | null; pictures: Picture[]; dispose: () => void }

const LIT_FROM = 0.5;
const UP: V3 = [0, 0, 0];
const FLAT: V3 = [-Math.PI / 2, 0, 0];

function matrixOf(p: V3, r: V3 = UP, s: V3 | number = 1): THREE.Matrix4 {
  const scale = typeof s === 'number' ? new THREE.Vector3(s, s, s) : new THREE.Vector3(...s);
  return new THREE.Matrix4().compose(new THREE.Vector3(...p), new THREE.Quaternion().setFromEuler(new THREE.Euler(...r)), scale);
}

/** Merges parts into one geometry with a colour (and a tint share) on every corner. */
function mergeParts(parts: readonly Part[], withTint: boolean): THREE.BufferGeometry | null {
  if (parts.length === 0) return null;
  const vertices = parts.reduce((n, p) => n + p.geometry.attributes.position.count, 0);
  const indices = parts.reduce((n, p) => n + (p.geometry.index?.count ?? p.geometry.attributes.position.count), 0);
  const position = new Float32Array(vertices * 3);
  const normal = new Float32Array(vertices * 3);
  const color = new Float32Array(vertices * 3);
  const tint = new Float32Array(withTint ? vertices : 0);
  const index = new Uint32Array(indices);
  const v = new THREE.Vector3();
  const normals = new THREE.Matrix3();
  let at = 0;
  let i = 0;
  for (const part of parts) {
    const { position: from, normal: fromNormal } = part.geometry.attributes;
    normals.getNormalMatrix(part.matrix);
    for (let k = 0; k < from.count; k += 1) {
      const to = (at + k) * 3;
      v.fromBufferAttribute(from, k).applyMatrix4(part.matrix).toArray(position, to);
      v.fromBufferAttribute(fromNormal, k).applyMatrix3(normals).normalize().toArray(normal, to);
      part.color.toArray(color, to);
      if (withTint) tint[at + k] = part.tint;
    }
    const own = part.geometry.index;
    const count = own?.count ?? from.count;
    for (let k = 0; k < count; k += 1) index[i + k] = at + (own ? own.getX(k) : k);
    i += count;
    at += from.count;
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(position, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(color, 3));
  if (withTint) merged.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
  merged.setIndex(new THREE.BufferAttribute(index, 1));
  return merged;
}

function mergePlanes(planes: readonly PlanePart[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const corners = [[-0.5, 0.5, 0, 1], [0.5, 0.5, 1, 1], [-0.5, -0.5, 0, 0], [0.5, -0.5, 1, 0]] as const;
  const v = new THREE.Vector3();
  const each = planes.flatMap(({ matrix, repeat }) => corners.map(([x, y, tu, tv]) => ({ p: v.set(x, y, 0).applyMatrix4(matrix).toArray(), n: v.set(0, 0, 1).transformDirection(matrix).toArray(), uv: [tu * repeat[0], tv * repeat[1]] })));
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(each.flatMap((c) => c.p), 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(each.flatMap((c) => c.n), 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(each.flatMap((c) => c.uv), 2));
  geometry.setIndex(planes.flatMap((_p, i) => [0, 2, 1, 2, 3, 1].map((k) => i * 4 + k)));
  return geometry;
}

/** Corners per ring of a pool of light, and how its light falls off from the middle: fast to 0.4 of the way, then slowly. */
const POOL_SEGMENTS = 28;
const POOL_RINGS: ReadonlyArray<readonly [number, number]> = [0, 0.1, 0.2, 0.3, 0.4, 0.55, 0.7, 0.85, 1]
  .map((at) => [at, at < 0.4 ? 1 - at * 1.55 : 0.38 * (1 - (at - 0.4) / 0.6)] as const);
/** How bright an evening floor is before the lamplight falls on it. */
const EVENING_FLOOR = 0.04;

/**
 * Light adds up before the screen's brightness curve, but the graphics card adds the pool to the finished picture. This
 * gives the colour that lands where real light on an evening floor would.
 */
function lampOnFloor(light: THREE.Color): THREE.Color {
  const floor = new THREE.Color().setRGB(EVENING_FLOOR, EVENING_FLOOR, EVENING_FLOOR);
  const seen = light.clone().add(floor).convertLinearToSRGB();
  return seen.sub(floor.convertLinearToSRGB()).convertSRGBToLinear();
}
interface Pool { p: V3; r: number; color: THREE.Color }
function mergePools(pools: readonly Pool[]): THREE.BufferGeometry | null {
  if (pools.length === 0) return null;
  const position: number[] = [];
  const color: number[] = [];
  const index: number[] = [];
  const row = POOL_SEGMENTS + 1;
  pools.forEach(({ p, r, color: c }) => {
    const base = position.length / 3;
    POOL_RINGS.forEach(([at, strength]) => {
      const light = lampOnFloor(c.clone().multiplyScalar(strength));
      for (let i = 0; i < row; i += 1) {
        const a = (i / POOL_SEGMENTS) * Math.PI * 2;
        position.push(p[0] + Math.cos(a) * r * at, p[1], p[2] + Math.sin(a) * r * at);
        color.push(light.r, light.g, light.b);
      }
    });
    for (let k = 0; k < POOL_RINGS.length - 1; k += 1) for (let i = 0; i < POOL_SEGMENTS; i += 1) {
      const a = base + k * row + i;
      index.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  geometry.setIndex(index);
  return geometry;
}

export class Builder {
  private matrix = new THREE.Matrix4();
  private depth = 0;
  private readonly solid: Part[] = [];
  private readonly lit: Part[] = [];
  private readonly pools: Pool[] = [];
  private readonly pictures = new Map<THREE.Texture, { planes: PlanePart[]; options: PlaneOptions }>();
  private readonly shapes = new Map<string, THREE.BufferGeometry>();

  constructor(private readonly place: Placement = (x, z) => [x, z]) {}

  /** Where a point ends up; only a thing that stands by itself is moved, never the parts inside one. */
  where(p: V3): V3 {
    if (this.depth > 0) return p;
    const [x, z] = this.place(p[0], p[2]);
    return [x, p[1], z];
  }

  /** One thing made of parts: they are placed from its own middle. */
  at(p: V3, options: GroupOptions, make: () => void): void {
    this.within(matrixOf(this.where(p), options.r, options.s ?? 1), make);
  }

  /** Parts whose spots are already the final ones. */
  fixed(make: () => void): void {
    this.within(new THREE.Matrix4(), make);
  }

  private within(local: THREE.Matrix4, make: () => void): void {
    const outer = this.matrix;
    this.matrix = outer.clone().multiply(local);
    this.depth += 1;
    make();
    this.depth -= 1;
    this.matrix = outer;
  }

  private shape(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
    const kept = this.shapes.get(key);
    if (kept) return kept;
    const made = make();
    this.shapes.set(key, made);
    return made;
  }

  /** Any shape; the key names it so the same one is built once. */
  add(key: string, make: () => THREE.BufferGeometry, p: V3, c: string, { r, s, e = 0, tint }: PartOptions = {}): void {
    const color = new THREE.Color(c);
    const lit = e >= LIT_FROM;
    color.multiplyScalar(lit ? 0.75 + e * 0.75 : 1 + e * 0.6);
    const part = { geometry: this.shape(key, make), matrix: this.matrix.clone().multiply(matrixOf(this.where(p), r, s)), color, tint: tint ? 1 : 0 };
    (lit ? this.lit : this.solid).push(part);
  }

  box(size: V3, p: V3, c: string, o?: PartOptions): void {
    const [w, h, d] = size;
    const radius = Math.min(0.045, Math.min(w, h, d) * 0.32);
    this.add(`box${size.join()}`, () => new RoundedBoxGeometry(w, h, d, Math.min(w, h, d) > 0.1 ? 2 : 1, radius), p, c, o);
  }

  /** A box with rounder corners, for the robot. */
  soft(size: V3, radius: number, p: V3, c: string, o?: PartOptions): void {
    this.add(`soft${size.join()},${radius}`, () => new RoundedBoxGeometry(...size, 4, radius), p, c, o);
  }

  cyl(top: number, bottom: number, h: number, p: V3, c: string, o: PartOptions = {}): void {
    const seg = o.seg ?? (Math.max(top, bottom) < 0.12 ? 12 : 28);
    this.add(`cyl${top},${bottom},${h},${seg}`, () => new THREE.CylinderGeometry(top, bottom, h, seg), p, c, o);
  }

  ball(r: number, p: V3, c: string, o: PartOptions = {}): void {
    const s = o.s ?? [1, 1, 1];
    const detail = r < 0.1 ? 2 : 4;
    this.add(`ball${detail}`, () => new THREE.IcosahedronGeometry(1, detail), p, c, { ...o, s: [s[0] * r, s[1] * r, s[2] * r] });
  }

  cone(r: number, h: number, p: V3, c: string, o: PartOptions = {}): void {
    const seg = o.seg ?? 24;
    this.add(`cone${r},${h},${seg}`, () => {
      const cone = new THREE.ConeGeometry(r, h, seg);
      return seg < 8 ? faceted(cone) : cone;
    }, p, c, o);
  }

  capsule(r: number, h: number, p: V3, c: string, o?: PartOptions): void {
    this.add(`capsule${r},${h}`, () => new THREE.CapsuleGeometry(r, h, 6, 16), p, c, o);
  }

  rock(p: V3, s: number, c: string, squash = 0.7): void {
    this.add('rock', () => faceted(new THREE.DodecahedronGeometry(0.3, 0)), p, c, { r: [0, p[0] * 3, 0], s: [s, s * squash, s * 0.85] });
  }

  plane(texture: THREE.Texture, w: number, h: number, p: V3, options: PlaneOptions = {}): void {
    const kept = this.pictures.get(texture) ?? { planes: [], options };
    kept.planes.push({ matrix: this.matrix.clone().multiply(matrixOf(this.where(p), options.r ?? FLAT, [w, h, 1])), repeat: options.repeat ?? [1, 1] });
    this.pictures.set(texture, kept);
  }

  /** A soft pool of light on the floor: cheap, no lamp behind it. */
  pool(p: V3, r: number, strength: number, c = '#ffc46e'): void {
    const at = new THREE.Vector3(...this.where(p)).applyMatrix4(this.matrix);
    this.pools.push({ p: [at.x, at.y, at.z], r, color: new THREE.Color(c).multiplyScalar(strength) });
  }

  bake(withTint = false): Baked {
    const solid = mergeParts(this.solid, withTint);
    const lit = mergeParts(this.lit, withTint);
    const pools = mergePools(this.pools);
    const pictures = [...this.pictures].map(([texture, { planes, options }]) => ({ texture, geometry: mergePlanes(planes), glow: options.e ?? 0, both: options.both ?? false, flat: options.flat ?? !options.r }));
    for (const shape of this.shapes.values()) shape.dispose();
    this.shapes.clear();
    return {
      solid, lit, pools, pictures,
      dispose: () => {
        for (const g of [solid, lit, pools]) g?.dispose();
        for (const picture of pictures) {
          picture.geometry.dispose();
          picture.texture.dispose();
        }
      },
    };
  }
}

function faceted(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  flat.computeVertexNormals();
  return flat;
}
