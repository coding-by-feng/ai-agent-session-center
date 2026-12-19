// queueOps.ts — one change to one queue item (plan Part A, Dec 19 2026). Another computer edits a session's queue here
// item by item, never by writing the whole list: a whole-list write races this computer's own window. Pure: the router
// reads the stored list, applies one op and saves the result.

export type QueueOp =
  | { op: 'edit'; itemId: number; text: string }
  | { op: 'pause'; itemId: number; paused: boolean }
  | { op: 'move'; itemId: number; to: number }
  | { op: 'remove'; itemId: number };

type Item = Record<string, unknown> & { id?: unknown; position?: unknown };

const idOf = (item: unknown): unknown => (item && typeof item === 'object' ? (item as Item).id : undefined);

/** In list order: by `position`, then as stored. */
function ordered(items: readonly unknown[]): unknown[] {
  return items
    .map((item, i) => ({ item, i, p: item && typeof item === 'object' && typeof (item as Item).position === 'number' ? ((item as Item).position as number) : i }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((x) => x.item);
}

/** Positions 0..n-1 in the given order, each item copied. */
function renumber(items: readonly unknown[]): unknown[] {
  return items.map((item, position) => (item && typeof item === 'object' ? { ...(item as Item), position } : item));
}

export function applyQueueOp(items: readonly unknown[], op: QueueOp): { ok: true; items: unknown[] } | { ok: false } {
  const list = ordered(items);
  const at = list.findIndex((item) => idOf(item) === op.itemId);
  if (at < 0) return { ok: false };
  const item = list[at] as Item;
  switch (op.op) {
    case 'edit':
      return { ok: true, items: renumber(list.map((x, i) => (i === at ? { ...item, text: op.text } : x))) };
    case 'pause':
      return { ok: true, items: renumber(list.map((x, i) => (i === at ? { ...item, disabled: op.paused } : x))) };
    case 'remove':
      return { ok: true, items: renumber(list.filter((_x, i) => i !== at)) };
    case 'move': {
      const rest = list.filter((_x, i) => i !== at);
      const to = Math.max(0, Math.min(op.to, rest.length));
      return { ok: true, items: renumber([...rest.slice(0, to), item, ...rest.slice(to)]) };
    }
  }
}
