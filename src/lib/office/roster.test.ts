import { describe, expect, it } from 'vitest';
import { LEAVE_MS, nextRoster, rosterPeople, type Roster } from './roster';

const p = (id: string) => ({ id });
const seats = (ids: string[], room = 'r') => new Map(ids.map((id, i) => [id, { roomId: room, index: i }]));
const start = (ids: string[]): Roster<{ id: string }> => nextRoster(null, ids.map(p), seats(ids), 0, false);

describe('nextRoster', () => {
  it('keeps a robot that has gone for its goodbye, then lets it go', () => {
    const a = start(['a', 'b', 'c']);
    const b = nextRoster(a, [p('a'), p('c')], seats(['a', 'c']), 1000, false);
    expect(b.leaving.map((l) => [l.person.id, l.seat.index, l.leftAt])).toEqual([['b', 1, 1000]]);
    const c = nextRoster(b, [p('a'), p('c')], seats(['a', 'c']), 1000 + LEAVE_MS, false);
    expect(c.leaving).toEqual([]);
  });
  it('skips the goodbye when motion is reduced', () => {
    expect(nextRoster(start(['a', 'b']), [p('a')], seats(['a']), 1, true).leaving).toEqual([]);
  });
  it('takes back a robot that returns while it is leaving', () => {
    const b = nextRoster(start(['a']), [], seats([]), 5, false);
    expect(nextRoster(b, [p('a')], seats(['a']), 6, false).leaving).toEqual([]);
  });
  it('keeps the seat of a session that only changed its id: nobody waves, nobody sits twice', () => {
    const b = nextRoster(start(['a', 'b']), [p('a'), { id: 'b2', replaces: 'b' }], seats(['a', 'b2']), 5, false);
    expect(b.leaving).toEqual([]);
    expect(rosterPeople(b).get('r')).toEqual(['a', 'b2']);
  });
  it('gives the same roster back when nothing changed', () => {
    const a = start(['a']);
    expect(nextRoster(a, a.people, a.seats, 9, false)).toBe(a);
  });
});

describe('rosterPeople', () => {
  it('seats a leaving robot where it sat, so its neighbours slide only after', () => {
    const b = nextRoster(start(['a', 'b', 'c']), [p('a'), p('c')], seats(['a', 'c']), 1, false);
    expect(rosterPeople(b).get('r')).toEqual(['a', 'b', 'c']);
  });
});
