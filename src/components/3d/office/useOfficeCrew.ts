/**
 * The sessions as the office shows them: who is in, at which desk, and who is just leaving. Reads the stores in the DOM
 * layer; the Canvas gets plain values.
 */
import { useEffect, useMemo, useState } from 'react';
import { parentSessionId } from '@/lib/office/links';
import { nextBusy, type BusyState } from '@/lib/office/busy';
import { officeLayout, type OfficeInput, type OfficeLayout } from '@/lib/office/layout';
import { centralsOf, officePeople, officeRooms, type OfficePerson, type Seating } from '@/lib/office/people';
import { LEAVE_MS, nextRoster, rosterPeople, type Roster, type Seat } from '@/lib/office/roster';
import { PALETTE } from '@/lib/robotPalette';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore } from '@/stores/roomStore';
import { useSettingsStore } from '@/stores/settingsStore';
import type { CrewMember } from './crew';
import type { CrewLink } from './helperLines';

const PODIUM_ID = '__podium__';
const NOBODY: Seating = { working: new Set(), front: new Set() };

/** The same list object for as long as what it says is the same. */
function useSteady<T>(value: T): T {
  const key = JSON.stringify(value);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is the value
  return useMemo(() => value, [key]);
}

/** Who is at work in the middle. In a call's small view everybody stays home. */
function useSeating(people: readonly OfficePerson[], off: boolean): Seating {
  const [state, setState] = useState<BusyState | null>(null);
  const sessions = useSteady(useMemo(() => people.filter((p) => !p.isCentral).map(({ id, replaces, busy, kind }) => ({ id, replaces, busy, done: kind === 'done' })), [people]));
  useEffect(() => {
    if (off) return undefined;
    const step = () => setState((prev) => nextBusy(prev, sessions, performance.now()));
    step();
    return undefined;
  }, [sessions, off]);
  // The next one's wait is over.
  useEffect(() => {
    if (off || state === null || state.nextAt === null) return undefined;
    const timer = setTimeout(() => setState((prev) => nextBusy(prev, sessions, performance.now())), Math.max(0, state.nextAt - performance.now()) + 20);
    return () => clearTimeout(timer);
  }, [state, sessions, off]);
  return useMemo(() => {
    if (off || !state) return NOBODY;
    const those = (pick: (e: { working: boolean; front: boolean }) => boolean) => new Set([...state.entries].filter(([, e]) => pick(e)).map(([id]) => id));
    return { working: those((e) => e.working), front: those((e) => e.front) };
  }, [state, off]);
}

function useRoster(people: readonly OfficePerson[], input: OfficeInput, still: boolean): Roster<OfficePerson> | null {
  const [roster, setRoster] = useState<Roster<OfficePerson> | null>(null);
  const seats = useMemo(() => {
    const groups = [...input.rooms.flatMap((r) => r.groups), ...(input.working?.blocks ?? []), { id: PODIUM_ID, ids: input.central?.ids ?? [] }];
    return new Map<string, Seat>(groups.flatMap((g) => g.ids.map((id, index) => [id, { roomId: g.id, index }] as const)));
  }, [input]);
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

export interface OfficeNames { noRoom: string; central: string; working: string }

export function useOfficeCrew(only: ReadonlySet<string> | undefined, names: OfficeNames, reducedMotion: boolean): OfficeCrew | null {
  const sessions = useSessionStore((s) => s.sessions);
  const storeRooms = useRoomStore((s) => s.rooms);
  const model = useSettingsStore((s) => s.characterModel);
  const people = useSteady(useMemo(() => officePeople(sessions, model, only), [sessions, model, only]));
  const seating = useSeating(people, only !== undefined);
  const input = useSteady(useMemo((): OfficeInput => {
    const { rooms, working } = officeRooms(storeRooms, people, names.noRoom, seating, !only);
    return { rooms, central: { name: names.central, ids: centralsOf(people).map((p) => p.id) }, ...(only ? {} : { working: { name: names.working, blocks: working } }) };
  }, [storeRooms, people, names, seating, only]));
  const roster = useRoster(people, input, reducedMotion);
  const links = useSteady(useMemo(() => [...sessions.values()].flatMap((s): CrewLink[] => {
    const from = parentSessionId(s, sessions);
    if (!from || (only && !(only.has(s.sessionId) && only.has(from)))) return [];
    const parent = sessions.get(from)!;
    return [{ from, to: s.sessionId, color: parent.accentColor || PALETTE[(parent.colorIndex ?? 0) % PALETTE.length] }];
  }), [sessions, only]));

  const seated = useMemo(() => (roster ? rosterPeople(roster) : null), [roster]);
  const plan = useSteady(useMemo((): OfficeInput | null => {
    if (!seated) return null;
    const sit = <G extends { id: string }>(g: G): G & { ids: string[] } => ({ ...g, ids: seated.get(g.id) ?? [] });
    return {
      rooms: input.rooms.map((r) => ({ ...r, groups: r.groups.map(sit) })),
      central: input.central && { ...input.central, ids: seated.get(PODIUM_ID) ?? [] },
      working: input.working && { ...input.working, blocks: input.working.blocks.map(sit) },
    };
  }, [input, seated]));
  const layout = useMemo(() => (plan ? officeLayout(plan) : null), [plan]);

  return useMemo(() => {
    if (!roster || !layout) return null;
    const known = new Map(roster.people.map((p) => [p.id, { person: p, leftAt: null as number | null }]));
    for (const { person, leftAt } of roster.leaving) if (!known.has(person.id)) known.set(person.id, { person, leftAt });
    const desks = layout.desks.flatMap((d): CrewMember[] => {
      const who = known.get(d.id);
      return who ? [{ ...who, x: d.x, z: d.z, side: d.side, groupId: d.groupId, podium: null }] : [];
    });
    const centrals = layout.podiums.flatMap((p): CrewMember[] => {
      const who = known.get(p.id);
      return who ? [{ ...who, x: p.x, z: p.z, side: 1, groupId: PODIUM_ID, podium: p.main ? 'main' : 'side' }] : [];
    });
    return { layout, members: [...centrals, ...desks], links, people: roster.people };
  }, [roster, layout, links]);
}
