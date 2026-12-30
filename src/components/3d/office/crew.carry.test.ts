import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { azimuthOf, type RobotSpot } from '@/lib/office/view';
import { Crew, type CrewFrame, type CrewMember } from './crew';

let crew: Crew;
let spots: Map<string, RobotSpot>;
let t = 0;
const member = (over: Partial<CrewMember> = {}): CrewMember => ({
  person: { id: 's1', title: 'One', kind: 'idle', thinking: false, agent: 'claude', model: 'robot', tool: 'other', bubble: null, busy: false, isCentral: false, isGlobal: false, startedAt: 0 },
  x: 0, z: 0, side: 1, groupId: 'a', podium: null, leftAt: null, ...over,
});
const run = (seconds: number, over: Partial<CrewFrame> = {}) => {
  for (let i = 0; i < seconds * 60; i += 1) {
    t += 1 / 60;
    crew.update({ t, dt: 1 / 60, now: t * 1000, az: azimuthOf(0), zoom: 100, width: 800, height: 600, motion: 1, speed: 1, instant: false, selected: null, hovered: null, carried: null, ...over });
  }
  return spots.get('s1')!;
};

beforeEach(() => {
  spots = new Map();
  crew = new Crew(spots);
  crew.sync([member()]);
  run(1);
});
afterEach(() => crew.dispose());

describe('a carried robot', () => {
  it('leaves its desk for the hand, off the floor, and comes home when it is put back', () => {
    const home = { ...spots.get('s1')! };
    const held = run(0.6, { carried: { id: 's1', x: 5, z: 3 } });
    expect(held.x).toBeCloseTo(5, 1);
    expect(held.z).toBeCloseTo(3, 1);
    expect(held.y).toBeGreaterThan(0.3);
    const back = run(1.5);
    expect(back.x).toBeCloseTo(home.x, 1);
    expect(back.z).toBeCloseTo(home.z, 1);
    expect(back.y).toBeCloseTo(home.y, 1);
  });

  it('goes from the hand to its desk in the other room, whole all the way', () => {
    run(0.6, { carried: { id: 's1', x: 5, z: 3 } });
    crew.sync([member({ x: 6, z: 4, groupId: 'b' })]);
    const first = { ...run(1 / 60) };
    expect(Math.hypot(first.x - 5, first.z - 3)).toBeLessThan(0.6);
    expect(first.grow).toBe(1);
    const there = run(1.5);
    expect(there.x).toBeCloseTo(6, 1);
    expect(there.z).toBeCloseTo(4 - 0.6, 1);
  });
});
