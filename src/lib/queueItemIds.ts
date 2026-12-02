// queueItemIds.ts — the ids a restored queue keeps: each item its own, so a central's note of one still names it.

/** Can this be an item's id? */
const isId = (id: unknown): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;

/** One id per item: its saved one, or a new one counting up from `from` when it has none or an earlier item has it. */
export function keptItemIds(saved: readonly { id?: unknown }[], from: number): number[] {
  const taken = new Set<number>();
  const firsts = saved.map(({ id }) => {
    if (!isId(id) || taken.has(id)) return null;
    taken.add(id);
    return id;
  });
  let next = from;
  return firsts.map((id) => {
    if (id !== null) return id;
    while (taken.has(next)) next += 1;
    taken.add(next);
    return next;
  });
}
