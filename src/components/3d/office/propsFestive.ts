/** Lanterns, lights and everything else that comes out for a festival. */
import * as THREE from 'three';
import type { Builder, V3 } from './builder';
import { times } from './propsNature';

/** A part that shines by itself. */
export const glow = (b: Builder, r: number, p: V3, c: string, e: number, s?: V3): void => b.ball(r, p, c, { e, s });

/** How long a line was in the office the styles were drawn for: a longer one gets more things on it. */
const DRAWN_LENGTH = 10.45;
type OnLine = (i: number, p: V3, direction: number) => void;
/** A line that sags between two points, with things hung along it. */
export function line(b: Builder, from: V3, to: V3, o: { sag?: number; n: number; c?: string; drawn?: number }, item: OnLine): void {
  const a = b.where(from);
  const z = b.where(to);
  const length = Math.hypot(z[0] - a[0], z[2] - a[2]);
  const n = Math.max(o.n, Math.round((o.n * length) / (o.drawn ?? DRAWN_LENGTH)));
  const sag = (o.sag ?? 0.45) * Math.min(1.6, Math.max(1, length / DRAWN_LENGTH));
  const at = (t: number): V3 => [a[0] + (z[0] - a[0]) * t, a[1] + (z[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (z[2] - a[2]) * t];
  const direction = Math.atan2(-(z[2] - a[2]), z[0] - a[0]);
  b.fixed(() => {
    b.add(`line${[...a, ...z].join()}`, () => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(Array.from({ length: 12 }, (_, i) => new THREE.Vector3(...at(i / 11)))), 24, 0.012, 5), [0, 0, 0], o.c ?? '#4a4038');
    times(n, (i) => item(i, at((i + 0.5) / n), direction));
  });
}

/** The two back edges of the office, where most festivals hang their lights: three poles and a line along each side. */
const EDGE = 5.45;
const FRONT = 5;
const POLE = 2.75;
export function edgeLines(b: Builder, pole: string, n: number, item: OnLine): void {
  line(b, [-EDGE, POLE, FRONT], [-EDGE, POLE, -EDGE], { n }, item);
  line(b, [-EDGE, POLE, -EDGE], [FRONT, POLE, -EDGE], { n }, item);
  for (const p of [[-EDGE, POLE / 2, FRONT], [-EDGE, POLE / 2, -EDGE], [FRONT, POLE / 2, -EDGE]] as const) b.cyl(0.04, 0.05, POLE, p, pole);
}
export const bulbs = (b: Builder, colors: readonly string[], dark: boolean): OnLine => (i, p) =>
  glow(b, 0.05, [p[0], p[1] - 0.05, p[2]], colors[i % colors.length], dark ? 2 : 0.6);

export function lantern(b: Builder, p: V3, o: { s?: number; c?: string; e: number; cap?: string }): void {
  const { s = 1, c = '#d8322b', e, cap = '#e3b04b' } = o;
  b.at(p, { s }, () => {
    glow(b, 0.17, [0, -0.18, 0], c, e, [1, 0.82, 1]);
    b.cyl(0.08, 0.08, 0.045, [0, -0.03, 0], cap);
    b.cyl(0.08, 0.08, 0.045, [0, -0.33, 0], cap);
    b.cyl(0.018, 0.03, 0.16, [0, -0.43, 0], cap);
  });
}

export function fanous(b: Builder, p: V3, s: number, c = '#ffb84d'): void {
  const metal = '#b88433';
  b.at(p, { s }, () => {
    b.cyl(0.13, 0.16, 0.05, [0, -0.46, 0], metal, { seg: 6 });
    b.cyl(0.13, 0.1, 0.3, [0, -0.29, 0], c, { seg: 6, e: 1 });
    times(6, (i) => b.box([0.02, 0.3, 0.02], [Math.sin((i * Math.PI) / 3) * 0.125, -0.29, Math.cos((i * Math.PI) / 3) * 0.125], metal));
    b.cone(0.16, 0.16, [0, -0.07, 0], metal, { seg: 6 });
  });
}

export function gift(b: Builder, p: V3, s: number, c: string, ribbon = '#fff3d6'): void {
  b.at(p, { r: [0, p[0] * 3, 0] }, () => {
    b.box([s, s * 0.8, s], [0, s * 0.4, 0], c);
    b.box([s * 0.2, s * 0.83, s * 1.02], [0, s * 0.41, 0], ribbon);
    b.box([s * 1.02, s * 0.83, s * 0.2], [0, s * 0.41, 0], ribbon);
    for (const x of [-0.12, 0.12]) b.ball(s * 0.14, [s * x, s * 0.9, 0], ribbon);
  });
}

/** `face` turns a carved face that way; without it the pumpkin is plain. */
export function pumpkin(b: Builder, p: V3, s: number, face?: number): void {
  b.at(p, { s, r: [0, face ?? 0, 0] }, () => {
    times(7, (i) => b.ball(0.17, [Math.sin((i / 7) * 6.283) * 0.11, 0.17, Math.cos((i / 7) * 6.283) * 0.11], i % 2 ? '#e8772b' : '#f08a35', { s: [0.62, 0.95, 1.05] }));
    b.cyl(0.025, 0.04, 0.12, [0, 0.38, 0], '#5c7a3c');
    if (face === undefined) return;
    for (const x of [-0.09, 0.09]) b.cone(0.05, 0.08, [x, 0.23, 0.262], '#ffd75a', { seg: 3, e: 1.4 });
    b.box([0.2, 0.045, 0.03], [0, 0.12, 0.272], '#ffd75a', { e: 1.4 });
  });
}

export function ghost(b: Builder, p: V3, s: number, turn: number): void {
  b.at(p, { s, r: [0, turn, 0] }, () => {
    b.capsule(0.19, 0.3, [0, 0, 0], '#f7f5ff', { e: 0.3 });
    for (const x of [-0.12, 0, 0.12]) b.ball(0.08, [x, -0.3, 0], '#f7f5ff', { e: 0.3 });
    for (const x of [-0.07, 0.07]) b.ball(0.032, [x, 0.14, 0.175], '#2a2440', { s: [1, 1.4, 0.6] });
  });
}

export function diya(b: Builder, p: V3, s: number): void {
  b.at(p, { s }, () => {
    b.cyl(0.1, 0.055, 0.07, [0, 0.035, 0], '#b5562f', { seg: 14 });
    glow(b, 0.04, [0, 0.13, 0], '#ffc24a', 2.4, [0.8, 1.6, 0.8]);
  });
}

export function crescent(b: Builder, p: V3, r: number, c = '#ffe3a1'): void {
  b.add(`crescent${r}`, () => {
    const moon = new THREE.Shape();
    moon.absarc(0, 0, r, 0.6, 5.68, false);
    moon.absarc(r * 0.46, 0, r * 0.68, 5.38, 0.9, true);
    return new THREE.ExtrudeGeometry(moon, { depth: 0.08, bevelSize: 0.02, bevelThickness: 0.02, curveSegments: 36 });
  }, p, c, { r: [0, Math.PI / 4, 0.35], e: 1 });
}

export function star(b: Builder, p: V3, r: number, e: number, c = '#ffe08a'): void {
  b.add(`star${r}`, () => {
    const points = Array.from({ length: 10 }, (_, i) => {
      const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
      const q = i % 2 ? r * 0.45 : r;
      return new THREE.Vector2(Math.cos(a) * q, Math.sin(a) * q);
    });
    return new THREE.ExtrudeGeometry(new THREE.Shape(points), { depth: 0.03, bevelEnabled: false });
  }, p, c, { r: [0, Math.PI / 4, 0], e });
}

export function firework(b: Builder, p: V3, r: number, c: string): void {
  const n = 46;
  b.at(p, {}, () => times(n, (i) => {
    const y = 1 - (2 * (i + 0.5)) / n;
    const q = Math.sqrt(1 - y * y);
    const a = i * 2.39996;
    [0.45, 0.7, 0.9, 1.05].forEach((t, k) => glow(b, 0.014 + k * 0.007, [q * Math.cos(a) * r * t, y * r * t - t * t * 0.12, q * Math.sin(a) * r * t], c, 2));
  }));
}

export function dancingDragon(b: Builder, p: V3): void {
  b.at(p, {}, () => {
    times(11, (i) => {
      const t = i / 10;
      const x = 1.35 - t * 2.5;
      const z = Math.cos(t * 6) * 0.22;
      b.ball(0.17 - t * 0.02, [x, 0.42 + Math.sin(t * 8) * 0.16, z], i % 2 ? '#e8b23c' : '#d8322b');
      if (i % 3 === 1) b.cyl(0.02, 0.02, 0.42, [x, 0.2, z], '#8a5a3a');
    });
    b.ball(0.28, [1.42, 0.55, 0.22], '#d8322b', { s: [1.1, 0.9, 1] });
    b.ball(0.13, [1.64, 0.47, 0.32], '#f0c25a');
    for (const k of [0, 1]) {
      b.ball(0.065, [1.52 + k * 0.02, 0.72, 0.36 - k * 0.26], '#fffaf0');
      b.cone(0.045, 0.24, [1.33, 0.86, 0.32 - k * 0.24], '#f0c25a');
    }
  });
}
