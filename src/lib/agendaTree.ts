/**
 * agendaTree — AGENDA tasks under a parent task, to any depth (Dec 19 2026). Pure: no store, no React.
 *
 * `parentId` names another task. A missing parent (deleted, or a task this device may not read) reads as top level,
 * so a dangling id never hides a task. The server refuses a cycle (`wouldCycle`); the readers here still stop at one
 * so a bad row cannot loop them.
 */

export interface TreeTask {
  id: string;
  parentId?: string;
  completed: boolean;
}

/** id → its children's ids, in the order given. */
export function childrenIndex<T extends TreeTask>(tasks: Iterable<T>): Map<string, T[]> {
  const all = [...tasks];
  const ids = new Set(all.map((t) => t.id));
  const index = new Map<string, T[]>();
  for (const t of all) {
    if (!t.parentId || !ids.has(t.parentId) || t.parentId === t.id) continue;
    index.set(t.parentId, [...(index.get(t.parentId) ?? []), t]);
  }
  return index;
}

/** Every task under `id`, at any depth (not `id` itself). */
export function descendantIds<T extends TreeTask>(index: Map<string, T[]>, id: string): Set<string> {
  const out = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const at = stack.pop() as string;
    for (const child of index.get(at) ?? []) {
      if (out.has(child.id) || child.id === id) continue;
      out.add(child.id);
      stack.push(child.id);
    }
  }
  return out;
}

/** Would filing `id` under `parentId` make a loop (itself, or one of its own descendants)? */
export function wouldCycle<T extends TreeTask>(tasks: Iterable<T>, id: string, parentId: string): boolean {
  if (id === parentId) return true;
  return descendantIds(childrenIndex(tasks), id).has(parentId);
}

/** The tasks above `id`, nearest first. */
export function ancestorsOf<T extends TreeTask>(byId: Map<string, T>, id: string): T[] {
  const out: T[] = [];
  const seen = new Set([id]);
  let at = byId.get(id)?.parentId;
  while (at && !seen.has(at)) {
    const parent = byId.get(at);
    if (!parent) break;
    out.push(parent);
    seen.add(at);
    at = parent.parentId;
  }
  return out;
}

/** Done and total of every task under `id`, any depth. */
export function subtreeProgress<T extends TreeTask>(index: Map<string, T[]>, byId: Map<string, T>, id: string): { done: number; total: number } {
  const ids = descendantIds(index, id);
  let done = 0;
  for (const d of ids) if (byId.get(d)?.completed) done += 1;
  return { done, total: ids.size };
}

export interface NestedRow<T> {
  task: T;
  /** 0 top level in this list. */
  depth: number;
  /** It has children in this list (drawn or folded away). */
  hasChildren: boolean;
  /** Its parent is not in this list (filtered out, in another section): drawn at the top with the parent named. */
  detached: boolean;
}

/**
 * `items` (already filtered and sorted) as rows: each task right after its parent when the parent is in the list, in
 * the list's own order among siblings. A folded task's descendants are left out. Children of a task outside the list
 * come at the top level, marked `detached`.
 */
export function nestRows<T extends TreeTask>(items: readonly T[], folded: (id: string) => boolean = () => false): NestedRow<T>[] {
  const inList = new Set(items.map((t) => t.id));
  const kids = new Map<string, T[]>();
  const roots: T[] = [];
  for (const t of items) {
    if (t.parentId && t.parentId !== t.id && inList.has(t.parentId)) kids.set(t.parentId, [...(kids.get(t.parentId) ?? []), t]);
    else roots.push(t);
  }
  const out: NestedRow<T>[] = [];
  const placed = new Set<string>();
  const walk = (t: T, depth: number, detached: boolean) => {
    if (placed.has(t.id)) return;
    placed.add(t.id);
    const children = kids.get(t.id) ?? [];
    out.push({ task: t, depth, hasChildren: children.length > 0, detached });
    if (folded(t.id)) {
      for (const d of descendantIds(kids, t.id)) placed.add(d);
      return;
    }
    for (const c of children) walk(c, depth + 1, false);
  };
  for (const r of roots) walk(r, 0, !!r.parentId && r.parentId !== r.id);
  // A cycle that slipped in (an old row) has no root: draw what is left at the top rather than lose it.
  for (const t of items) if (!placed.has(t.id)) walk(t, 0, true);
  return out;
}
