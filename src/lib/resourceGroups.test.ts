import { describe, expect, it } from 'vitest';
import type { ResourceSummary } from '@/types/resources';
import { groupCount, groupResources, mergeUsage, rowIds } from './resourceGroups';

function res(id: string, over: Partial<ResourceSummary>): ResourceSummary {
  return { id, type: 'skill', agent: 'claude', scope: 'global', name: id, ...over } as ResourceSummary;
}

describe('groupResources', () => {
  it('folds the Claude and Codex copies of one skill into one row, Claude first', () => {
    const list = [
      res('codex-a', { agent: 'codex', name: 'a' }),
      res('claude-a', { agent: 'claude', name: 'a' }),
      res('b', { name: 'b' }),
    ];
    const { rows, copies } = groupResources(list);
    expect(rows.map((r) => r.id)).toEqual(['claude-a', 'b']);
    expect(copies.get('claude-a')?.map((r) => r.id)).toEqual(['claude-a', 'codex-a']);
    expect(copies.has('b')).toBe(false);
  });

  it('keeps copies in different scopes, projects or types apart', () => {
    const list = [
      res('g', { name: 'a' }),
      res('p1', { name: 'a', scope: 'project', projectId: 'one' }),
      res('p2', { name: 'a', scope: 'project', projectId: 'two', agent: 'codex' }),
      res('c', { name: 'a', type: 'command' }),
    ];
    expect(groupResources(list).rows).toHaveLength(4);
    expect(groupCount(list)).toBe(4);
  });

  it('counts groups, and a row stands for all of its copies', () => {
    const list = [res('x', { name: 'a' }), res('y', { name: 'a', agent: 'codex' }), res('z', { name: 'a', agent: 'shared' })];
    expect(groupCount(list)).toBe(1);
    const { copies } = groupResources(list);
    expect(rowIds('x', copies)).toEqual(['x', 'y', 'z']);
    expect(rowIds('lonely', copies)).toEqual(['lonely']);
  });
});

describe('mergeUsage', () => {
  it('sums the copies, keeps the latest use, and leaves a single or no use alone', () => {
    const claude = { typed: 12, agent: 5, lastAt: 10, tokens: ['/tdd'] };
    const codex = { typed: 3, agent: 0, lastAt: 20, tokens: ['$tdd'] };
    expect(mergeUsage([claude, codex])).toEqual({ typed: 15, agent: 5, lastAt: 20, tokens: ['/tdd', '$tdd'] });
    expect(mergeUsage([undefined, codex])).toBe(codex);
    expect(mergeUsage([undefined])).toBeUndefined();
  });
});
