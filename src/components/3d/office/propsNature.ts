/** Plants, stones, water and animals for the office styles. */
import type { Builder, V3 } from './builder';

const HALF = Math.PI / 2;
const TAU = Math.PI * 2;
export const times = (n: number, make: (i: number) => void): void => { for (let i = 0; i < n; i += 1) make(i); };
/** Points spread over a flattened ball, the same ones every time. */
const cluster = (n: number, seed: number): V3[] => Array.from({ length: n }, (_, i) => {
  const a = i * 2.399 + seed;
  const r = Math.sqrt((i + 0.5) / n);
  return [Math.cos(a) * r, Math.sin(i * 1.7 + seed) * 0.45, Math.sin(a) * r];
});

export function tree(b: Builder, p: V3, o: { s?: number; c: string; c2: string; trunk?: string; n?: number }): void {
  const { s = 1, c, c2, trunk = '#6e4b3a', n = 11 } = o;
  b.at(p, { s, r: [0, p[0] * 2 + p[2], 0] }, () => {
    b.cyl(0.07, 0.12, 1.05, [0, 0.525, 0], trunk);
    b.cyl(0.04, 0.06, 0.55, [0.17, 0.924, 0], trunk, { r: [0, 0, -0.75] });
    b.cyl(0.04, 0.06, 0.5, [-0.15, 0.966, 0.05], trunk, { r: [0.2, 0, 0.7] });
    cluster(n, p[0]).forEach((q, i) => b.ball(0.27 + (i % 3) * 0.05, [q[0] * 0.62, 1.37 + q[1] * 0.75, q[2] * 0.62], i % 3 ? c : c2));
  });
}

export function bareTree(b: Builder, p: V3, s: number): void {
  const c = '#4a3a44';
  b.at(p, { s, r: [0, p[0], 0] }, () => {
    b.cyl(0.08, 0.15, 1.3, [0, 0.65, 0], c);
    for (const [x, y, r, h] of [[0.32, 1.35, -0.8, 0.8], [-0.3, 1.25, 0.8, 0.7], [0.1, 1.65, -0.25, 0.7], [-0.52, 1.6, 0.3, 0.4], [0.6, 1.68, -0.2, 0.42]] as const) b.cyl(0.025, 0.055, h, [x, y, 0], c, { r: [0, 0, r] });
  });
}

export function pine(b: Builder, p: V3, o: { s?: number; c?: string; snow?: string } = {}): void {
  const { s = 1, c = '#3f6f5a', snow } = o;
  b.at(p, { s }, () => {
    b.cyl(0.08, 0.1, 0.4, [0, 0.2, 0], '#6b4a36');
    times(3, (i) => {
      b.cone(0.58 - i * 0.14, 0.72, [0, 0.66 + i * 0.4, 0], c);
      if (snow) b.cone(0.36 - i * 0.09, 0.44, [0, 0.815 + i * 0.4, 0], snow);
    });
  });
}

export function palm(b: Builder, p: V3, s = 1): void {
  b.at(p, { s, r: [0, p[0], 0] }, () => {
    times(6, (i) => b.cyl(0.075, 0.095, 0.32, [i * i * 0.012, 0.15 + i * 0.28, 0], '#9a7350', { r: [0, 0, -i * 0.05] }));
    times(9, (i) => b.at([0.33, 1.78, 0], { r: [0, (i / 9) * TAU, 0] }, () => {
      b.ball(0.3, [0.34, 0.05, 0], i % 2 ? '#4f8d5a' : '#3f7a4d', { s: [1.25, 0.09, 0.3] });
      b.ball(0.22, [0.72, -0.1, 0], '#4f8d5a', { s: [1.1, 0.1, 0.3] });
    }));
  });
}

export function bamboo(b: Builder, p: V3, n = 7, s = 1): void {
  b.at(p, { s }, () => cluster(n, p[0]).forEach((q, i) => {
    const h = 1.5 + (i % 3) * 0.35;
    b.at([q[0] * 0.42, 0, q[2] * 0.3], { r: [0.03 * (i % 3), 0, 0.05 * ((i % 3) - 1)] }, () => {
      b.cyl(0.035, 0.04, h, [0, h / 2, 0], i % 2 ? '#7fae62' : '#93bd6b', { seg: 10 });
      [0.55, 0.72, 0.88, 1].forEach((t, k) => b.ball(0.16, [k % 2 ? 0.13 : -0.13, h * t, ((k % 3) - 1) * 0.08], k % 2 ? '#5f9a56' : '#76ad62', { s: [1.3, 0.32, 0.5] }));
    });
  }));
}

export function cactus(b: Builder, p: V3, s = 1, flower = '#ff5d8f'): void {
  const c = '#4d8b5e';
  b.at(p, { s }, () => {
    b.capsule(0.16, 0.95, [0, 0.62, 0], c);
    b.capsule(0.09, 0.34, [0.32, 0.86, 0], c);
    b.capsule(0.09, 0.26, [-0.31, 0.68, 0], c);
    b.cyl(0.08, 0.08, 0.24, [0.2, 0.68, 0], c, { r: [0, 0, HALF] });
    b.cyl(0.08, 0.08, 0.24, [-0.2, 0.55, 0], c, { r: [0, 0, HALF] });
    b.ball(0.08, [0, 1.27, 0], flower);
    b.ball(0.055, [0.32, 1.13, 0], flower);
  });
}

export function agave(b: Builder, p: V3, s = 1): void {
  b.at(p, { s }, () => times(11, (i) => b.at([0, 0, 0], { r: [0, i * 2.4, 0] }, () => {
    const t = 0.35 + (i % 3) * 0.22;
    b.cone(0.07, 0.55, [Math.sin(t) * 0.24, Math.cos(t) * 0.26, 0], '#6fa08a', { seg: 6, r: [0, 0, -t] });
  })));
}

export function bush(b: Builder, p: V3, c: string, c2: string, s = 1): void {
  b.at(p, { s }, () => cluster(7, p[2]).forEach((q, i) => b.ball(0.2 + (i % 2) * 0.05, [q[0] * 0.36, 0.17 + Math.abs(q[1]) * 0.4, q[2] * 0.3], i % 2 ? c : c2)));
}

export function pot(b: Builder, p: V3, o: { s?: number; pot?: string; c: string; c2: string; dots?: string }): void {
  const { s = 1, c, c2, dots } = o;
  b.at(p, { s }, () => {
    b.cyl(0.22, 0.15, 0.32, [0, 0.16, 0], o.pot ?? '#c97b52');
    cluster(6, 1).forEach((q, i) => b.ball(0.18, [q[0] * 0.2, 0.52 + q[1] * 0.35, q[2] * 0.2], i % 2 ? c : c2));
    if (dots) cluster(12, 2).forEach((q) => b.ball(0.05, [q[0] * 0.36, 0.56 + q[1] * 0.45, q[2] * 0.36], dots));
  });
}

/** The office's own plant: a small tree in a pot. */
export function plant(b: Builder, p: V3, s: number, c: { pot: string; leaf: string; leaf2: string }): void {
  b.at(p, { s }, () => {
    b.cyl(0.17, 0.12, 0.26, [0, 0.13, 0], c.pot);
    b.cyl(0.02, 0.03, 0.5, [0, 0.45, 0], '#7a5a40');
    b.ball(0.22, [0, 0.8, 0], c.leaf);
    b.ball(0.15, [0.15, 0.66, 0.09], c.leaf2);
    b.ball(0.13, [-0.13, 0.95, 0.06], c.leaf2);
  });
}

export function pond(b: Builder, p: V3, w: number, d: number, water: string, rim: string): void {
  b.at(p, {}, () => {
    b.cyl(1, 1, 0.07, [0, 0.02, 0], rim, { s: [w / 2 + 0.09, 1, d / 2 + 0.09], seg: 48 });
    b.cyl(1, 1, 0.07, [0, 0.035, 0], water, { s: [w / 2, 1, d / 2], seg: 48 });
  });
}

export function koi(b: Builder, p: V3, c: string, turn: number): void {
  b.at(p, { r: [0, turn, 0] }, () => {
    b.ball(0.07, [0, 0, 0], c, { s: [1.8, 0.4, 0.7] });
    b.ball(0.04, [-0.14, 0, 0], '#fff4ea', { s: [1, 0.3, 1.2] });
  });
}

export function sheep(b: Builder, p: V3, turn: number, s: number): void {
  const dark = '#3d3a3a';
  b.at(p, { r: [0, turn, 0], s }, () => {
    cluster(8, 1).forEach((q) => b.ball(0.14, [q[0] * 0.2, 0.3 + q[1] * 0.12, q[2] * 0.13], '#f6f1e6'));
    b.ball(0.09, [0.29, 0.37, 0], dark, { s: [1.2, 1, 0.85] });
    for (const x of [-0.12, 0.12]) for (const z of [-0.08, 0.08]) b.cyl(0.025, 0.025, 0.2, [x, 0.1, z], dark);
  });
}

export function rabbit(b: Builder, p: V3, turn: number, s: number): void {
  const c = '#fffdf6';
  b.at(p, { r: [0, turn, 0], s }, () => {
    b.ball(0.2, [0, 0.2, 0], c, { s: [1.15, 1, 1] });
    b.ball(0.13, [0.2, 0.38, 0], c);
    b.ball(0.07, [-0.23, 0.22, 0], c);
    for (const k of [-1, 1]) {
      b.ball(0.06, [0.16, 0.6, k * 0.06], c, { s: [0.7, 2.6, 0.7] });
      b.ball(0.02, [0.31, 0.41, k * 0.055], '#c8434f');
    }
  });
}
