/**
 * How a robot holds itself, as plain angles: it types while it works, raises an arm when it needs you, stands and waves
 * when it has finished or is leaving, and rests with its eyes shut when idle. `motion` 0 (reduced motion, or the
 * animation slider at zero) holds the pose still.
 */
import type { OfficeKind, ToolKind } from './people';

export type PoseKind = OfficeKind | 'leaving';
export interface PoseInput { kind: PoseKind; tool: ToolKind; thinking: boolean; /** Seconds. */ t: number; phase: number; motion: number }
/** Arm angles: forward, turned in, and out to the side (3 is straight up). */
export type ArmPose = [number, number, number];
export interface Pose {
  /** 0 seated at the desk, 1 on its feet. */
  stand: number;
  armL: ArmPose;
  armR: ArmPose;
  /** Head: nod, turn, tilt. */
  head: ArmPose;
  bob: number;
  asleep: boolean;
}

function working({ tool, thinking, t, phase, motion }: PoseInput): Pose {
  const wave = (hz: number, size: number, shift = 0) => Math.sin(t * hz + phase + shift) * size * motion || 0;
  const pose = { stand: 0, bob: wave(1.4, 0.006), asleep: false };
  if (thinking) return { ...pose, armL: [0.4 + wave(0.6, 0.04), 0, 0.12], armR: [1.75 + wave(1.8, 0.06), 0, -0.1], head: [-0.06, wave(0.5, 0.12), 0.1 + wave(0.5, 0.04)] };
  switch (tool) {
    case 'read': return { ...pose, armL: [0.85 + wave(5, 0.04), 0, 0.12], armR: [0.85 - wave(5, 0.04), 0, 0.12], head: [0.04, wave(2.2, 0.28), 0] };
    case 'bash': return { ...pose, armL: [0.7 + wave(4, 0.05), 0, 0.12], armR: [1.2 + wave(3, 0.08), 0, 0.12], head: [0.05, 0.12, wave(0.8, 0.03)] };
    case 'task': return { ...pose, armL: [1.3 + wave(1.6, 0.1), 0, 0.35], armR: [1.3 - wave(1.6, 0.1), 0, 0.35], head: [-0.03, wave(0.8, 0.16), 0] };
    default: return { ...pose, armL: [1.05 + wave(13, 0.13), 0, 0.12], armR: [1.05 - wave(13, 0.13, 0.7), 0, 0.12], head: [0.05 + wave(1.1, 0.02), 0, wave(0.8, 0.025)] };
  }
}

export function poseFor(input: PoseInput): Pose {
  const { kind, t, phase, motion } = input;
  const wave = (hz: number, size: number) => Math.sin(t * hz + phase) * size * motion || 0;
  switch (kind) {
    case 'working': return working(input);
    case 'allow': return { stand: 0, armL: [0.8, 0, 0.12], armR: [0, 0, 2.75 + wave(5, 0.16)], head: [-0.05, 0, -0.07 + wave(2.5, 0.04)], bob: Math.abs(wave(2.5, 0.025)), asleep: false };
    case 'question': return { stand: 0, armL: [0.8, 0, 0.12], armR: [0, 0, 2.75 + wave(2, 0.08)], head: [-0.05, 0, 0.12 + wave(1, 0.04)], bob: wave(1.4, 0.008), asleep: false };
    case 'done':
    case 'leaving': {
      const fast = kind === 'leaving' ? 9 : 4.5;
      return { stand: 1, armL: [0.1, 0, 0.3], armR: [0, 0, 2.4 + wave(fast, 0.3)], head: [-0.05, 0, -0.07 + wave(1.2, 0.04)], bob: Math.abs(wave(2, 0.02)), asleep: false };
    }
    case 'idle': return { stand: 0, armL: [0.35, 0, 0.1], armR: [0.35, 0, 0.1], head: [0.14 + wave(1.1, 0.025), 0, 0.1], bob: wave(1.1, 0.01), asleep: true };
  }
}
