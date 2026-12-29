/**
 * The sessions as the office shows them: who is in, at which desk, and who is just leaving. Reads the stores in the DOM
 * layer; the Canvas gets plain values.
 */
import { useEffect, useMemo, useState } from 'react';
import { parentSessionId } from '@/lib/office/links';
import { officeLayout, type OfficeLayout, type RoomInput } from '@/lib/office/layout';
import { centralOf, officePeople, officeRooms, type OfficePerson } from '@/lib/office/people';
import { LEAVE_MS, nextRoster, rosterPeople, type Roster, type Seat } from '@/lib/office/roster';
import { PALETTE } from '@/lib/robotPalette';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore } from '@/stores/roomStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type { CrewMember } from './crew';
import type { CrewLink } from './helperLines';
import { PODIUM } from './shell';

const PODIUM_ID = '__podium__';

/** The same list object for as long as what it says is the same. */
function useSteady<T>(value: T): T {
  const key = JSON.stringify(value);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is the value
  return useMemo(() => value, [key]);
}

function useRoster(people: readonly OfficePerson[], rooms: readonly RoomInput[], still: boolean): Roster<OfficePerson> | null {
  const [roster, setRoster] = useState<Roster<OfficePerson> | null>(null);
  const seats = useMemo(() => {
    const all = new Map<string, Seat>(rooms.flatMap((r) => r.groups.flatMap((g) => g.ids.map((id, index) => [id, { roomId: g.id, index }] as const))));
    const central = centralOf(people);
    return central ? all.set(central.id, { roomId: PODIUM_ID, index: 0 }) : all;
  }, [rooms, people]);
  useEffect(() => {
    const step = () => setRoster((prev) => nextRoster(prev, people, seats, performance.now(), still));
    step();
    // Once a goodbye is over its desk goes and the neighbours close up.
    const timer = setTimeout(step, LEAVE_MS + 20);
    return () => clearTimeout(timer);
  }, [people, seats, still]);
  return roster;
}

export interface OfficeCrew {
  layout: OfficeLayout;
  members: CrewMember[];
  links: CrewLink[];
  /** Everyone still in, for the counts. */
  people: readonly OfficePerson[];
}

export function useOfficeCrew(only: ReadonlySet<string> | undefined, noRoomName: string, reducedMotion: boolean): OfficeCrew | null {
  const sessions = useSessionStore((s) => s.sessions);
  const storeRooms = useRoomStore((s) => s.rooms);
  const model = useSettingsStore((s) => s.characterModel);
  const people = useSteady(useMemo(() => officePeople(sessions, model, only), [sessions, model, only]));
  const rooms = useSteady(useMemo(() => officeRooms(storeRooms, people, noRoomName, !only), [storeRooms, people, noRoomName, only]));
  const roster = useRoster(people, rooms, reducedMotion);
  const links = useSteady(useMemo(() => [...sessions.values()].flatMap((s): CrewLink[] => {
    const from = parentSessionId(s, sessions);
    if (!from || (only && !(only.has(s.sessionId) && only.has(from)))) return [];
    const parent = sessions.get(from)!;
    return [{ from, to: s.sessionId, color: parent.accentColor || PALETTE[(parent.colorIndex ?? 0) % PALETTE.length] }];
  }), [sessions, only]));

  const seated = useMemo(() => (roster ? rosterPeople(roster) : null), [roster]);
  const plan = useSteady(useMemo(() => (seated ? rooms.map((r) => ({ ...r, groups: r.groups.map((g) => ({ ...g, ids: seated.get(g.id) ?? [] })) })) : null), [rooms, seated]));
  const layout = useMemo(() => (plan ? officeLayout(plan) : null), [plan]);

  return useMemo(() => {
    if (!roster || !layout || !seated) return null;
    const known = new Map(roster.people.map((p) => [p.id, { person: p, leftAt: null as number | null }]));
    for (const { person, leftAt } of roster.leaving) if (!known.has(person.id)) known.set(person.id, { person, leftAt });
    const desks = layout.desks.flatMap((d): CrewMember[] => {
      const who = known.get(d.id);
      return who ? [{ ...who, x: d.x, z: d.z, side: d.side, groupId: d.groupId, podium: false }] : [];
    });
    const podium = (seated.get(PODIUM_ID) ?? []).flatMap((id) => known.get(id) ?? []).sort((a, b) => Number(a.leftAt !== null) - Number(b.leftAt !== null))[0];
    const central: CrewMember[] = podium ? [{ ...podium, x: layout.court.x + PODIUM, z: layout.court.z + PODIUM, side: 1, groupId: PODIUM_ID, podium: true }] : [];
    return { layout, members: [...central, ...desks], links, people: roster.people };
  }, [roster, layout, seated, links]);
}
