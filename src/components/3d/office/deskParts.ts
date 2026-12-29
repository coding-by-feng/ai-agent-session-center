/** One desk: table, keyboard, mug, chair and a monitor to one side so the robot's face stays in view. */
import * as THREE from 'three';
import { Builder } from './builder';
import type { Palette } from './styles/types';

/** Where the monitor stands and which way it looks, for a desk with it on side 1 or -1. */
export const monitorAt = (side: 1 | -1) => ({ x: 0.42 * side, y: 0.69, z: 0.1, turn: Math.PI + 0.5 * side });

export function deskGeometry(c: Palette, side: 1 | -1): THREE.BufferGeometry {
  const b = new Builder();
  b.fixed(() => {
    b.box([1.42, 0.06, 0.66], [0, 0.66, 0], c.wood);
    for (const x of [-0.66, 0.66]) b.box([0.05, 0.66, 0.58], [x, 0.33, 0], c.desk);
    const m = monitorAt(side);
    b.at([m.x, m.y, m.z], { r: [0, m.turn, 0] }, () => {
      b.box([0.22, 0.02, 0.14], [0, 0.01, 0], c.frame);
      b.box([0.04, 0.14, 0.03], [0, 0.08, 0], c.frame);
      b.box([0.52, 0.34, 0.03], [0, 0.3, 0], c.frame);
    });
    b.box([0.36, 0.02, 0.13], [-0.1 * side, 0.7, -0.14], c.desk);
    b.cyl(0.045, 0.04, 0.1, [-0.48 * side, 0.74, 0.1], c.accent);
    b.box([0.42, 0.05, 0.4], [0, 0.4, -0.62], c.chair);
    b.box([0.4, 0.36, 0.05], [0, 0.66, -0.82], c.chair);
    b.cyl(0.03, 0.03, 0.36, [0, 0.2, -0.62], c.metal);
    b.cyl(0.19, 0.19, 0.03, [0, 0.02, -0.62], c.metal);
  });
  return b.bake().solid!;
}

/** The monitor's picture, in the monitor's own place: x, y and turn come from `monitorAt`. */
export function screenGeometry(): THREE.BufferGeometry {
  const plane = new THREE.PlaneGeometry(0.47, 0.29);
  plane.translate(0, 0.3, 0.022);
  return plane;
}

/** The soft shadow under a desk and its chair. */
export function blobGeometry(): THREE.BufferGeometry {
  const seg = 24;
  const rings: ReadonlyArray<readonly [number, number]> = [[0, 0.3], [0.6, 0.2], [1, 0]];
  const position: number[] = [];
  const color: number[] = [];
  const index: number[] = [];
  rings.forEach(([r, alpha]) => {
    for (let i = 0; i <= seg; i += 1) {
      const a = (i / seg) * Math.PI * 2;
      position.push(Math.cos(a) * r, 0, Math.sin(a) * r);
      color.push(1, 1, 1, alpha);
    }
  });
  for (let k = 0; k < rings.length - 1; k += 1) for (let i = 0; i < seg; i += 1) {
    const a = k * (seg + 1) + i;
    index.push(a, a + 1, a + seg + 1, a + 1, a + seg + 2, a + seg + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 4));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}
