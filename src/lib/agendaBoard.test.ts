// The desktop board: the Focus section, the quick filters, the groupings, the age label, the links.
import { describe, it, expect } from 'vitest';
import type { AgendaFilter, AgendaTask } from '@/types';
import { ageLabel, buildAgendaBoard, inProgressLabel, inProgressParts, localDate, splitLinks, superfocusAge, type AgendaBoardView } from './agendaBoard';

const NOW = new Date(2026, 11, 1, 12);
const t = (id: string, over: Partial<AgendaTask> = {}): AgendaTask => ({
  id, title: `Task ${id}`, priority: 'medium', tags: [], completed: false,
  createdAt: '2026-11-30T00:00:00Z', updatedAt: '2026-11-30T00:00:00Z', ...over,
});
const filter: AgendaFilter = { search: '', priority: 'all', tag: 'all', showCompleted: false, sortBy: 'priority' };
const view: AgendaBoardView = { quick: 'all', groupBy: 'priority' };
const build = (tasks: AgendaTask[], f: Partial<AgendaFilter> = {}, v: Partial<AgendaBoardView> = {}) =>
  buildAgendaBoard(tasks, { ...filter, ...f }, { ...view, ...v }, NOW);
const ids = (b: ReturnType<typeof build>) => b.groups.map((g) => [g.id, g.tasks.map((x) => x.id)]);

describe('Focus', () => {
  const tasks = [t('a', { focusedAt: '2026-12-01T02:00:00Z' }), t('b'), t('c', { focusedAt: '2026-12-01T01:00:00Z' })];
  it('lists focused tasks in the order they were focused, and not below', () => {
    const b = build(tasks);
    expect(b.focused.map((x) => x.id)).toEqual(['c', 'a']);
    expect(ids(b)).toEqual([['medium', ['b']]]);
    expect(b.counts.all).toBe(1);
  });
  it('ignores every filter', () => {
    const b = build(tasks, { search: 'zzz', tag: 'none' }, { quick: 'overdue' });
    expect(b.focused).toHaveLength(2);
    expect(b.groups).toEqual([]);
  });
  it('never holds a completed task', () => {
    expect(build([t('a', { completed: true, focusedAt: 'x' })]).focused).toEqual([]);
  });
});

describe('quick filters', () => {
  const tasks = [
    t('over', { dueDate: '2026-11-30' }), t('today', { dueDate: '2026-12-01' }),
    t('old', { updatedAt: '2026-10-20T00:00:00Z' }), t('done', { completed: true, dueDate: '2026-11-01' }),
  ];
  it('counts open tasks', () => expect(build(tasks).counts).toEqual({ all: 3, today: 1, overdue: 1, stale: 1 }));
  it.each([['today', 'today'], ['overdue', 'over'], ['stale', 'old']] as const)('%s', (quick, id) =>
    expect(ids(build(tasks, {}, { quick }))).toEqual([['medium', [id]]]));
  it('counts what search leaves, whichever quick filter is on', () =>
    expect(build(tasks, { search: 'task over' }, { quick: 'stale' }).counts.overdue).toBe(1));
  it('search reads tags', () =>
    expect(build([t('a', { tags: ['Ops'] }), t('b')], { search: '#ops' }).counts.all).toBe(1));
});

describe('grouping', () => {
  const tasks = [
    t('a', { dueDate: '2026-11-30', tags: ['x', 'y'] }), t('b', { dueDate: '2026-12-01' }),
    t('c', { dueDate: '2026-12-08', tags: ['y'] }), t('d', { dueDate: '2026-12-09' }), t('e', { priority: 'urgent' }),
  ];
  it('by due date', () =>
    expect(ids(build(tasks, {}, { groupBy: 'due' }))).toEqual([['overdue', ['a']], ['today', ['b']], ['week', ['c']], ['later', ['d']], ['none', ['e']]]));
  it('by first tag, so a task is listed once', () =>
    expect(build(tasks, {}, { groupBy: 'tag' }).groups.map((g) => [g.label, g.tasks.length])).toEqual([['#x', 1], ['#y', 1], ['No tag', 3]]));
  it('a filtered tag heads its own group', () =>
    expect(build(tasks, { tag: 'y' }, { groupBy: 'tag' }).groups.map((g) => g.label)).toEqual(['#y']));
  it('none is one list', () => expect(build(tasks, {}, { groupBy: 'none' }).groups.map((g) => g.tasks.length)).toEqual([5]));
});

describe('ageLabel', () => {
  it('starts at 30 days', () => {
    const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
    expect([ageLabel(ago(29), NOW), ageLabel(ago(30), NOW)]).toEqual([null, '30 d']);
  });
  it.each([['2026-11-20', null], ['2026-09-20', '2 mo'], ['2026-04-30', '7 mo'], ['2025-11-01', '1 y'], ['nonsense', null]])('%s → %s', (d, out) =>
    expect(ageLabel(`${d}T00:00:00Z`, NOW)).toBe(out));
});

describe('localDate', () => it('is the local day', () => expect(localDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')));

describe('splitLinks', () => {
  it('shortens a long address and keeps the real one', () => {
    const url = 'https://www.example.com/a/very/long/path/to/some/page-name?x=1';
    expect(splitLinks(`Read ${url}.`)).toEqual([{ text: 'Read ' }, { text: 'example.com/…/page-name', href: url }, { text: '.' }]);
  });
  it('stops at Chinese punctuation, and leaves other schemes as text', () => {
    expect(splitLinks('看https://a.b/c，然后 javascript:alert(1)')).toEqual([{ text: '看' }, { text: 'a.b/c', href: 'https://a.b/c' }, { text: '，然后 javascript:alert(1)' }]);
  });
  it('keeps a balanced closing bracket', () =>
    expect(splitLinks('(https://a.b/x_(y))').map((p) => p.href).filter(Boolean)).toEqual(['https://a.b/x_(y)']));
  it('reads an encoded path, but never shows characters that could reorder it', () => {
    expect(splitLinks('https://a.b/%E9%A2%84%E7%BA%A6')[0].text).toBe('a.b/预约');
    expect(splitLinks('https://a.b/%E2%80%AEx')[0].text).toBe('a.b/%E2%80%AEx');
    expect(splitLinks('https://a.b/100%')[0].text).toBe('a.b/100%');
  });
  it.each(['http://localhost:3333/x', 'http://127.0.0.1/', 'http://[::1]/'])('a local address stays text: %s', (text) => {
    expect(splitLinks(text)).toEqual([{ text }]);
  });
  it('a bad address stays text', () => expect(splitLinks('http://')).toEqual([{ text: 'http://' }]));
});

describe('inProgressParts', () => {
  const start = '2026-12-10T00:00:00.000Z';
  const at = (min: number) => new Date(Date.parse(start) + min * 60_000);
  it('splits the words from the elapsed time', () => {
    expect(inProgressParts(start, at(0))).toEqual({ label: 'In progress', time: null });
    expect(inProgressParts(start, at(12))).toEqual({ label: 'In progress', time: '12m' });
    expect(inProgressParts(start, at(17 * 60 + 28))).toEqual({ label: 'In progress', time: '17h 28m' });
    expect(inProgressParts(start, at(3 * 24 * 60))).toEqual({ label: 'In progress', time: '3 d' });
  });
  it('keeps the joined label unchanged', () => {
    expect(inProgressLabel(start, at(17 * 60 + 28))).toBe('In progress · 17h 28m');
    expect(inProgressLabel(start, at(0))).toBe('In progress');
  });
});

// Dec 15 2026.
describe('Superfocus', () => {
  it('takes the one task out of Focus; none is null; the newest wins should two arrive', () => {
    const b = build([t('a', { focusedAt: 'f', superfocusedAt: '2026-12-01T03:00:00Z' }), t('b', { focusedAt: 'f' }), t('c')]);
    expect(b.superfocused?.id).toBe('a');
    expect(b.focused.map((x) => x.id)).toEqual(['b']);
    expect(build([t('b', { focusedAt: 'f' })]).superfocused).toBeNull();
    const two = build([t('a', { focusedAt: 'f', superfocusedAt: '2026-12-01T01:00:00Z' }), t('z', { focusedAt: 'f', superfocusedAt: '2026-12-01T02:00:00Z' })]);
    expect(two.superfocused?.id).toBe('z');
    expect(two.focused.map((x) => x.id)).toEqual(['a']);
  });
  it('a completed task is never the Superfocus one', () =>
    expect(build([t('a', { completed: true, focusedAt: 'f', superfocusedAt: 's' })], { showCompleted: true }).superfocused).toBeNull());
  it('says how long', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    expect(superfocusAge('2026-12-01T11:48:00Z', now)).toBe('12 min');
    expect(superfocusAge('2026-12-01T10:48:00Z', now)).toBe('1h 12m');
    expect(superfocusAge('2026-11-28T12:00:00Z', now)).toBe('3 d');
    expect(superfocusAge(undefined, now)).toBe('');
  });
});

// Dec 18 2026: tasks filed by room (src/lib/agendaRooms.ts).
describe('by room', () => {
  const room = (id: string, name: string, parentId?: string) => ({ id, name, sessionIds: [], collapsed: false, createdAt: 0, ...(parentId ? { parentId } : {}) });
  const rooms = [room('ex', 'Exmouth'), room('dep', 'Deploy', 'ex'), room('aasc', 'AASC')];
  const dep = { id: 'dep', name: 'Deploy', ancestors: [{ id: 'ex', name: 'Exmouth' }] };
  const tasks = [t('a', { room: dep }), t('b', { room: { id: 'ex', name: 'Exmouth' } }), t('c'), t('d', { room: { id: 'aasc', name: 'AASC' } })];

  it('groups by room, each sub-room after its parent and named by its path, Ungrouped last', () => {
    const b = build(tasks, {}, { groupBy: 'room', rooms });
    expect(b.groups.map((g) => [g.id, g.label, g.tasks.map((x) => x.id)])).toEqual([
      ['room:ex', 'Exmouth', ['b']],
      ['room:dep', 'Exmouth › Deploy', ['a']],
      ['room:aasc', 'AASC', ['d']],
      ['room:none', 'Ungrouped', ['c']],
    ]);
  });

  it('a room filter keeps the room and its sub-rooms, and counts only those', () => {
    const b = build(tasks, {}, { room: 'ex', rooms });
    expect(b.groups.flatMap((g) => g.tasks.map((x) => x.id)).sort()).toEqual(['a', 'b']);
    expect(b.counts.all).toBe(2);
  });

  it('a task whose sub-room was deleted shows under the parent', () => {
    const b = build(tasks, {}, { groupBy: 'room', rooms: rooms.filter((r) => r.id !== 'dep') });
    expect(b.groups[0]).toMatchObject({ id: 'room:ex', label: 'Exmouth' });
    expect(b.groups[0].tasks.map((x) => x.id).sort()).toEqual(['a', 'b']);
  });
});
