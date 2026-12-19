// AGENDA subtasks, any depth (Dec 19 2026).
import { describe, expect, it } from 'vitest';
import { ancestorsOf, childrenIndex, descendantIds, nestRows, subtreeProgress, wouldCycle } from './agendaTree';

const t = (id: string, parentId?: string, completed = false) => ({ id, ...(parentId ? { parentId } : {}), completed });
const tasks = [t('a'), t('b', 'a'), t('c', 'b', true), t('d', 'c'), t('e', 'a', true), t('f')];

describe('agendaTree', () => {
  it('finds every descendant at any depth', () => {
    expect([...descendantIds(childrenIndex(tasks), 'a')].sort()).toEqual(['b', 'c', 'd', 'e']);
    expect([...descendantIds(childrenIndex(tasks), 'f')]).toEqual([]);
  });

  it('refuses itself and its own descendants as a parent, allows anything else', () => {
    expect(wouldCycle(tasks, 'a', 'a')).toBe(true);
    expect(wouldCycle(tasks, 'a', 'd')).toBe(true);
    expect(wouldCycle(tasks, 'd', 'a')).toBe(false);
    expect(wouldCycle(tasks, 'a', 'f')).toBe(false);
  });

  it('lists the ancestors nearest first, and stops at a loop or a missing parent', () => {
    const byId = new Map(tasks.map((x) => [x.id, x]));
    expect(ancestorsOf(byId, 'd').map((x) => x.id)).toEqual(['c', 'b', 'a']);
    const loop = new Map([['x', t('x', 'y')], ['y', t('y', 'x')]]);
    expect(ancestorsOf(loop, 'x').map((x) => x.id)).toEqual(['y']);
    expect(ancestorsOf(new Map([['z', t('z', 'gone')]]), 'z')).toEqual([]);
  });

  it('counts done of every task under it', () => {
    const index = childrenIndex(tasks);
    const byId = new Map(tasks.map((x) => [x.id, x]));
    expect(subtreeProgress(index, byId, 'a')).toEqual({ done: 2, total: 4 });
    expect(subtreeProgress(index, byId, 'b')).toEqual({ done: 1, total: 2 });
  });

  it('nests rows in the list order, folds a subtree, and marks a task whose parent is not listed', () => {
    const rows = nestRows(tasks);
    expect(rows.map((r) => `${r.task.id}${r.depth}`)).toEqual(['a0', 'b1', 'c2', 'd3', 'e1', 'f0']);
    expect(rows.find((r) => r.task.id === 'c')?.hasChildren).toBe(true);
    expect(nestRows(tasks, (id) => id === 'b').map((r) => r.task.id)).toEqual(['a', 'b', 'e', 'f']);
    const partial = nestRows([t('c', 'b'), t('d', 'c'), t('f')]);
    expect(partial.map((r) => [r.task.id, r.depth, r.detached])).toEqual([['c', 0, true], ['d', 1, false], ['f', 0, false]]);
  });

  it('never loses a task in a loop', () => {
    expect(nestRows([t('x', 'y'), t('y', 'x')]).map((r) => r.task.id).sort()).toEqual(['x', 'y']);
  });
});
