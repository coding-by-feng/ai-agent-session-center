/**
 * What the camera sees and where every robot stands right now: plain values shared by the 3D view, the labels over it
 * and the mouse. The DOM side aims `target`; the 3D side moves `view` towards it once a frame and tells the listeners.
 */
import { azimuthOf, ease, type OfficeViewState, type RobotSpot, type Size } from '@/lib/office/view';

export interface OfficeStage {
  view: OfficeViewState;
  target: OfficeViewState;
  size: Size;
  /** Where each robot stands, desk or podium, updated as it slides. */
  spots: Map<string, RobotSpot>;
  /** Called after every frame. */
  onFrame: (() => void) | null;
}

export const createStage = (): OfficeStage => {
  const view: OfficeViewState = { x: 0, z: 0, zoom: 60, az: azimuthOf(0) };
  return { view, target: view, size: { width: 1, height: 1 }, spots: new Map(), onFrame: null };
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
