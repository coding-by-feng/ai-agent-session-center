/**
 * @module resourceGroups
 * One Library row per resource, not per agent (Dec 17 2026): the same skill installed for Claude and
 * for Codex used to show as two rows with the same name and the same chips. Copies are grouped by
 * type + name + scope + project; the row shows the first copy (Claude, then Codex, then shared) and
 * names every agent that has one. The detail pane still lists each copy under "Also in".
 * Import-free apart from types.
 */
import type { ResourceAgent, ResourceSummary, ResourceUsage } from '@/types/resources';

const AGENT_ORDER: Readonly<Record<ResourceAgent, number>> = { claude: 0, codex: 1, shared: 2 };

/** The copies that make up one row. */
export function groupKey(r: Pick<ResourceSummary, 'type' | 'name' | 'scope' | 'projectId'>): string {
  return `${r.type}\u0000${r.scope}\u0000${r.projectId ?? ''}\u0000${r.name}`;
}

export interface ResourceGroups {
  /** One resource per group, in the order the first copy of each group was listed. */
  rows: ResourceSummary[];
  /** Row id → every copy in the group (the row itself first), only for groups of two or more. */
  copies: ReadonlyMap<string, readonly ResourceSummary[]>;
}

/**
 * Group an already filtered and sorted list. A group's row is its Claude copy when it has one, so a
 * row doesn't change agent as filters change; the group sits where its first copy was listed.
 */
export function groupResources(list: readonly ResourceSummary[]): ResourceGroups {
  const byKey = new Map<string, ResourceSummary[]>();
  const order: string[] = [];
  for (const r of list) {
    const key = groupKey(r);
    const group = byKey.get(key);
    if (group) group.push(r);
    else {
      byKey.set(key, [r]);
      order.push(key);
    }
  }
  const rows: ResourceSummary[] = [];
  const copies = new Map<string, readonly ResourceSummary[]>();
  for (const key of order) {
    const group = [...(byKey.get(key) ?? [])].sort((a, b) => AGENT_ORDER[a.agent] - AGENT_ORDER[b.agent]);
    const row = group[0];
    rows.push(row);
    if (group.length > 1) copies.set(row.id, group);
  }
  return { rows, copies };
}

/** How many rows a list makes once grouped (the TYPE rail's counts). */
export function groupCount(list: readonly ResourceSummary[]): number {
  return new Set(list.map(groupKey)).size;
}

/** The ids a row stands for: its copies, or just itself. */
export function rowIds(id: string, copies: ReadonlyMap<string, readonly ResourceSummary[]>): string[] {
  return copies.get(id)?.map((c) => c.id) ?? [id];
}

/**
 * A row's uses: the sum over its copies (Claude's typed + agent runs, Codex's typed), so one row
 * never shows only Claude's share. Undefined when no copy was used.
 */
export function mergeUsage(uses: readonly (ResourceUsage | undefined)[]): ResourceUsage | undefined {
  const used = uses.filter((u): u is ResourceUsage => !!u);
  if (used.length <= 1) return used[0];
  return {
    typed: used.reduce((n, u) => n + u.typed, 0),
    agent: used.reduce((n, u) => n + u.agent, 0),
    lastAt: Math.max(...used.map((u) => u.lastAt)),
    tokens: [...new Set(used.flatMap((u) => u.tokens))],
    ...(used[0].sharedWith ? { sharedWith: used[0].sharedWith } : {}),
  };
}
