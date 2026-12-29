import { describe, expect, it } from 'vitest';
import type { Room, Session } from '@/types';
import { bubbleFor, centralOf, countKinds, nextOfKind, officeKind, officePeople, officeRooms, NO_ROOM_ID } from './people';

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
  const people = officePeople(map(session('a'), session('b'), session('c'), session('hq', { central: { centralId: 'c1', kind: 'global', scopeRef: null } })), 'robot');
  it('puts each session in its room, sub-rooms inside the parent, the rest in No room', () => {
    const list = officeRooms([room('r1', ['a'], { listOrder: 1 }), room('r2', [], { listOrder: 0 }), room('sub', ['b'], { parentId: 'r1' })], people, 'No room');
    expect(list.map((r) => r.id)).toEqual(['r2', 'r1', NO_ROOM_ID]);
    expect(list[1].groups.map((g) => [g.id, g.ids])).toEqual([['r1', ['a']], ['sub', ['b']]]);
    expect(list[2].groups[0].ids).toEqual(['c']);
  });
  it('leaves No room out when every session has one', () => {
    expect(officeRooms([room('r1', ['a', 'b', 'c'])], people, 'No room').map((r) => r.id)).toEqual(['r1']);
  });
  it('leaves empty rooms out when only some sessions are shown', () => {
    expect(officeRooms([room('r1', ['a']), room('r2', [])], people.filter((p) => p.id === 'a'), 'No room', false).map((r) => r.id)).toEqual(['r1']);
  });
  it('puts the central on the podium, not at a desk', () => {
    expect(centralOf(people)?.id).toBe('hq');
    expect(officeRooms([room('r1', ['a', 'hq'])], people, 'No room').flatMap((r) => r.groups.flatMap((g) => g.ids))).not.toContain('hq');
  });
  it("does not take a plain session's own seat for a central", () => {
    expect(centralOf(officePeople(map(session('a', { central: { centralId: 'x', kind: 'self', scopeRef: null } })), 'robot'))).toBeUndefined();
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
