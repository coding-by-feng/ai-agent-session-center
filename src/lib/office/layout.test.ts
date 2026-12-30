import { describe, expect, it } from 'vitest';
import { MAX_PODIUMS } from './areas';
import { CENTRAL_ID, GARDEN_SIZE, MAX_DESKS, NOOK_W, WORKING_ID, officeLayout, type Box, type OfficeInput, type RoomInput } from './layout';

const ids = (name: string, n: number) => Array.from({ length: n }, (_, i) => `${name}-${i}`);
const room = (id: string, n: number, subs: number[] = [], away = 0): RoomInput => ({
  id,
  name: id,
  groups: [
    { id, name: id, ids: ids(id, n - away), seats: n },
    ...subs.map((k, s) => ({ id: `${id}.${s}`, name: `sub ${s}`, ids: ids(`${id}.${s}`, k) })),
  ],
});
const office = (rooms: RoomInput[], centrals = 0, working: Record<string, number> = {}): OfficeInput => ({
  rooms,
  central: { name: 'Central', ids: ids('hq', centrals) },
  working: { name: 'Working', blocks: Object.entries(working).map(([id, n]) => ({ id, name: id, ids: ids(`w-${id}`, n) })) },
});
/** Like a real workspace: 38 sessions in eight rooms, three of them empty. */
const real = (away = 0) => [room('aasc', 2, [0], Math.min(away, 1)), room('kt', 12, [0]), room('sb', 0, [0]), room('ex', 0), room('xc', 12, [0], away), room('un', 5), room('tp', 1), room('zoe', 0)];
const inside = (r: Box, x: number, z: number) => Math.abs(x - r.x) <= r.w / 2 && Math.abs(z - r.z) <= r.d / 2;
const apart = (p: Box, q: Box) => Math.abs(p.x - q.x) >= (p.w + q.w) / 2 - 1e-6 || Math.abs(p.z - q.z) >= (p.d + q.d) / 2 - 1e-6;
const of = (o: ReturnType<typeof officeLayout>, id: string) => o.rooms.find((r) => r.id === id)!;

describe('officeLayout', () => {
  it('gives every session one desk in its own room, and no other desk', () => {
    const o = officeLayout(office([room('a', 3), room('b', 0), room('c', 11)]));
    expect(o.desks.map((d) => d.id).sort()).toEqual([...ids('a', 3), ...ids('c', 11)].sort());
    for (const d of o.desks) expect(inside(of(o, d.roomId), d.x, d.z)).toBe(true);
  });

  it('never lets two rooms, an area or the garden overlap, or leave the office', () => {
    const inputs = [office([]), office([room('a', 1)]), office(real(), 6, { xc: 3 }), office(Array.from({ length: 8 }, (_, i) => room(`r${i}`, 5 + i)), 12, { r0: 9, r1: 9, r2: 1 }), office([room('a', 80), room('b', 60)], 1), { rooms: [room('a', 2)] }];
    for (const input of inputs) {
      const o = officeLayout(input);
      const boxes = [...o.rooms, o.garden];
      boxes.forEach((p, i) => {
        boxes.slice(i + 1).forEach((q) => expect(apart(p, q)).toBe(true));
        expect(Math.abs(p.x) + p.w / 2).toBeLessThanOrEqual(o.half[0] + 1e-6);
        expect(Math.abs(p.z) + p.d / 2).toBeLessThanOrEqual(o.half[1] + 1e-6);
      });
    }
  });

  it('keeps desks a full step apart, in rooms and in Working', () => {
    const o = officeLayout(office([room('a', 25, [3, 4])], 0, { a: 3, b: 9, c: 2 }));
    o.desks.forEach((p, i) => o.desks.slice(i + 1).forEach((q) => expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThan(1.8)));
  });

  it('gives a room with a purpose a strip for its furniture that no desk stands in, and its name stays clear', () => {
    const o = officeLayout(office([{ ...room('lab', 5, [2]), purpose: 'testing' }, room('b', 9), { ...room('spare', 0), purpose: 'parked' }]));
    const nook = o.nooks.find((n) => n.roomId === 'lab')!;
    const lab = of(o, 'lab');
    expect(nook).toMatchObject({ purpose: 'testing', small: false });
    expect(nook.d).toBeGreaterThan(1.6);
    expect(inside(lab, nook.x - NOOK_W / 2, nook.z - nook.d / 2) && inside(lab, nook.x + NOOK_W / 2, nook.z + nook.d / 2 + 0.5)).toBe(true);
    for (const d of o.desks.filter((x) => x.roomId === 'lab')) expect(d.x - 0.71).toBeGreaterThan(nook.x + NOOK_W / 2 - 0.01);
    // It ends before the sub-room, whose name stands at the left wall.
    expect(nook.z + nook.d / 2).toBeLessThanOrEqual(o.dividers.find((x) => x.roomId === 'lab')!.z);
    const small = o.nooks.find((n) => n.roomId === 'spare')!;
    expect(small.small && inside(of(o, 'spare'), small.x, small.z)).toBe(true);
    expect(o.nooks).toHaveLength(2);
  });

  it('knows where the next one would sit: a real place in the room, a step from every desk', () => {
    const o = officeLayout(office([room('a', 5, [1]), room('full', 4), room('away', 3, [], 2)]));
    for (const f of o.free) {
      const home = of(o, f.groupId.split('.')[0]);
      expect(inside(home, f.x, f.z)).toBe(true);
      for (const d of o.desks) expect(Math.hypot(d.x - f.x, d.z - f.z)).toBeGreaterThan(1.8);
    }
    expect(o.free.some((f) => f.groupId === 'away')).toBe(true);
  });

  it('puts Central and Working side by side with rooms behind and in front', () => {
    const o = officeLayout(office(real(), 6, { xc: 2 }));
    const [central, working] = [of(o, CENTRAL_ID), of(o, WORKING_ID)];
    expect(central.z).toBeCloseTo(working.z);
    expect(central.x).toBeLessThan(working.x);
    const full = o.rooms.filter((r) => r.kind === 'room');
    expect(full.some((r) => r.z < central.z)).toBe(true);
    expect(full.some((r) => r.z > central.z)).toBe(true);
    expect(of(o, 'xc').z).toBeLessThan(central.z);
  });

  it('gives empty rooms one thin strip at the very front', () => {
    const o = officeLayout(office(real(), 6));
    const empty = o.rooms.filter((r) => r.kind === 'empty');
    expect(empty.map((r) => r.id)).toEqual(['sb', 'ex', 'zoe']);
    for (const r of empty) {
      expect(r.z + r.d / 2).toBeCloseTo(o.half[1]);
      expect(r.d).toBeLessThan(2);
    }
  });

  it('keeps every wall where it is while a few sessions work in the middle', () => {
    const walls = (o: ReturnType<typeof officeLayout>) => o.rooms.map(({ id, x, z, w, d }) => ({ id, x, z, w, d }));
    const quiet = officeLayout(office(real(), 6));
    const busy = officeLayout(office(real(4), 6, { aasc: 1, xc: 4 }));
    expect(walls(busy)).toEqual(walls(quiet));
  });

  it('grows Working when more sessions are busy than it was built for', () => {
    const few = officeLayout(office(real(), 6, { xc: 1 }));
    const many = officeLayout(office(real(12), 6, { xc: 12, kt: 12 }));
    expect(of(many, WORKING_ID).d).toBeGreaterThan(of(few, WORKING_ID).d);
    for (const d of many.desks.filter((x) => x.roomId === WORKING_ID)) expect(inside(of(many, WORKING_ID), d.x, d.z)).toBe(true);
  });

  it('names each project in front of its desks in Working, and none that has nobody there', () => {
    const o = officeLayout(office(real(3), 0, { aasc: 1, sb: 0, xc: 2 }));
    expect(o.signs.map((s) => s.name)).toEqual(['aasc', 'xc']);
    for (const s of o.signs) for (const d of o.desks.filter((x) => x.roomId === WORKING_ID && x.groupId === s.id)) {
      expect(s.z).toBeGreaterThan(d.z);
      expect(Math.abs(d.x - s.x)).toBeLessThanOrEqual(s.w / 2);
    }
  });

  it('stands every central on its own plinth inside Central, the main one in the middle', () => {
    for (const n of [1, 2, 3, 6, 7, 8, MAX_PODIUMS]) {
      const o = officeLayout(office(real(), n));
      expect(o.podiums.map((p) => p.id)).toEqual(ids('hq', n));
      expect(o.podiums.filter((p) => p.main).map((p) => p.id)).toEqual(['hq-0']);
      o.podiums.forEach((p, i) => {
        expect(inside(of(o, CENTRAL_ID), p.x, p.z)).toBe(true);
        o.podiums.slice(i + 1).forEach((q) => expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThan(1.4)); // a side plinth is 1.28 across
      });
    }
  });

  it('has no Central without a central, and no Working in a small view', () => {
    expect(officeLayout(office([room('a', 2)])).rooms.map((r) => r.id)).toEqual([WORKING_ID, 'a']);
    expect(officeLayout({ rooms: [room('a', 2)] }).rooms.map((r) => r.id)).toEqual(['a']);
  });

  it('keeps the garden its own size, in the front row of rooms', () => {
    const o = officeLayout(office(real(), 6));
    expect(o.garden.w).toBeCloseTo(GARDEN_SIZE);
    expect(o.garden.x + o.garden.w / 2).toBeCloseTo(o.half[0]);
  });

  it('sets a sub-room off inside its parent with a divider, in its own rows', () => {
    const o = officeLayout(office([room('a', 2, [3])]));
    expect(o.dividers.map((d) => d.name)).toEqual(['sub 0']);
    for (const d of o.desks) expect(d.id.startsWith('a.0') ? d.z > o.dividers[0].z : d.z < o.dividers[0].z).toBe(true);
  });

  it(`draws at most ${MAX_DESKS} desks, whoever works first`, () => {
    const o = officeLayout(office([room('a', 80), room('b', 60)], MAX_PODIUMS + 2, { a: 5 }));
    expect(o.desks).toHaveLength(MAX_DESKS);
    expect(o.desks.filter((d) => d.roomId === WORKING_ID)).toHaveLength(5);
    expect(o.hidden).toBe(45 + 2);
  });

  it('is the same office for the same sessions', () => {
    expect(officeLayout(office(real(), 6, { xc: 3 }))).toEqual(officeLayout(office(real(), 6, { xc: 3 })));
  });
});
