/**
 * Who is still on stage. A session that goes keeps its desk for a short goodbye: the robot waves, the desk shrinks away,
 * and only then do its neighbours slide together. With reduced motion it is gone at once. Pure; the scene calls it when
 * the sessions change and once more when a goodbye is over.
 */
export const LEAVE_MS = 1900;
/** The last part of the goodbye, in which desk and robot shrink. */
export const SHRINK_MS = 400;

export interface Seat { /** The room, or the sub-room inside it. */ roomId: string; index: number }
export interface Leaver<P> { person: P; seat: Seat; leftAt: number }
export interface Roster<P extends { id: string }> {
  people: readonly P[];
  seats: ReadonlyMap<string, Seat>;
  leaving: ReadonlyArray<Leaver<P>>;
}

/** Someone in the office. `replaces` is the id the same session had until now: nobody left, so nobody waves. */
export interface OnStage { id: string; replaces?: string }

export function nextRoster<P extends OnStage>(
  prev: Roster<P> | null, people: readonly P[], seats: ReadonlyMap<string, Seat>, now: number, reducedMotion: boolean,
): Roster<P> {
  if (!prev) return { people, seats, leaving: [] };
  const here = new Set(people.flatMap((p) => (p.replaces ? [p.id, p.replaces] : [p.id])));
  const still = prev.leaving.filter((l) => !here.has(l.person.id) && now - l.leftAt < LEAVE_MS);
  const known = new Set(still.map((l) => l.person.id));
  const gone = prev.people.filter((p) => !here.has(p.id) && !known.has(p.id)).flatMap((person) => {
    const seat = prev.seats.get(person.id);
    return seat ? [{ person, seat, leftAt: now }] : [];
  });
  const leaving = reducedMotion ? [] : [...still, ...gone];
  const same = prev.people === people && prev.seats === seats && leaving.length === prev.leaving.length && gone.length === 0;
  return same ? prev : { people, seats, leaving };
}

/** Each room's robots in order, a leaving one still at its old place between its neighbours. */
export function rosterPeople<P extends { id: string }>(roster: Roster<P>): Map<string, string[]> {
  const rooms = new Map<string, string[]>();
  const listOf = (roomId: string) => rooms.get(roomId) ?? [];
  for (const { id } of roster.people) {
    const seat = roster.seats.get(id);
    if (seat) rooms.set(seat.roomId, [...listOf(seat.roomId), id]);
  }
  for (const [roomId, ids] of rooms) rooms.set(roomId, [...ids].sort((a, b) => roster.seats.get(a)!.index - roster.seats.get(b)!.index));
  for (const { person, seat } of [...roster.leaving].sort((a, b) => a.seat.index - b.seat.index)) {
    const ids = listOf(seat.roomId);
    rooms.set(seat.roomId, [...ids.slice(0, seat.index), person.id, ...ids.slice(seat.index)]);
  }
  return rooms;
}
