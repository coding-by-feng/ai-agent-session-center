// rowNumbers.ts — the call rows' ids as the numbers the shared drag hook works with (useQueueDragReorder). The server
// numbers its rows ("row12"), so the number is that one; an id of another shape gets one of its own, kept for the page.
const others = new Map<string, number>();

function numberOf(id: string): number {
  const own = /^row(\d{1,9})$/.exec(id);
  if (own) return Number(own[1]);
  const known = others.get(id);
  if (known !== undefined) return known;
  const next = -1 - others.size;
  others.set(id, next);
  return next;
}

export interface RowNumbers {
  list: number[];
  of(id: string): number;
  idOf(n: number): string;
}

export function rowNumbers(ids: readonly string[]): RowNumbers {
  const back = new Map(ids.map((id) => [numberOf(id), id]));
  return { list: [...back.keys()], of: numberOf, idOf: (n) => back.get(n) ?? '' };
}
