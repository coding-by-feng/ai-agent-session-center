/** The lines from a session to the helpers it started: one draw call, dashes running towards the helper. */
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { RobotSpot } from '@/lib/office/view';

export interface CrewLink { from: string; to: string; color: string }

const WIDTH_PX = 3;
/** From chest to chest. */
const HEIGHT = 0.75;
const DASH = 0.2;
const GAP = 0.13;
const SPEED = 0.5;

export class HelperLines {
  readonly mesh = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({ vertexColors: true, linewidth: WIDTH_PX, dashed: true, dashSize: DASH, gapSize: GAP, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false }));
  private links: readonly CrewLink[] = [];
  private positions = new Float32Array(0);

  constructor() {
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
    this.mesh.visible = false;
  }

  set(links: readonly CrewLink[]): void {
    if (links === this.links) return;
    this.links = links;
    this.mesh.visible = links.length > 0;
    this.mesh.geometry.dispose();
    this.mesh.geometry = new LineSegmentsGeometry();
    if (links.length === 0) return;
    this.positions = new Float32Array(links.length * 6);
    this.mesh.geometry.setPositions(this.positions);
    this.mesh.geometry.setColors(links.flatMap(({ color }) => { const c = new THREE.Color(color).toArray(); return [...c, ...c]; }));
    this.mesh.computeLineDistances();
  }

  update(spots: ReadonlyMap<string, RobotSpot>, t: number, motion: number): void {
    if (this.links.length === 0) return;
    let moved = false;
    const put = (i: number, value: number) => { if (this.positions[i] !== Math.fround(value)) { this.positions[i] = value; moved = true; } };
    this.links.forEach(({ from, to }, k) => {
      const [a, b] = [spots.get(from), spots.get(to)];
      const ends = a && b ? [a.x, a.y + HEIGHT, a.z, b.x, b.y + HEIGHT, b.z] : [0, 0, 0, 0, 0, 0];
      ends.forEach((value, i) => put(k * 6 + i, value));
    });
    if (moved) {
      const start = this.mesh.geometry.attributes.instanceStart as THREE.InterleavedBufferAttribute;
      (start.data.array as Float32Array).set(this.positions);
      start.data.needsUpdate = true;
      this.mesh.computeLineDistances();
    }
    this.mesh.material.dashOffset = -((t * motion * SPEED) % (DASH + GAP));
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
