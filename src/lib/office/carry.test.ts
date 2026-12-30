import { describe, expect, it } from 'vitest';
import { carriedTo, dropFor, grab, placeAt, placesOf, sameDrop } from './carry';
import { CENTRAL_ID, WORKING_ID, officeLayout, type RoomInput } from './layout';
import { NO_ROOM_ID } from './people';
import { azimuthOf, project, zoomAt } from './view';

const ids = (name: string, n: number) => Array.from({ length: n }, (_, i) => `${name}-${i}`);
const room = (id: string, n: number, sub = -1): RoomInput => ({
  id, name: id, groups: [{ id, name: id, ids: ids(id, n) }, ...(sub < 0 ? [] : [{ id: `${id}.sub`, name: `${id} sub`, ids: ids(`${id}.sub`, sub) }])],
});
const layout = officeLayout({
  rooms: [room('a', 4, 3), room('b', 2), room('empty', 0), room(NO_ROOM_ID, 1)],
  central: { name: 'Central', ids: ['hq'] },
  working: { name: 'Working', blocks: [{ id: 'w', name: 'a', ids: ['w-0'] }] },
});
const desk = (id: string) => layout.desks.find((d) => d.id === id)!;
const middle = (id: string) => layout.rooms.find((r) => r.id === id)!;

describe('carrying a robot', () => {
  it('keeps it where it was taken, and under the pointer when the view zooms', () => {
    const view = { x: 1, z: 2, zoom: 80, az: azimuthOf(0) };
    const size = { width: 900, height: 600 };
    const spot = { id: 's', x: 3, y: 0.35, z: 1, grow: 1 };
    const head = project(view, size, [3, 1.2, 1]);
    const held = grab(spot, view, size, head.x, head.y);
    const at = carriedTo(held, view, size);
    expect(at.x).toBeCloseTo(3);
    expect(at.z).toBeCloseTo(1);
    const nearer = carriedTo(held, zoomAt(view, size, head.x, head.y, 1.5), size);
    expect(Math.hypot(nearer.x - 3, nearer.z - 1)).toBeLessThan(0.01);
    expect(carriedTo({ ...held, x: held.x + 160 }, view, size).x).toBeGreaterThan(3.5);
  });

  it('finds the room, the sub-room or the area for nobody in particular under a desk', () => {
    for (const [id, place] of [['a-3', 'a'], ['a.sub-0', 'a.sub'], ['b-1', 'b'], [`${NO_ROOM_ID}-0`, null]] as const) {
      expect(placeAt(layout, desk(id).x, desk(id).z)?.roomId).toBe(place);
    }
    expect(placeAt(layout, middle('empty').x, middle('empty').z)?.roomId).toBe('empty');
  });

  it('puts nobody into Central, Working, the garden or the ground outside', () => {
    for (const id of [CENTRAL_ID, WORKING_ID]) expect(placeAt(layout, middle(id).x, middle(id).z)).toBeNull();
    expect(placeAt(layout, layout.garden.x, layout.garden.z)).toBeNull();
    expect(placeAt(layout, layout.half[0] + 1, 0)).toBeNull();
  });

  it('splits a room with a sub-room without a gap or an overlap', () => {
    const [own, sub] = placesOf(layout).filter((p) => p.roomId?.startsWith('a'));
    expect(own.box.z + own.box.d / 2).toBeCloseTo(sub.box.z - sub.box.d / 2);
    expect(own.box.d + sub.box.d).toBeCloseTo(middle('a').d);
  });

  it('says what letting go does', () => {
    const at = desk('b-0');
    expect(dropFor(layout, 'a', at, null)).toMatchObject({ type: 'room', place: { roomId: 'b', name: 'b' } });
    expect(dropFor(layout, 'b', at, null)).toEqual({ type: 'stay', name: 'b' });
    expect(dropFor(layout, null, desk(`${NO_ROOM_ID}-0`), null).type).toBe('stay');
    expect(dropFor(layout, 'a', at, null, false)).toEqual({ type: 'back' });
    expect(dropFor(layout, 'a', at, 'review')).toEqual({ type: 'new', purpose: 'review' });
    expect(dropFor(layout, 'a', at, 'plain')).toEqual({ type: 'new', purpose: null });
    expect(sameDrop(dropFor(layout, 'a', at, null), dropFor(layout, 'a', { ...at, x: at.x + 0.1 }, null))).toBe(true);
  });
});
