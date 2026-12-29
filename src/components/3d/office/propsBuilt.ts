/** Buildings, garden pieces and furniture for the office styles. */
import * as THREE from 'three';
import type { Builder, V3 } from './builder';
import { times } from './propsNature';

const TAU = Math.PI * 2;

/** An upright slab with an opening: a round moon gate, a round-topped arch or a horseshoe arch. */
export function gate(b: Builder, o: { w: number; h: number; d: number; hole: number; kind: 'round' | 'arch' | 'horse'; p: V3; turn?: number; c: string }): void {
  const { w, h, d, hole, kind } = o;
  b.add(`gate${kind}${w},${h},${d},${hole}`, () => {
    const slab = new THREE.Shape([[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]].map(([x, y]) => new THREE.Vector2(x, y)));
    const cut = new THREE.Path();
    if (kind === 'round') cut.absarc(0, hole * 0.94 + 0.04, hole, 0, TAU, false);
    else {
      const y = h - hole - 0.22;
      const k = kind === 'horse' ? 0.35 : 0;
      const leg = hole * Math.cos(k);
      cut.moveTo(-leg * 0.98, 0.01);
      cut.lineTo(leg * 0.98, 0.01);
      cut.lineTo(leg, y - hole * Math.sin(k));
      cut.absarc(0, y, hole, -k, Math.PI + k, false);
      cut.closePath();
    }
    slab.holes.push(cut);
    return new THREE.ExtrudeGeometry(slab, { depth: d, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 2, curveSegments: 28 });
  }, o.p, o.c, { r: [0, o.turn ?? 0, 0] });
}

export function pavilion(b: Builder, p: V3, o: { col: string; roof: string; tip: string; base?: string; s?: number; tiers?: number }): void {
  const { col, roof, tip, base = '#d8d3c8', s = 1, tiers = 1 } = o;
  b.at(p, { s }, () => {
    b.box([1.5, 0.12, 1.5], [0, 0.06, 0], base);
    for (const x of [-0.55, 0.55]) for (const z of [-0.55, 0.55]) b.cyl(0.06, 0.06, 1.15, [x, 0.68, z], col);
    b.box([1.4, 0.1, 1.4], [0, 1.27, 0], col);
    times(tiers, (i) => {
      const y = 1.32 + i * 0.42;
      b.cone(1.22 - i * 0.36, 0.55, [0, y + 0.275, 0], roof, { seg: 4, r: [0, Math.PI / 4, 0] });
      b.ball(0.07, [0, y + 0.59, 0], tip);
    });
  });
}

export function stoneLantern(b: Builder, p: V3, s: number, lit: boolean): void {
  const c = '#9aa09d';
  b.at(p, { s }, () => {
    b.cyl(0.18, 0.22, 0.1, [0, 0.05, 0], c, { seg: 6 });
    b.cyl(0.07, 0.09, 0.45, [0, 0.32, 0], c, { seg: 8 });
    b.box([0.3, 0.06, 0.3], [0, 0.57, 0], c);
    b.box([0.2, 0.2, 0.2], [0, 0.7, 0], lit ? '#ffcf7a' : '#e9dcc0', { e: lit ? 1.2 : 0.15 });
    b.cone(0.32, 0.2, [0, 0.9, 0], c, { seg: 6 });
    b.ball(0.05, [0, 1.02, 0], c);
  });
}

export function bridge(b: Builder, p: V3, turn: number, c: string, s: number): void {
  b.at(p, { r: [0, turn, 0], s }, () => times(11, (i) => {
    const t = (i - 5) / 5;
    const y = 0.36 * (1 - t * t);
    const lean: V3 = [0, 0, Math.atan(-0.78 * t)];
    b.box([0.19, 0.05, 0.6], [t * 0.92, y + 0.05, 0], c, { r: lean });
    for (const z of [-0.28, 0.28]) {
      if (i % 2 === 0) b.box([0.05, 0.3, 0.05], [t * 0.92, y + 0.2, z], c);
      b.box([0.21, 0.04, 0.04], [t * 0.92, y + 0.36, z], c, { r: lean });
    }
  }));
}

export function fountain(b: Builder, p: V3, s: number, basin: string, column: string): void {
  const water = '#66bcc7';
  b.at(p, { s }, () => {
    b.cyl(0.72, 0.76, 0.26, [0, 0.13, 0], basin, { seg: 8 });
    b.cyl(0.62, 0.62, 0.06, [0, 0.25, 0], water, { seg: 8 });
    b.cyl(0.09, 0.12, 0.6, [0, 0.45, 0], column);
    b.cyl(0.32, 0.16, 0.12, [0, 0.74, 0], basin);
    b.cyl(0.27, 0.27, 0.03, [0, 0.8, 0], water);
    b.ball(0.09, [0, 0.88, 0], column);
  });
}

export function domeHouse(b: Builder, p: V3, o: { s?: number; wall: string; dome: string; turn?: number }): void {
  const { s = 1, wall, dome, turn = 0 } = o;
  b.at(p, { s, r: [0, turn, 0] }, () => {
    b.box([1.3, 0.95, 1.2], [0, 0.47, 0], wall);
    b.cyl(0.46, 0.46, 0.22, [0, 1.02, 0], wall);
    halfBall(b, [0, 1.1, 0], [0.46, 0.46, 0.46], dome);
    b.cyl(0.015, 0.015, 0.2, [0, 1.64, 0], '#e8d9a8');
    b.box([0.3, 0.55, 0.04], [0.05, 0.28, 0.61], dome);
    b.box([0.04, 0.24, 0.22], [0.66, 0.55, 0.2], dome);
  });
}

/** Half a ball standing on the ground: a dome or a hill. */
export function halfBall(b: Builder, p: V3, s: V3, c: string): void {
  b.add('half', () => new THREE.SphereGeometry(1, 36, 14, 0, TAU, 0, Math.PI / 2), p, c, { s });
}

export function parasol(b: Builder, p: V3, s: number, blue: string, white: string): void {
  b.at(p, { s }, () => {
    b.cyl(0.04, 0.04, 1.55, [0, 0.78, 0], '#c9a878');
    times(8, (i) => b.add('parasol', () => {
      const panel = new THREE.ConeGeometry(0.92, 0.36, 4, 1, false, 0, Math.PI / 4).toNonIndexed();
      panel.computeVertexNormals();
      return panel;
    }, [0, 1.55, 0], i % 2 ? '#ffffff' : blue, { r: [0, (i * Math.PI) / 4, 0] }));
    for (const x of [-0.55, 0.55]) {
      b.box([0.42, 0.1, 1.15], [x, 0.22, 0.05], white);
      b.box([0.42, 0.1, 0.5], [x, 0.38, -0.42], blue, { r: [0.7, 0, 0] });
    }
  });
}

export function sofa(b: Builder, p: V3, c: string): void {
  b.at(p, {}, () => {
    b.box([1.7, 0.26, 0.62], [0, 0.2, 0], c);
    b.box([1.7, 0.36, 0.18], [0, 0.42, -0.26], c);
    for (const x of [-0.82, 0.82]) b.box([0.18, 0.4, 0.62], [x, 0.28, 0], c);
  });
}

export function roundTable(b: Builder, p: V3, r: number, h: number, top: string, foot: string): void {
  b.at(p, {}, () => {
    b.cyl(r, r, 0.05, [0, h, 0], top);
    b.cyl(0.05, 0.16, h - 0.02, [0, h / 2 - 0.01, 0], foot);
  });
}
