/**
 * A session's queue when the session takes another id (a /clear, a resume), and when a saved workspace puts it on a new
 * card (Dec 24 2026): what a window saves then, and what the Mac holds afterwards. The Mac here follows the rules of
 * db.ts `migrateSessionId` and of the save route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { joinQueues } from '@/lib/queueJoin';
import type { QueueItem } from './queueStore';

type Store = typeof import('./queueStore')['useQueueStore'];
interface Row { items: QueueItem[]; updatedAt: number }

const OLD = 'term-old';
const NEW = 'thread-1';
const mk = (id: number, sessionId = OLD): QueueItem => ({ id, sessionId, text: `Prompt ${id}`, position: id - 1, createdAt: 1 });
const ids = (items: readonly QueueItem[] | undefined) => items?.map((it) => it.id);
const listOf = (store: Store, sessionId: string) => ids(store.getState().queues.get(sessionId));
const saved = () => vi.advanceTimersByTimeAsync(1_000);

function startMac() {
  let version = 1_000;
  const rows = new Map<string, Row>();
  const movedTo = new Map<string, string>();
  const windows: Store[] = [];
  const saves: { sessionId: string; items: number[]; base?: number; replaces?: string[] }[] = [];
  let hold: Promise<void> | null = null;
  const answer = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

  const save = (asked: string, body: { items: QueueItem[]; baseUpdatedAt?: number; replaces?: string[] }): Response => {
    const sessionId = movedTo.get(asked) ?? asked;
    saves.push({ sessionId: asked, items: body.items.map((it) => it.id), base: body.baseUpdatedAt, replaces: body.replaces });
    const row = rows.get(sessionId);
    if (row && body.baseUpdatedAt !== undefined && row.updatedAt !== body.baseUpdatedAt) {
      return answer({ code: 'stale', queue: { ...row, automation: null } }, 409);
    }
    for (const id of body.replaces ?? []) rows.delete(id);
    rows.set(sessionId, { items: body.items, updatedAt: ++version });
    return answer({ ok: true, updatedAt: version });
  };

  const mac = {
    saves,
    holds: (sessionId: string) => ids(rows.get(sessionId)?.items),
    /** The Mac holds this queue, and the windows hear of it (or don't). */
    keep(sessionId: string, items: QueueItem[], heardBy: Store[] = windows) {
      rows.set(sessionId, { items, updatedAt: ++version });
      for (const w of heardBy) w.getState().applyRemoteQueue(sessionId, items, null, null, version);
    },
    /** The windows hear the queue it holds. */
    tellQueue(sessionId: string, to: Store[]) {
      const row = rows.get(sessionId)!;
      for (const w of to) w.getState().applyRemoteQueue(sessionId, row.items, null, null, row.updatedAt);
    },
    version: () => version,
    async openWindow(): Promise<Store> {
      vi.resetModules();
      const { useQueueStore } = await import('./queueStore');
      windows.push(useQueueStore);
      return useQueueStore;
    },
    /** The session takes another id on the Mac. The windows hear it with `tellRekey`. */
    rekey(from: string, to: string) {
      const moved = rows.get(from);
      const there = rows.get(to);
      rows.delete(from);
      movedTo.set(from, to);
      if (moved) rows.set(to, there ? { items: joinQueues(there.items, moved.items), updatedAt: ++version } : moved);
    },
    tellRekey(from: string, to: string) {
      for (const w of windows) w.getState().migrateSession(from, to);
    },
    /** Saves wait on their way until the returned function lets them go. */
    holdSaves(): () => void {
      let go = () => {};
      hold = new Promise((resolve) => { go = () => { hold = null; resolve(); }; });
      return go;
    },
    fetch: vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
      const sessionId = /^\/api\/sessions\/([^/]+)\/queue$/.exec(url)?.[1];
      if (!sessionId || init?.method !== 'PUT') return answer({});
      if (hold) await hold;
      return save(sessionId, JSON.parse(String(init.body)));
    }),
  };
  return mac;
}

let mac: ReturnType<typeof startMac>;
beforeEach(() => {
  vi.useFakeTimers();
  mac = startMac();
  vi.stubGlobal('fetch', mac.fetch);
});
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(5_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a session takes another id', () => {
  it('what the Mac did with its queue before this window heard of the id is not undone', async () => {
    const w = await mac.openWindow();
    mac.keep(OLD, [mk(1), mk(2)]);
    mac.rekey(OLD, NEW);
    mac.keep(NEW, [mk(2)], []); // the agent took prompt 1
    mac.tellRekey(OLD, NEW);
    w.getState().add(NEW, mk(3, NEW));
    await saved();
    expect(mac.holds(NEW)).toEqual([2, 3]);
    expect(listOf(w, NEW)).toEqual([2, 3]);
  });

  it('a last prompt removed just before is not put back', async () => {
    const w = await mac.openWindow();
    mac.keep(OLD, [mk(1)]);
    w.getState().remove(OLD, 1);
    mac.rekey(OLD, NEW);
    mac.tellRekey(OLD, NEW); // before that removal was saved
    await saved();
    expect(mac.holds(NEW)).toEqual([]);
    expect(listOf(w, NEW)).toEqual([]);
    expect(mac.saves).toEqual([{ sessionId: NEW, items: [], base: 1_001, replaces: undefined }]);
  });

  it('a phone that never heard the new id’s own queue keeps it all the same', async () => {
    const phone = await mac.openWindow();
    mac.keep(NEW, [mk(7, NEW)], []); // stored when no card had this id: a phone isn't told
    mac.keep(OLD, [mk(1)]);
    mac.rekey(OLD, NEW);
    mac.tellRekey(OLD, NEW);
    await saved();
    expect(mac.holds(NEW)).toEqual([7, 1]);
    expect(listOf(phone, NEW)).toEqual([7, 1]);
  });

  it('a save refused under the old id is put right under the new one', async () => {
    const w = await mac.openWindow();
    mac.keep(OLD, [mk(1), mk(2)]);
    const go = mac.holdSaves();
    w.getState().add(OLD, mk(3));
    await saved(); // on its way, built on a list the Mac has moved on from
    mac.keep(OLD, [mk(2)], []);
    mac.rekey(OLD, NEW);
    mac.tellRekey(OLD, NEW);
    go();
    await saved();
    expect(w.getState().queues.has(OLD)).toBe(false);
    expect(listOf(w, NEW)).toEqual([2, 3]);
    expect(mac.holds(NEW)).toEqual([2, 3]);
  });
});

describe('a saved workspace puts a queue on its new card', () => {
  it('what leaves the queue before the agent takes its old id up again stays gone', async () => {
    const w = await mac.openWindow();
    mac.keep(NEW, [mk(1, NEW), mk(2, NEW)]);
    w.getState().restoreQueue(OLD, [mk(1), mk(2)], [NEW]);
    expect(w.getState().queues.has(NEW)).toBe(false);
    await saved();
    expect(mac.saves).toEqual([{ sessionId: OLD, items: [1, 2], base: 0, replaces: [NEW] }]);

    w.getState().remove(OLD, 1);
    await saved();
    expect(mac.saves[1].replaces).toBeUndefined(); // it went with the first save
    mac.rekey(OLD, NEW);
    mac.tellRekey(OLD, NEW);
    await saved();
    expect(mac.holds(NEW)).toEqual([2]);
    expect(listOf(w, NEW)).toEqual([2]);
  });

  it('and so does what left it before the new card’s first save arrived', async () => {
    const w = await mac.openWindow();
    mac.keep(NEW, [mk(1, NEW), mk(2, NEW)]);
    w.getState().restoreQueue(OLD, [mk(1), mk(2)], [NEW]);
    w.getState().remove(OLD, 1);
    mac.rekey(OLD, NEW);
    mac.tellRekey(OLD, NEW);
    await saved();
    expect(mac.holds(NEW)).toEqual([2]);
    expect(listOf(w, NEW)).toEqual([2]);
  });

  it('keeps the Mac’s copy until the save that replaces it has gone through', async () => {
    const w = await mac.openWindow();
    mac.keep(NEW, [mk(1, NEW)]);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    w.getState().restoreQueue(OLD, [mk(1)], [NEW]);
    await saved();
    vi.stubGlobal('fetch', mac.fetch);
    expect(mac.holds(NEW)).toEqual([1]);
    w.getState().add(OLD, mk(2));
    await saved();
    expect(mac.saves).toEqual([{ sessionId: OLD, items: [1, 2], base: 0, replaces: [NEW] }]);
    expect(mac.holds(NEW)).toBeUndefined();
  });

  it('an answer that set out before doesn’t bring the copy back', async () => {
    const w = await mac.openWindow();
    mac.keep(NEW, [mk(1, NEW), mk(2, NEW)]);
    const before = mac.version();
    w.getState().restoreQueue(OLD, [mk(2)], [NEW]);
    w.getState().applyRemoteQueue(NEW, [mk(1, NEW), mk(2, NEW)], null, null, before); // the list read at startup
    expect(w.getState().queues.has(NEW)).toBe(false);
  });

  it('a phone that still shows the copy from before the restart doesn’t bring it back either', async () => {
    const phone = await mac.openWindow();
    mac.keep(NEW, [mk(1, NEW), mk(2, NEW)]);
    const w = await mac.openWindow();
    w.getState().restoreQueue(OLD, [mk(2)], [NEW]);
    await saved();
    mac.tellQueue(OLD, [phone]);
    mac.rekey(OLD, NEW);
    mac.tellRekey(OLD, NEW);
    phone.getState().add(NEW, mk(3, NEW));
    await saved();
    expect(mac.holds(NEW)).toEqual([2, 3]);
    expect(listOf(phone, NEW)).toEqual([2, 3]);
  });

  it('a card that kept its id only gets its list', async () => {
    const w = await mac.openWindow();
    mac.keep(NEW, [mk(1, NEW)]);
    w.getState().restoreQueue(NEW, [mk(2, NEW)], [NEW]);
    await saved();
    expect(mac.saves.map((s) => s.replaces)).toEqual([undefined]);
    expect(mac.holds(NEW)).toEqual([2]);
  });
});
