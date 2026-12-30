/**
 * What the camera sees and where every robot stands right now: plain values shared by the 3D view, the labels over it
 * and the mouse. The DOM side aims `target`; the 3D side moves `view` towards it once a frame and tells the listeners.
 */
import type { Carried } from '@/lib/office/carry';
import { azimuthOf, ease, type OfficeViewState, type RobotSpot, type Size } from '@/lib/office/view';

export interface OfficeStage {
  view: OfficeViewState;
  target: OfficeViewState;
  size: Size;
  /** Where each robot stands, desk or podium, updated as it slides. */
  spots: Map<string, RobotSpot>;
  /** The robot in the hand. Letting go or Escape clears it, and the robot goes home. */
  carried: Carried | null;
  /** Called after every frame. */
  listeners: Set<() => void>;
}

export const createStage = (): OfficeStage => {
  const view: OfficeViewState = { x: 0, z: 0, zoom: 60, az: azimuthOf(0) };
  return { view, target: view, size: { width: 1, height: 1 }, spots: new Map(), carried: null, listeners: new Set() };
};

export function aim(stage: OfficeStage, target: OfficeViewState, atOnce = false): void {
  stage.target = target;
  if (atOnce) stage.view = target;
}

/** Moves the view one frame on; false when it already stands still. */
export function advanceStage(stage: OfficeStage, dt: number): boolean {
  if (stage.view === stage.target) return false;
  const next = ease(stage.view, stage.target, dt);
  const { view, target } = stage;
  const arrived = next.x === target.x && next.z === target.z && next.zoom === target.zoom && next.az === target.az;
  stage.view = arrived ? target : next;
  return view !== stage.view;
}

/** Out of the hand: the robot glides back to its desk, or to a new one if its session has moved. */
export function letGo(stage: OfficeStage): void {
  stage.carried = null;
}

export function resize(stage: OfficeStage, { width, height }: Size): void {
  stage.size = { width: Math.max(1, width), height: Math.max(1, height) };
}

/** `listener` runs after every frame; returns how to stop it. */
export function onEveryFrame(stage: OfficeStage, listener: () => void): () => void {
  stage.listeners.add(listener);
  return () => { stage.listeners.delete(listener); };
}
