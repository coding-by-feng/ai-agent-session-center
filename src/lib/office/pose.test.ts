import { describe, expect, it } from 'vitest';
import { poseFor, type PoseInput } from './pose';

const base: PoseInput = { kind: 'working', tool: 'write', t: 1, phase: 0, motion: 1, thinking: false };
const pose = (over: Partial<PoseInput>) => poseFor({ ...base, ...over });

describe('poseFor', () => {
  it('types while working: seated, both hands forward and moving', () => {
    const [a, b] = [pose({ t: 1 }), pose({ t: 1.1 })];
    expect(a.stand).toBe(0);
    expect(a.armL[0]).toBeGreaterThan(0.6);
    expect(a.armL[0]).not.toBe(b.armL[0]);
  });
  it('raises one arm when it needs you', () => {
    for (const kind of ['allow', 'question'] as const) expect(pose({ kind }).armR[2]).toBeGreaterThan(2);
    expect(pose({ kind: 'idle' }).armR[2]).toBeLessThan(1);
  });
  it('stands and waves when it is done, and when it leaves', () => {
    for (const kind of ['done', 'leaving'] as const) {
      expect(pose({ kind }).stand).toBe(1);
      expect(pose({ kind }).armR[2]).toBeGreaterThan(2);
    }
  });
  it('rests with its eyes shut when idle', () => {
    expect(pose({ kind: 'idle' })).toMatchObject({ stand: 0, asleep: true });
  });
  it('holds still with motion off', () => {
    for (const kind of ['working', 'allow', 'done', 'idle'] as const) expect(pose({ kind, motion: 0, t: 3 })).toEqual(pose({ kind, motion: 0, t: 8 }));
  });
});
