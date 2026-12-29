import { describe, expect, it } from 'vitest';
import { COURT_SIZE, MAX_DESKS, officeLayout, roomSize, type RoomInput } from './layout';

const room = (id: string, n: number, subs: number[] = []): RoomInput => ({
  id,
  name: id,
  groups: [
    { id, name: id, ids: Array.from({ length: n }, (_, i) => `${id}-${i}`) },
    ...subs.map((k, s) => ({ id: `${id}.${s}`, name: `sub ${s}`, ids: Array.from({ length: k }, (_, i) => `${id}.${s}-${i}`) })),
  ],
});
const inside = (r: { x: number; z: number; w: number; d: number }, x: number, z: number) =>
  Math.abs(x - r.x) <= r.w / 2 && Math.abs(z - r.z) <= r.d / 2;

describe('officeLayout', () => {
  it('gives every session one desk in its own room, and no other desk', () => {
    const o = officeLayout([room('a', 3), room('b', 0), room('c', 11)]);
    expect(o.desks.map((d) => d.id).sort()).toEqual([...room('a', 3).groups[0].ids, ...room('c', 11).groups[0].ids].sort());
    for (const d of o.desks) expect(inside(o.rooms.find((r) => r.id === d.roomId)!, d.x, d.z)).toBe(true);
  });

  it('keeps an empty room, small and without a desk', () => {
    const o = officeLayout([room('empty', 0)]);
    expect(o.rooms).toHaveLength(1);
    expect(o.desks).toHaveLength(0);
    expect(roomSize([0])[0]).toBeLessThan(roomSize([4])[0]);
  });

  it('grows a room with its sessions and shrinks it again', () => {
    const size = (n: number) => roomSize([n])[0] * roomSize([n])[1];
    expect(size(9)).toBeGreaterThan(size(4));
    expect(size(4)).toBeGreaterThan(size(1));
    expect(officeLayout([room('a', 4)])).toEqual(officeLayout([room('a', 4)]));
  });

  it('never lets two rooms, or a room and the court, overlap', () => {
    for (const list of [[room('a', 1)], [room('a', 3), room('b', 3), room('c', 2)], Array.from({ length: 8 }, (_, i) => room(`r${i}`, 12 + i))]) {
      const o = officeLayout(list);
      const boxes = [...o.rooms, o.court];
      boxes.forEach((p, i) => boxes.slice(i + 1).forEach((q) => {
        const apart = Math.abs(p.x - q.x) >= (p.w + q.w) / 2 - 1e-6 || Math.abs(p.z - q.z) >= (p.d + q.d) / 2 - 1e-6;
        expect(apart).toBe(true);
      }));
    }
  });

  it('keeps desks a full step apart', () => {
    const o = officeLayout([room('a', 25, [3, 4])]);
    o.desks.forEach((p, i) => o.desks.slice(i + 1).forEach((q) => expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThan(1.8)));
  });

  it('puts the court in the front corner', () => {
    const o = officeLayout([room('a', 3), room('b', 3), room('c', 2)]);
    expect(o.court.x + o.court.w / 2).toBeCloseTo(o.half[0]);
    expect(o.court.z + o.court.d / 2).toBeCloseTo(o.half[1]);
    expect(o.court.w).toBeGreaterThanOrEqual(COURT_SIZE);
  });

  it('sets a sub-room off inside its parent with a divider, in its own rows', () => {
    const o = officeLayout([room('a', 2, [3])]);
    expect(o.rooms).toHaveLength(1);
    expect(o.dividers).toHaveLength(1);
    const { z } = o.dividers[0];
    expect(o.dividers[0].name).toBe('sub 0');
    for (const d of o.desks) expect(d.id.startsWith('a.0') ? d.z > z : d.z < z).toBe(true);
  });

  it(`draws at most ${MAX_DESKS} desks`, () => {
    const o = officeLayout([room('a', 80), room('b', 60)]);
    expect(o.desks).toHaveLength(MAX_DESKS);
    expect(o.hidden).toBe(40);
  });

  it('works with no room at all', () => {
    const o = officeLayout([]);
    expect(o.rooms).toHaveLength(0);
    expect(o.half.every(Number.isFinite)).toBe(true);
  });
});
