// agendaColumns.test.ts — which of the board's four columns a task is in, what each card holds, and the line about its step.
import { describe, expect, it } from 'vitest';
import type { AgendaFilter, AgendaTask } from '@/types';
import { agendaStep, buildAgendaColumns, cardIndex, columnOf, linkedStatus, neighbourColumn, shippedDay, type AgendaColumnsView } from './agendaColumns';

const now = new Date(2026, 11, 29, 17, 0, 0);
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
const DAY = 24 * 60;
const task = (id: string, over: Partial<AgendaTask> = {}): AgendaTask => ({
  id, title: `Task ${id}`, priority: 'medium', tags: [], completed: false, createdAt: ago(DAY), updatedAt: ago(DAY), ...over,
});
const filter: AgendaFilter = { search: '', priority: 'all', tag: 'all', showCompleted: false, sortBy: 'priority' };
const view: AgendaColumnsView = { quick: 'all', focusOnly: false };
const build = (tasks: AgendaTask[], f: Partial<AgendaFilter> = {}, v: Partial<AgendaColumnsView> = {}) =>
  buildAgendaColumns(tasks, { ...filter, ...f }, { ...view, ...v }, now);
const ids = (cards: Array<{ task: AgendaTask }>) => cards.map((c) => c.task.id);

describe('columnOf', () => {
  it('reads open, started, in review and done', () => {
    expect(columnOf(task('a'))).toBe('pending');
    expect(columnOf(task('a', { startedAt: 's' }))).toBe('working');
    expect(columnOf(task('a', { startedAt: 's', reviewAt: 'r' }))).toBe('reviewing');
    expect(columnOf(task('a', { completed: true }))).toBe('shipped');
  });
  it('neighbours stop at both ends', () => {
    expect(neighbourColumn('pending', -1)).toBeNull();
    expect(neighbourColumn('reviewing', 1)).toBe('shipped');
    expect(neighbourColumn('shipped', 1)).toBeNull();
  });
});

describe('subtasks', () => {
  it('sit in the topmost card, and an open one leaves a shipped parent', () => {
    const cards = cardIndex([
      task('root'), task('kid', { parentId: 'root' }), task('deep', { parentId: 'kid' }),
      task('done', { completed: true }), task('left', { parentId: 'done' }), task('under', { parentId: 'left' }), task('ticked', { parentId: 'done', completed: true }),
      task('orphan', { parentId: 'gone' }),
    ]);
    expect(Object.fromEntries(cards)).toEqual({
      root: 'root', kid: 'root', deep: 'root', done: 'done', left: 'left', under: 'left', ticked: 'done', orphan: 'orphan',
    });
  });
  it('a loop never loses a task', () => {
    const cards = cardIndex([task('a', { parentId: 'b' }), task('b', { parentId: 'a' })]);
    expect(new Set(cards.values())).toEqual(new Set(['a', 'b']));
  });
  it('every task is on the board exactly once', () => {
    const tasks = [
      task('p'), task('p1', { parentId: 'p', startedAt: 's' }), task('w', { startedAt: ago(5) }), task('r', { startedAt: 's', reviewAt: 'r' }),
      task('s', { completed: true, completedAt: ago(60) }), task('s1', { parentId: 's' }), task('old', { completed: true, completedAt: ago(40 * DAY) }),
    ];
    const board = build(tasks);
    const all = [...Object.values(board.columns).flat(), ...board.older].flatMap((c) => [c.task.id, ...c.inside.map((t) => t.id)]);
    expect(all.sort()).toEqual(tasks.map((t) => t.id).sort());
  });
});

describe('the columns', () => {
  it('Superfocus and Focus come first in their own column, then the chosen sort', () => {
    const board = build([
      task('urgent', { priority: 'urgent' }), task('low', { priority: 'low' }),
      task('f', { focusedAt: ago(5), priority: 'low' }), task('sf', { focusedAt: ago(1), superfocusedAt: ago(1), priority: 'low' }),
      task('wf', { startedAt: ago(9), focusedAt: ago(9) }),
    ]);
    expect(ids(board.columns.pending)).toEqual(['sf', 'f', 'urgent', 'low']);
    expect(ids(board.columns.working)).toEqual(['wf']);
    expect(board.superfocused?.id).toBe('sf');
  });
  it('Shipped shows the last 7 days, newest first, and keeps the rest apart', () => {
    const board = build([
      task('a', { completed: true, completedAt: ago(3 * DAY) }), task('b', { completed: true, completedAt: ago(60) }),
      task('c', { completed: true, completedAt: ago(8 * DAY) }),
    ]);
    expect(ids(board.columns.shipped)).toEqual(['b', 'a']);
    expect(ids(board.older)).toEqual(['c']);
  });
  it('a filter keeps a card whose subtask matches', () => {
    const tasks = [task('p'), task('kid', { parentId: 'p', title: 'Find me' }), task('x')];
    expect(ids(build(tasks, { search: 'find me' }).columns.pending)).toEqual(['p']);
  });
  it('quick filters and Focus only count and narrow open cards; Shipped has no due filter', () => {
    const tasks = [
      task('due', { dueDate: '2026-12-29' }), task('late', { dueDate: '2026-12-01', startedAt: ago(1) }), task('f', { focusedAt: ago(1) }),
      task('s', { completed: true, completedAt: ago(5) }),
    ];
    const board = build(tasks, {}, { quick: 'overdue' });
    expect(board.counts).toMatchObject({ all: 3, today: 1, overdue: 1 });
    expect(ids(board.columns.working)).toEqual(['late']);
    expect(ids(board.columns.pending)).toEqual([]);
    expect(ids(board.columns.shipped)).toEqual(['s']);
    const only = build(tasks, {}, { focusOnly: true });
    expect(Object.values(only.columns).flatMap(ids)).toEqual(['f']);
  });
});

describe('the line about a step', () => {
  const working = task('w', { startedAt: ago(12), sessions: [{ sessionId: 's1', title: 'Dev', linkedAt: 'x' }] });
  it('Reviewing says what to check', () => {
    const review = task('r', { startedAt: ago(500), reviewAt: ago(120) });
    expect(agendaStep({ ...review, statusNote: 'try the drag' }, now)).toEqual({ text: 'Check: try the drag', tone: 'check' });
    expect(agendaStep(review, now)?.text).toBe('Ready to check · 2h');
  });
  it('Working: what is needed wins, then the session, then how long', () => {
    expect(agendaStep({ ...working, statusNote: 'which plan?' }, now, { liveStatus: 'working' })).toEqual({ text: 'Needs you: which plan?', tone: 'attention' });
    expect(agendaStep(working, now, { liveStatus: 'approval' })?.text).toBe('Needs you: approval');
    expect(agendaStep(working, now, { liveStatus: 'working' })).toEqual({ text: 'Working · 12m', tone: 'live' });
    expect(agendaStep(working, now, { liveStatus: 'idle', seesAll: true })?.text).toBe('12m');
  });
  it('says no session is on it only where that can be known', () => {
    const old = task('o', { startedAt: ago(18 * DAY) });
    expect(agendaStep(old, now, { seesAll: true })?.text).toBe('18 d, no session on it');
    expect(agendaStep(old, now)?.text).toBe('18 d');
    const elsewhere = { ...old, sessions: [{ sessionId: 's', title: 'x', linkedAt: 'x', computerId: 'mac2' }] };
    expect(agendaStep(elsewhere, now, { seesAll: true })?.text).toBe('18 d');
  });
  it('Pending and Shipped have none', () => {
    expect(agendaStep(task('p'), now)).toBeNull();
    expect(agendaStep(task('d', { completed: true }), now)).toBeNull();
  });
  it('the most telling linked session speaks; ended and other computers’ ones do not', () => {
    const t = { ...working, sessions: ['a', 'b', 'c'].map((sessionId) => ({ sessionId, title: '', linkedAt: '' })) };
    const status = { a: 'idle', b: 'working', c: 'ended' } as const;
    expect(linkedStatus(t, (id) => status[id as 'a'])).toBe('working');
    expect(linkedStatus(t, () => 'ended')).toBeUndefined();
  });
});

it('shippedDay reads as a person would say it', () => {
  expect(shippedDay(task('a', { completed: true, completedAt: ago(30) }), now)).toBe('today');
  expect(shippedDay(task('a', { completed: true, completedAt: ago(DAY) }), now)).toBe('yesterday');
  expect(shippedDay(task('a', { completed: true, completedAt: ago(5 * DAY) }), now)).toBe('Dec 24');
});
