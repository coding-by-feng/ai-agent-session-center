/** The room names painted on the floor: all of them in one picture and one mesh. */
import * as THREE from 'three';
import type { OfficeLayout } from '@/lib/office/layout';
import { paint } from './textures';

const ROW = 96;
const WIDTH = 1024;
const FONT = `700 72px system-ui, -apple-system, 'Segoe UI', sans-serif`;
const ROOM_NAME = 0.38;
const SUB_NAME = 0.27;
const MARGIN = 0.3;

interface FloorName { text: string; height: number; /** Left end on the strip, and the strip's middle. */ x: number; z: number; room: number }

function namesOf(layout: OfficeLayout): FloorName[] {
  return [
    ...layout.rooms.map((r) => ({ text: r.name, height: ROOM_NAME, x: r.x - r.w / 2 + MARGIN, z: r.z + r.d / 2 - 0.33, room: r.w - MARGIN * 2 })),
    ...layout.dividers.map((d) => ({ text: d.name, height: SUB_NAME, x: d.x - d.w / 2 + MARGIN, z: d.z + 0.24, room: d.w - MARGIN * 2 })),
    ...layout.signs.map((s) => ({ text: s.name, height: SUB_NAME, x: s.x - s.w / 2 + 0.12, z: s.z, room: s.w - 0.24 })),
  ];
}

/** Cuts a name to the room it has, with an ellipsis. */
function fit(g: CanvasRenderingContext2D, text: string, most: number): string {
  if (g.measureText(text).width <= most) return text;
  const letters = [...text];
  while (letters.length > 1 && g.measureText(`${letters.join('')}…`).width > most) letters.pop();
  return `${letters.join('').trimEnd()}…`;
}

export interface FloorNames { geometry: THREE.BufferGeometry; texture: THREE.Texture; dispose: () => void }

/** `turns`: after one or two quarter turns the names are painted the other way round, so they never read upside down. */
export function floorNames(layout: OfficeLayout, ink: string, turns: number): FloorNames | null {
  const names = namesOf(layout);
  if (names.length === 0) return null;
  const widths: number[] = [];
  const texture = paint(WIDTH, ROW * names.length, (g) => {
    g.font = FONT;
    g.fillStyle = ink;
    g.textBaseline = 'middle';
    names.forEach((n, i) => {
      const text = fit(g, n.text, Math.min(WIDTH - 8, (n.room / n.height) * ROW));
      widths.push(Math.min(WIDTH, g.measureText(text).width + 8));
      g.fillText(text, 4, ROW * (i + 0.5));
    });
  });
  const flip = [1, 2].includes(((turns % 4) + 4) % 4);
  const position: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  names.forEach((n, i) => {
    const w = ((widths[i] ?? 0) / ROW) * n.height;
    const [left, right] = flip ? [n.x + n.room, n.x + n.room - w] : [n.x, n.x + w];
    const half = (flip ? -n.height : n.height) / 2;
    const [top, bottom] = [1 - i / names.length, 1 - (i + 1) / names.length];
    const base = i * 4;
    position.push(left, 0.05, n.z - half, right, 0.05, n.z - half, left, 0.05, n.z + half, right, 0.05, n.z + half);
    uv.push(0, top, (widths[i] ?? 0) / WIDTH, top, 0, bottom, (widths[i] ?? 0) / WIDTH, bottom);
    index.push(base, base + 2, base + 1, base + 2, base + 3, base + 1);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  return { geometry, texture, dispose: () => { geometry.dispose(); texture.dispose(); } };
}
