/** What one office style is made of. A style never places a desk or a room: those come from lib/office/layout.ts. */
import type * as THREE from 'three';
import type { Builder } from '../builder';

export interface Palette {
  /** Floor of a room without a drawn floor, room by room. */
  rooms: readonly string[];
  court: string;
  slab: string; wall: string; desk: string; wood: string; frame: string; chair: string;
  pot: string; leaf: string; leaf2: string; ink: string; accent: string; soft: string; metal: string;
}
type Pair = readonly [day: string, evening: string];
export interface OfficeStyle {
  /** Behind everything, day and evening. */
  sky: Pair;
  /** The block the office stands on. */
  ground: Pair;
  palette: (dark: boolean) => Partial<Palette>;
  /** The drawn floor of the rooms; none is the plain palette colour. */
  floor?: (dark: boolean) => THREE.Texture;
  /** The floor of Central and the garden when it differs from the rooms'; null leaves it plain. */
  court?: ((dark: boolean) => THREE.Texture) | null;
  /** A line on top of the walls. */
  cap?: Pair;
  /** What stands behind the rooms, placed round an office reaching 4.42 each way; `edgePlacement` moves it out. */
  edge: (b: Builder, dark: boolean) => void;
  /** What stands in the garden at the front, placed from its middle. */
  yard: (b: Builder, dark: boolean) => void;
}

const DAY: Omit<Palette, 'slab'> = {
  rooms: ['#e3e9f2', '#dfe7f1', '#e2e8f1'], court: '#d6e0ec', wall: '#fbfcfe', desk: '#f4f7fb', wood: '#d9b186', frame: '#33415c', chair: '#8398b6',
  pot: '#c97b52', leaf: '#4f9a74', leaf2: '#3d8463', ink: '#0b1322', accent: '#0b6f99', soft: '#9fc0d8', metal: '#8b9ab0',
};
const EVENING: Omit<Palette, 'slab'> = {
  rooms: ['#4a5b7b', '#465877', '#495a7a'], court: '#3f506f', wall: '#6d80a3', desk: '#7d8fb0', wood: '#b38a66', frame: '#172238', chair: '#56698c',
  pot: '#b0694a', leaf: '#549a7c', leaf2: '#428267', ink: '#eef3fa', accent: '#3a93a8', soft: '#86a3c6', metal: '#8b9cb9',
};
/** The gaps between the rooms are the ground's colour unless a style says otherwise. */
export const paletteOf = (style: OfficeStyle, dark: boolean): Palette => ({ ...(dark ? EVENING : DAY), slab: style.ground[dark ? 1 : 0], ...style.palette(dark) });

/** The line decoration stands on behind the rooms, in the drawn office. */
export const BACK = -5.35;
export const QUARTER = Math.PI / 2;
const DRAWN_HALF = 4.42;
/** Moves edge decoration from the drawn office to one of another size: past the edge it keeps its distance, along the edge it spreads. */
export const edgePlacement = (halfX: number, halfZ: number) => (x: number, z: number): readonly [number, number] => {
  const out = (v: number, half: number) => (Math.abs(v) > 4 ? v + Math.sign(v) * (half - DRAWN_HALF) : (v * half) / DRAWN_HALF);
  return [out(x, halfX), out(z, halfZ)];
};
