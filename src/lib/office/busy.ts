/**
 * Who sits in the Working area right now. A session goes there once it has been busy for a moment and goes home a little
 * after it is done, so a quick reply sends no robot across the office and back. Pure; the scene calls it when the sessions
 * change and again at `nextAt`.
 */
export const JOIN_MS = 3_000;
export const HOME_MS = 10_000;

export interface BusySession { id: string; replaces?: string; /** Working, or waiting for the person's answer. */ busy: boolean; done: boolean }
interface Entry { busy: boolean; since: number; working: boolean; /** Its last turn has ended and nobody looked yet: it sits at the front of its room, and stays there while it starts anew. */ front: boolean }
export interface BusyState { entries: ReadonlyMap<string, Entry>; /** When the next one is due to move, or null. */ nextAt: number | null }

const dueAt = (e: Entry): number | null => (e.busy === e.working ? null : e.since + (e.busy ? JOIN_MS : HOME_MS));

export function nextBusy(prev: BusyState | null, sessions: readonly BusySession[], now: number): BusyState {
  const opening = prev === null || prev.entries.size === 0;
  const entries = new Map(sessions.map((s): [string, Entry] => {
    const before = prev?.entries.get(s.id) ?? (s.replaces ? prev?.entries.get(s.replaces) : undefined);
    const front = s.busy ? before?.front ?? false : s.done;
    // Whoever is busy when the office opens, or when the first sessions arrive, is at work already.
    if (!before) return [s.id, { busy: s.busy, since: now, working: opening && s.busy, front }];
    const since = before.busy === s.busy ? before.since : now;
    const due = dueAt({ ...before, busy: s.busy, since });
    const next = { busy: s.busy, since, working: due !== null && now >= due ? s.busy : before.working, front };
    const same = next.busy === before.busy && next.since === before.since && next.working === before.working && next.front === before.front;
    return [s.id, same ? before : next];
  }));
  const dues = [...entries.values()].flatMap((e) => dueAt(e) ?? []);
  const nextAt = dues.length > 0 ? Math.min(...dues) : null;
  const unchanged = prev !== null && prev.entries.size === entries.size && [...entries].every(([id, e]) => prev.entries.get(id) === e);
  return unchanged ? prev : { entries, nextAt };
}
