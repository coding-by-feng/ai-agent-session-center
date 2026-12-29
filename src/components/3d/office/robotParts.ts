/**
 * The six robot models as a handful of merged pieces each: body, head, two arms and what lights up in the face. The
 * 'robot' is the one from the logo; the other five keep the shapes they had, scaled to sit at the same desks.
 */
import * as THREE from 'three';
import { getModelDef } from '@/lib/robot3DModels';
import type { RobotModelType } from '@/lib/robotModelMeta';
import { Builder, type V3 } from './builder';

export interface RobotParts {
  body: THREE.BufferGeometry;
  head: THREE.BufferGeometry;
  armL: THREE.BufferGeometry | null;
  armR: THREE.BufferGeometry | null;
  /** Lights in the face, in the mood's colour: open, and shut while it rests. */
  eyes: THREE.BufferGeometry;
  shut: THREE.BufferGeometry;
  mouth: THREE.BufferGeometry | null;
  neck: V3;
  shoulderL: V3;
  shoulderR: V3;
}

const TRIM = '#ff9100';
const FACE = '#0b1830';
const PAINT = '#ffffff';
const TINT = { tint: true } as const;

function piece(make: (b: Builder) => void): THREE.BufferGeometry {
  const b = new Builder();
  b.fixed(() => make(b));
  return b.bake(true).solid ?? new THREE.BufferGeometry();
}

/** The logo's robot. */
function logoRobot(): RobotParts {
  const arm = () => piece((b) => {
    b.capsule(0.062, 0.17, [0, -0.12, 0], PAINT, TINT);
    b.ball(0.082, [0, -0.25, 0], TRIM);
  });
  return {
    body: piece((b) => {
      for (const x of [-0.11, 0.11]) b.soft([0.16, 0.12, 0.22], 0.05, [x, 0.06, 0.03], TRIM);
      b.soft([0.42, 0.4, 0.32], 0.13, [0, 0.32, 0], PAINT, TINT);
      b.ball(0.055, [0, 0.34, 0.16], PAINT, { s: [1, 1, 0.55] });
      b.cyl(0.09, 0.11, 0.1, [0, 0.54, 0], FACE, { seg: 20 });
    }),
    head: piece((b) => {
      b.soft([0.62, 0.5, 0.5], 0.17, [0, 0.25, 0], PAINT, TINT);
      b.soft([0.5, 0.34, 0.08], 0.035, [0, 0.245, 0.235], FACE);
      for (const x of [-0.32, 0.32]) b.cyl(0.1, 0.1, 0.07, [x, 0.25, 0], TRIM, { r: [0, 0, Math.PI / 2], seg: 24 });
      b.cyl(0.02, 0.026, 0.13, [0, 0.55, 0], FACE);
      b.ball(0.075, [0, 0.65, 0], TRIM);
    }),
    armL: arm(),
    armR: arm(),
    eyes: piece((b) => { for (const x of [-0.115, 0.115]) b.capsule(0.043, 0.035, [x, 0.285, 0.277], PAINT, { s: [1, 1, 0.35] }); }),
    shut: piece((b) => { for (const x of [-0.115, 0.115]) b.box([0.1, 0.022, 0.03], [x, 0.265, 0.277], PAINT); }),
    mouth: piece((b) => b.add('smile', () => new THREE.TorusGeometry(0.075, 0.0165, 8, 20, Math.PI * 0.8), [0, 0.2, 0.279], PAINT, { r: [0, 0, Math.PI * 1.1], s: [1, 0.8, 0.6] })),
    neck: [0, 0.58, 0],
    shoulderL: [-0.25, 0.45, 0],
    shoulderR: [0.25, 0.45, 0],
  };
}

/** The other models were drawn standing on legs they no longer have: this brings them down to the chair. */
const DROP = 0.5;
/** The spider is low-built: it needs less bringing down, or only its antenna clears the desk. */
const SPIDER_DROP = 0.24;
const CLAY = '#e4eaf2';
const SHADE = '#6b7890';
const DEFAULT_HEAD = new THREE.BoxGeometry(0.28, 0.24, 0.26);
const DEFAULT_TORSO = new THREE.BoxGeometry(0.32, 0.38, 0.2);
const DEFAULT_ARM = new THREE.BoxGeometry(0.08, 0.26, 0.08);

/** A model's own shape: its boxes get rounded corners, its balls more sides. */
function shape(b: Builder, geometry: THREE.BufferGeometry, p: V3, color: string, tint = false): void {
  if (geometry instanceof THREE.BoxGeometry) {
    const { width, height, depth } = geometry.parameters;
    b.soft([width, height, depth], Math.min(width, height, depth) * 0.28, p, color, { tint });
  } else if (geometry instanceof THREE.SphereGeometry) b.ball(geometry.parameters.radius, p, color, { tint });
  else b.add(geometry.uuid, () => geometry.clone(), p, color, { tint });
}

/** The drone's arms were wings: hung from the shoulder like the others, they can type and wave. */
function hanging(arm: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!(arm instanceof THREE.BoxGeometry)) return arm;
  const { width, height, depth } = arm.parameters;
  return width > height ? new THREE.BoxGeometry(height, width, depth) : arm;
}

/** How far the front of a head is from its middle. */
function front(head: THREE.BufferGeometry): number {
  if (head instanceof THREE.BoxGeometry) return head.parameters.depth / 2;
  return head instanceof THREE.SphereGeometry ? head.parameters.radius : 0;
}

function modelRobot(type: RobotModelType): RobotParts {
  const def = getModelDef(type);
  const drop = type === 'spider' ? SPIDER_DROP : DROP;
  const down = (p: V3): V3 => [p[0], p[1] - drop, p[2]];
  const neck = down(def.head.position ?? [0, 1.32, 0]);
  const torso = down(def.torso.position ?? [0, 0.87, 0]);
  const torsoShape = def.torso.geometry ?? DEFAULT_TORSO;
  const shoulderL = down(def.armL.position ?? [-0.21, 1.07, 0]);
  const shoulderR = down(def.armR.position ?? [0.21, 1.07, 0]);
  const arm = (part: typeof def.armL) => (part.visible === false ? null : piece((b) => {
    b.ball(0.045, [0, 0, 0], SHADE);
    shape(b, hanging(part.geometry ?? DEFAULT_ARM), [0, -0.18, 0], PAINT, true);
  }));
  const box = torsoShape instanceof THREE.BoxGeometry ? torsoShape.parameters : null;
  const headShape = def.head.geometry ?? DEFAULT_HEAD;
  const half = (g: THREE.BufferGeometry): number => { g.computeBoundingBox(); return (g.boundingBox!.max.y - g.boundingBox!.min.y) / 2; };
  /** Some heads were drawn clear of the body; seen from above that reads as cut off, so a neck fills it. */
  const [chin, collar] = [neck[1] - half(headShape), torso[1] + half(torsoShape)];
  // The visor sits on the front of the head, whatever its depth.
  const face = Math.max(0.13, front(headShape) + 0.008);
  return {
    body: piece((b) => {
      shape(b, torsoShape, torso, CLAY);
      // A band in the agent's colour; round the bottom of a round body.
      if (box) b.soft([box.width + 0.02, box.height * 0.34, box.depth + 0.02], 0.02, [torso[0], torso[1] - box.height * 0.2, torso[2]], PAINT, TINT);
      else if (torsoShape instanceof THREE.SphereGeometry) {
        const { radius } = torsoShape.parameters;
        b.add(`bowl${radius}`, () => new THREE.SphereGeometry(radius * 1.02, 32, 12, 0, Math.PI * 2, Math.PI * 0.6, Math.PI * 0.4), torso, PAINT, TINT);
      }
      if (chin > collar) b.cyl(0.055, 0.065, chin - collar + 0.06, [neck[0], (chin + collar) / 2, neck[2]], SHADE);
      b.ball(0.036, [torso[0], torso[1] + 0.04, torso[2] + (box ? box.depth / 2 : 0.21)], PAINT, TINT);
    }),
    head: piece((b) => {
      shape(b, headShape, [0, 0, 0], CLAY);
      b.soft([0.24, 0.095, 0.03], 0.012, [0, 0, face - 0.008], FACE);
      b.cyl(0.009, 0.009, 0.14, [0.05, 0.2, 0], SHADE);
      b.ball(0.028, [0.05, 0.28, 0], PAINT, TINT);
    }),
    armL: arm(def.armL),
    armR: arm(def.armR),
    eyes: piece((b) => b.soft([0.21, 0.06, 0.02], 0.009, [0, 0, face + 0.006], PAINT)),
    shut: piece((b) => b.soft([0.21, 0.016, 0.02], 0.007, [0, -0.012, face + 0.006], PAINT)),
    mouth: null,
    neck,
    shoulderL,
    shoulderR,
  };
}

const made = new Map<RobotModelType, RobotParts>();
/** One set per model for the whole app; there are six, so they are kept. */
export function robotParts(type: RobotModelType): RobotParts {
  const kept = made.get(type);
  if (kept) return kept;
  const parts = type === 'robot' ? logoRobot() : modelRobot(type);
  made.set(type, parts);
  return parts;
}
/** As `releaseMaterials`: the shapes stay, the graphics card's copies go. */
export function releaseRobotParts(): void {
  for (const { body, head, armL, armR, eyes, shut, mouth } of made.values()) for (const piece of [body, head, armL, armR, eyes, shut, mouth]) piece?.dispose();
}
/** How large a model is drawn next to the logo's robot. */
export const MODEL_SCALE: Readonly<Record<RobotModelType, number>> = { robot: 1.12, mech: 1.3, drone: 1.4, spider: 1.45, orb: 1.4, tank: 1.35 };
