import { describe, expect, it } from 'vitest';
import type { Room, Session } from '@/types';
import { bubbleFor, centralsOf, countKinds, nextOfKind, officeKind, officePeople, officeRooms, NO_ROOM_ID, type Seating } from './people';

const session = (id: string, over: Partial<Session> = {}): Session =>
  ({ sessionId: id, title: id, status: 'working', source: 'ssh', cliSource: 'claude', toolLog: [], startedAt: 1, ...over }) as unknown as Session;
const room = (id: string, sessionIds: string[], over: Partial<Room> = {}): Room => ({ id, name: id, sessionIds, collapsed: false, createdAt: 0, ...over });
const map = (...list: Session[]) => new Map(list.map((s) => [s.sessionId, s]));

describe('officePeople', () => {
  it('seats every listed session, one started in an outside terminal too', () => {
    const people = officePeople(map(session('a'), session('b', { source: 'iterm' }), session('c', { status: 'ended' }), session('d', { isFloating: true })), 'robot');
    expect(people.map((p) => p.id)).toEqual(['a', 'b']);
  });
  it('keeps to the sessions it is given', () => {
    expect(officePeople(map(session('a'), session('b')), 'robot', new Set(['b'])).map((p) => p.id)).toEqual(['b']);
  });
  it('knows all four agents, and says when it does not', () => {
    const agents = ['claude', 'codex', 'opencode', 'antigravity'].map((cliSource) => officePeople(map(session('a', { cliSource } as Partial<Session>)), 'robot')[0].agent);
    expect(agents).toEqual(['claude', 'codex', 'opencode', 'antigravity']);
  });
  it("uses the session's own model before the shared one, and the robot for one it does not know", () => {
    expect(officePeople(map(session('a', { characterModel: 'mech' })), 'orb')[0].model).toBe('mech');
    expect(officePeople(map(session('a')), 'orb')[0].model).toBe('orb');
    expect(officePeople(map(session('a')), 'nope')[0].model).toBe('robot');
  });
});

describe('officeKind', () => {
  it('reads the status the way the rest of the app shows it', () => {
    const kind = (over: Partial<Session>) => officeKind(session('a', over));
    expect(kind({ status: 'prompting' })).toBe('working');
    expect(kind({ status: 'approval' })).toBe('allow');
    expect(kind({ status: 'input' })).toBe('question');
    expect(kind({ status: 'waiting' })).toBe('done');
    expect(kind({ status: 'idle' })).toBe('idle');
  });
});

describe('officeRooms', () => {
  const central = (kind: string) => ({ central: { centralId: `c-${kind}`, kind, scopeRef: null } }) as Partial<Session>;
  const people = officePeople(map(session('a'), session('b', { status: 'approval' }), session('c'), session('hq', central('global'))), 'robot');
  const home: Seating = { working: new Set(), front: new Set() };
  const rooms = [room('r1', ['a', 'hq'], { listOrder: 1 }), room('r2', [], { listOrder: 0 }), room('sub', ['b'], { parentId: 'r1' })];

  it('puts each session in its room, sub-rooms inside the parent, the rest in No room, and no central at a desk', () => {
    const list = officeRooms(rooms, people, 'No room', home).rooms;
    expect(list.map((r) => r.id)).toEqual(['r2', 'r1', NO_ROOM_ID]);
    expect(list[1].groups.map((g) => [g.id, g.ids])).toEqual([['r1', ['a']], ['sub', ['b']]]);
    expect(list[2].groups[0].ids).toEqual(['c']);
  });
  it('moves whoever is at work to its project in Working and keeps its seat at home', () => {
    const { rooms: list, working } = officeRooms(rooms, people, 'No room', { ...home, working: new Set(['a', 'b', 'c']) });
    expect(list[1].groups.map((g) => [g.ids.length, g.seats])).toEqual([[0, 1], [0, 1]]);
    // One block per project, a sub-room's sessions with their project; whoever waits for an answer first.
    expect(working.map((w) => [w.name, w.ids])).toEqual([['r2', []], ['r1', ['b', 'a']], ['No room', ['c']]]);
  });
  it('seats a session that has just finished at the front of its room', () => {
    expect(officeRooms([room('r1', ['a', 'b', 'c'])], people, 'No room', { ...home, front: new Set(['c']) }).rooms[0].groups[0].ids).toEqual(['c', 'a', 'b']);
  });
  it('leaves No room out when every session has one', () => {
    expect(officeRooms([room('r1', ['a', 'b', 'c'])], people, 'No room', home).rooms.map((r) => r.id)).toEqual(['r1']);
  });
  it('leaves empty rooms out when only some sessions are shown', () => {
    expect(officeRooms([room('r1', ['a']), room('r2', [])], people.filter((p) => p.id === 'a'), 'No room', home, false).rooms.map((r) => r.id)).toEqual(['r1']);
  });
  it('has every central in Central, the global one that has run longest first', () => {
    const list = officePeople(map(session('x', { ...central('project'), startedAt: 1 }), session('y', { ...central('global'), startedAt: 9 }), session('z', { ...central('global'), startedAt: 5 }), session('w', central('agenda'))), 'robot');
    expect(centralsOf(list).map((p) => p.id)).toEqual(['z', 'y', 'x', 'w']);
  });
  it("does not take a plain session's own seat for a central", () => {
    expect(centralsOf(officePeople(map(session('a', central('self'))), 'robot'))).toEqual([]);
  });
  it('counts a session that waits for an answer as busy, and one that is only starting up as not', () => {
    const busy = (status: string) => officePeople(map(session('a', { status } as Partial<Session>)), 'robot')[0].busy;
    expect(['working', 'prompting', 'approval', 'input', 'connecting', 'waiting', 'idle'].map(busy)).toEqual([true, true, true, true, false, false, false]);
  });
});

describe('counts', () => {
  const people = officePeople(map(session('a'), session('b', { status: 'approval' }), session('c'), session('d', { status: 'waiting' })), 'robot');
  it('counts each kind', () => {
    expect(countKinds(people)).toEqual({ working: 2, allow: 1, question: 0, done: 1, idle: 0 });
  });
  it('steps through the sessions of a kind and starts again', () => {
    expect(nextOfKind(people, 'working', null)).toBe('a');
    expect(nextOfKind(people, 'working', 'a')).toBe('c');
    expect(nextOfKind(people, 'working', 'c')).toBe('a');
    expect(nextOfKind(people, 'question', null)).toBeNull();
  });
});

describe('bubbleFor', () => {
  const tool = (name: string, input: string) => session('a', { toolLog: [{ tool: name, input, timestamp: 1 }] });
  it('says what the robot is doing', () => {
    expect(bubbleFor(tool('Read', '/x/y/Page.tsx'))).toEqual({ key: 'office.bubble.reading', name: 'Page.tsx' });
    expect(bubbleFor(tool('Edit', '/x/y/Page.tsx'))).toEqual({ key: 'office.bubble.editing', name: 'Page.tsx' });
    expect(bubbleFor(tool('Bash', 'npm test'))).toEqual({ text: '$ npm test' });
    expect(bubbleFor(tool('Agent', 'look'))).toEqual({ key: 'office.bubble.agent' });
  });
  it('shows the prompt just sent, cut short', () => {
    expect(bubbleFor(session('a', { status: 'prompting', currentPrompt: 'x'.repeat(200) }))?.text?.length).toBeLessThan(70);
  });
  it('is quiet when nothing is going on', () => {
    expect(bubbleFor(session('a', { status: 'idle' }))).toBeNull();
  });
});
