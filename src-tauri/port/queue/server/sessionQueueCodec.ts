


export interface SessionQueueRecord {
  sessionId: string;
  items: unknown[];
  automation: unknown | null;
  updatedAt: number;
}


export interface SessionQueueRow {
  session_id: string;
  items: string;
  automation: string | null;
  updated_at: number;
}


export function encodeQueue(
  items: unknown[],
  automation: unknown | null,
): { items: string; automation: string | null } {
  return {
    items: JSON.stringify(items),
    // `undefined` and `null` both mean "no automation recorded" — normalized
    // to SQL NULL so a round-trip can't turn one into the literal string
    // "undefined", which would then fail to parse on the way back out.
    automation: automation == null ? null : JSON.stringify(automation),
  };
}


export function decodeQueueRow(row: SessionQueueRow | undefined | null): SessionQueueRecord | null {
  if (!row) return null;
  let items: unknown;
  try {
    items = JSON.parse(row.items);
  } catch {
    return null;
  }
  // A non-array `items` would break every consumer downstream (they all map
  // or spread it), so it is rejected here rather than propagated.
  if (!Array.isArray(items)) return null;

  let automation: unknown = null;
  if (row.automation != null) {
    try {
      automation = JSON.parse(row.automation);
    } catch {
      // Malformed automation alone does NOT discard the row — the items are
      // the valuable part, and losing a paused flag is far cheaper than
      // losing a queue of prompts.
      automation = null;
    }
  }

  return {
    sessionId: row.session_id,
    items,
    automation,
    updatedAt: typeof row.updated_at === 'number' ? row.updated_at : 0,
  };
}


export function nextQueueVersion(previous: number | null | undefined, now: number): number {
  return typeof previous === 'number' && previous >= now ? previous + 1 : now;
}


export function isStaleQueueWrite(stored: number | null | undefined, base: number | null | undefined): boolean {
  return typeof base === 'number' && typeof stored === 'number' && stored !== base;
}


export function appendPausedItem(
  items: readonly unknown[],
  sessionId: string,
  text: string,
  now: number,
  images: ReadonlyArray<{ name: string; dataUrl: string }> = [],
): unknown[] {
  let maxId = 0;
  let maxPosition = -1;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { id?: unknown; position?: unknown };
    if (typeof rec.id === 'number' && Number.isFinite(rec.id)) maxId = Math.max(maxId, rec.id);
    if (typeof rec.position === 'number' && Number.isFinite(rec.position)) maxPosition = Math.max(maxPosition, rec.position);
  }
  const added = {
    id: Math.max(now, maxId + 1),
    sessionId,
    text,
    position: Math.max(maxPosition + 1, items.length),
    createdAt: now,
    disabled: true,
    // The queue's own attachment shape (QueueImageAttachment), uploaded when the item is sent.
    ...(images.length > 0 ? { images: images.map(({ name, dataUrl }) => ({ name, dataUrl })) } : {}),
  };
  return [...items, added];
}
