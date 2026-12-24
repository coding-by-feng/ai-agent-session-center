/**
 * The shared queue with MORE THAN ONE WRITER — two windows of one device (the docked
 * queue and a float), or two devices.
 *
 * queueStore.test.ts drives one store and hands it the other side's messages by hand.
 * That cannot show the failure that matters here, which lives BETWEEN two stores:
 * each pushes its whole list a moment after an edit, the server keeps the last one,
 * and a window that applies the other's list wholesale throws its own edits away.
 * So these tests load the store module twice (`vi.resetModules()`), the way two
 * windows are two JS contexts, and wire both to one fake server that records every
 * PUT and broadcasts it to every window — the sender included — like the real one.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { QueueItem } from './queueStore';

type QueueModule = typeof import('./queueStore');

interface Win {
  store: QueueModule['useQueueStore'];
  /** This window's origin id, the one its pushes are stamped with. */
  origin: string;
}

interface Put {
  sessionId: string;
  items: QueueItem[];
  automation: unknown;
  originClientId: string;
  keepalive: boolean;
  /** The version the window built this list on, when it named one. */
  baseUpdatedAt?: number;
  /** The version the server stored it as. */
  updatedAt?: number;
}

const mk = (id: number, sessionId = 's1', over: Partial<QueueItem> = {}): QueueItem => ({
  id,
  sessionId,
  text: `Prompt #${id}`,
  position: id - 1,
  createdAt: 1,
  ...over,
});

const idsOf = (items: readonly QueueItem[] | undefined) => (items ?? []).map((i) => i.id);
const queueOf = (w: Win, sessionId = 's1') => idsOf(w.store.getState().queues.get(sessionId));

/** A fresh JS context's worth of the store: its own module state, its own window id. */
async function openWindow(): Promise<Win> {
  vi.resetModules();
  const mod = await import('./queueStore');
  const identity = await import('@/lib/deviceIdentity');
  return { store: mod.useQueueStore, origin: identity.getWindowOriginId() };
}

/** A window whose IndexedDB holds `rows` (Dexie has no IndexedDB under jsdom). */
async function openWindowWithDb(rows: Array<Record<string, unknown>>): Promise<Win> {
  vi.resetModules();
  vi.doMock('@/lib/db', () => ({
    db: {
      queueAutomation: {
        toArray: async () => [],
        put: async () => undefined,
        delete: async () => undefined,
      },
      promptQueue: {
        toArray: async () => rows,
        where: () => ({ equals: () => ({ primaryKeys: async () => [] }) }),
        bulkDelete: async () => undefined,
        bulkAdd: async () => undefined,
      },
      transaction: async (_mode: string, _table: unknown, fn: () => Promise<void>) => fn(),
    },
  }));
  const mod = await import('./queueStore');
  const identity = await import('@/lib/deviceIdentity');
  return { store: mod.useQueueStore, origin: identity.getWindowOriginId() };
}

/**
 * The server: keeps the last PUT per session, answers `GET /api/queues`, and
 * broadcasts every PUT to every window — including the sender, which must ignore it.
 *
 * `refuse` stands in for the route's own refusals (a queue over its 8 MB cap answers 400
 * and changes nothing); `holdNextPut` keeps the next PUT on the wire — unhandled — until
 * `release`; `write` is a write the server makes itself (a central's queue tool), told to
 * every window under its own origin.
 *
 * Every stored list gets a version, carried on the broadcast and the PUT's answer like the real
 * route's `updatedAt`. With `versioned` the server also does what the route does with a save that
 * names an older version than the one stored (`baseUpdatedAt`): 409, the current list, nothing
 * written (`stale`). Without it, it ignores the base, as a server from before versions did.
 * `deafen` stops a window hearing broadcasts: a phone whose socket died while it slept.
 */
function startServer(windows: () => Win[], opts: { refuse?: (put: Put) => boolean; versioned?: boolean } = {}) {
  const records = new Map<string, Put>();
  const puts: Put[] = [];
  const refused: Put[] = [];
  const stale: Put[] = [];
  const held: Array<() => void> = [];
  const deaf = new Set<Win>();
  let holdNext = false;
  let version = 100;
  const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value ?? null)) as T;

  const tellEveryWindow = (put: Put) => {
    for (const w of windows()) {
      if (deaf.has(w)) continue;
      w.store.getState().applyRemoteQueue(
        put.sessionId,
        clone(put.items),
        clone(put.automation) as never,
        put.originClientId,
        put.updatedAt,
      );
    }
  };

  /** What the route does with a PUT once it handles it. */
  const handle = (put: Put): Response => {
    if (opts.refuse?.(put)) {
      refused.push(put);
      return new Response('{"success":false,"error":"Queue payload too large to sync"}', { status: 400 });
    }
    const current = records.get(put.sessionId);
    if (opts.versioned && current && typeof put.baseUpdatedAt === 'number' && current.updatedAt !== put.baseUpdatedAt) {
      stale.push(put);
      const queue = { items: current.items, automation: current.automation, updatedAt: current.updatedAt };
      return new Response(JSON.stringify({ success: false, code: 'stale', error: 'stale', queue }), { status: 409 });
    }
    const stored = { ...put, updatedAt: ++version };
    puts.push(stored);
    records.set(put.sessionId, stored);
    tellEveryWindow(stored);
    return new Response(JSON.stringify({ ok: true, updatedAt: stored.updatedAt }), { status: 200 });
  };

  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const match = /^\/api\/sessions\/([^/]+)\/queue$/.exec(url);
    if (match && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as {
        items: QueueItem[];
        automation: unknown;
        originClientId: string;
        baseUpdatedAt?: number;
      };
      const put: Put = {
        sessionId: decodeURIComponent(match[1]),
        items: body.items,
        automation: body.automation ?? null,
        originClientId: body.originClientId,
        keepalive: init.keepalive === true,
        ...(typeof body.baseUpdatedAt === 'number' ? { baseUpdatedAt: body.baseUpdatedAt } : {}),
      };
      if (holdNext) {
        holdNext = false;
        return new Promise<Response>((resolve) => held.push(() => resolve(handle(put))));
      }
      return handle(put);
    }
    if (url === '/api/queues') {
      const queues = [...records.values()].map((p) => ({
        sessionId: p.sessionId,
        items: p.items,
        automation: p.automation,
        updatedAt: p.updatedAt ?? 0,
      }));
      return new Response(JSON.stringify({ queues }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  });

  return {
    fetchMock,
    puts,
    refused,
    /** Saves refused as built on an older version (`versioned` only). */
    stale,
    /** Put a record on the server without a window having pushed it. */
    preload(sessionId: string, items: QueueItem[]) {
      records.set(sessionId, { sessionId, items, automation: null, originClientId: '', keepalive: false, updatedAt: ++version });
    },
    /** The server's own write (a central's queue tool): stored, then told to every window under `origin`. */
    write(sessionId: string, items: QueueItem[], origin: string) {
      const put: Put = { sessionId, items, automation: null, originClientId: origin, keepalive: false, updatedAt: ++version };
      records.set(sessionId, put);
      tellEveryWindow(put);
    },
    /** From now on `win` hears no broadcast (its socket died); `hear` undoes it. */
    deafen(win: Win) {
      deaf.add(win);
    },
    hear(win: Win) {
      deaf.delete(win);
    },
    /** Keep the next PUT on the wire, unhandled, until `release`. */
    holdNextPut() {
      holdNext = true;
    },
    /** Let every held PUT reach the route now. */
    release() {
      for (const land of held.splice(0)) land();
    },
    final: (sessionId: string) => idsOf(records.get(sessionId)?.items),
    putsFor: (sessionId: string) => puts.filter((p) => p.sessionId === sessionId),
    /** Only the pushes this window sent. */
    putsBy: (win: Win, sessionId: string) =>
      puts.filter((p) => p.sessionId === sessionId && p.originClientId === win.origin),
  };
}

/** Give `win` a synced copy of `items` — as if it had just pulled them from the server. */
function sync(win: Win, items: QueueItem[], sessionId = 's1'): void {
  win.store.getState().applyRemoteQueue(sessionId, items.map((it, i) => ({ ...it, position: i })), null, null);
}

/** Let any zero-delay timers a store scheduled for itself run. */
const settle = () => vi.advanceTimersByTimeAsync(1);

function begin() {
  vi.useFakeTimers();
}

afterEach(async () => {
  // Every store module this file loads keeps its pagehide listener for the life of the file, so a
  // push a test left waiting would be flushed by a LATER test's pagehide. Let them all go first.
  await vi.advanceTimersByTimeAsync(5000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('@/lib/db');
});

describe('two windows of one device', () => {
  it("applies the sibling window's real push, and drops its own echo", async () => {
    begin();
    const a = await openWindow();
    const b = await openWindow();
    const server = startServer(() => [a, b]);
    vi.stubGlobal('fetch', server.fetchMock);

    a.store.getState().add('s1', mk(1));
    await vi.advanceTimersByTimeAsync(500);

    expect(server.puts).toHaveLength(1);
    expect(server.puts[0].originClientId).toBe(a.origin);
    // Same device, different window: the stamps must differ or one window would
    // discard the other's updates as "my own echo".
    expect(a.origin).not.toBe(b.origin);
    expect(queueOf(b)).toEqual([1]); // the sibling applied it
    expect(queueOf(a)).toEqual([1]); // its own echo changed nothing

    // And nothing bounced back: B applied A's list but did not push it again.
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.puts).toHaveLength(1);
  });

  it('with nothing pending, an incoming list replaces this one — and is not pushed back', async () => {
    begin();
    const m = await openWindow();
    const f = await openWindow();
    const server = startServer(() => [m, f]);
    vi.stubGlobal('fetch', server.fetchMock);
    sync(m, [mk(1), mk(2)]);
    sync(f, [mk(1), mk(2)]);
    await settle();

    f.store.getState().add('s1', mk(3));
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(m)).toEqual([1, 2, 3]);
    expect(server.puts).toHaveLength(1);
  });

  it('does not bring back an item this window sent and removed when the other window’s push lands first', async () => {
    // The reviewer's timeline. F adds Z; about 100 ms later M's scheduler finishes sending X
    // and removes it. F's push (built before it knew) reaches the server first.
    begin();
    const m = await openWindow(); // the window whose scheduler sends
    const f = await openWindow(); // the float
    const server = startServer(() => [m, f]);
    vi.stubGlobal('fetch', server.fetchMock);
    sync(m, [mk(1), mk(2)]);
    sync(f, [mk(1), mk(2)]);
    await settle();

    f.store.getState().add('s1', mk(3)); // t=0 — F's push is due at 400
    await vi.advanceTimersByTimeAsync(100);
    m.store.getState().remove('s1', 1); // t=100 — M's push is due at 500
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(m)).toEqual([2, 3]); // X stays gone — it would be sent twice
    expect(queueOf(f)).toEqual([2, 3]); // F kept its own add and learned of the removal
    expect(server.final('s1')).toEqual([2, 3]); // and the server agrees with both
  });

  it('keeps a pending add when the other window’s push removed an item', async () => {
    // The mirror image: M's add must not be lost to F's removal arriving first.
    begin();
    const m = await openWindow();
    const f = await openWindow();
    const server = startServer(() => [m, f]);
    vi.stubGlobal('fetch', server.fetchMock);
    sync(m, [mk(1), mk(2)]);
    sync(f, [mk(1), mk(2)]);
    await settle();

    f.store.getState().remove('s1', 1); // t=0 — F's push is due at 400
    await vi.advanceTimersByTimeAsync(100);
    m.store.getState().add('s1', mk(3)); // t=100 — M's push is due at 500
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(m)).toEqual([2, 3]);
    expect(queueOf(f)).toEqual([2, 3]);
    expect(server.final('s1')).toEqual([2, 3]);
  });

  it('lets a remote deletion beat a pending edit of the same item', async () => {
    begin();
    const m = await openWindow();
    const f = await openWindow();
    const server = startServer(() => [m, f]);
    vi.stubGlobal('fetch', server.fetchMock);
    sync(m, [mk(1), mk(2)]);
    sync(f, [mk(1), mk(2)]);
    await settle();

    f.store.getState().remove('s1', 2); // F sent #2 and removed it
    await vi.advanceTimersByTimeAsync(100);
    m.store.getState().updateItem('s1', 2, { text: 'edited in M' }); // too late: it is gone
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(m)).toEqual([1]);
    expect(queueOf(f)).toEqual([1]);
    expect(server.final('s1')).toEqual([1]);
  });

  it('keeps this window’s edit to an item the other window did not touch', async () => {
    begin();
    const m = await openWindow();
    const f = await openWindow();
    const server = startServer(() => [m, f]);
    vi.stubGlobal('fetch', server.fetchMock);
    sync(m, [mk(1), mk(2)]);
    sync(f, [mk(1), mk(2)]);
    await settle();

    f.store.getState().add('s1', mk(3));
    await vi.advanceTimersByTimeAsync(100);
    m.store.getState().updateItem('s1', 2, { text: 'edited in M' });
    await vi.advanceTimersByTimeAsync(2000);

    const textIn = (w: Win) => w.store.getState().queues.get('s1')?.find((i) => i.id === 2)?.text;
    expect(queueOf(m)).toEqual([1, 2, 3]);
    expect(textIn(m)).toBe('edited in M');
    expect(textIn(f)).toBe('edited in M'); // it reached the other window too
  });
});

describe('what the merge starts from (the last list known to match the server)', () => {
  it('is the list a pull from the server returned', async () => {
    begin();
    const w = await openWindowWithDb([]);
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);
    server.preload('s1', [mk(1), mk(2)]);

    await w.store.getState().syncFromServer();
    w.store.getState().remove('s1', 1); // M's scheduler consumed #1
    // The float's push, built before it saw that, arrives while M's own is pending.
    w.store.getState().applyRemoteQueue('s1', [mk(1), mk(2, 's1', { position: 1 }), mk(3, 's1', { position: 2 })], null, 'other-window');
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(w)).toEqual([2, 3]);
    expect(server.final('s1')).toEqual([2, 3]);
  });

  it('is the list this window loaded from IndexedDB, so the boot sync does not double every item', async () => {
    // IndexedDB hands out its own auto-increment ids; the server's copy carries the ids the
    // window that pushed it was using. Without a base, the loaded items look like this window's
    // own additions and the same prompts appear twice, each once under each id.
    begin();
    const w = await openWindowWithDb([
      { id: 11, sessionId: 's1', text: 'Prompt #1', position: 0, createdAt: 1 },
      { id: 12, sessionId: 's1', text: 'Prompt #2', position: 1, createdAt: 1 },
    ]);
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);
    server.preload('s1', [mk(101, 's1', { position: 0 }), mk(102, 's1', { position: 1 })]);

    await w.store.getState().loadFromDb();
    await settle(); // loadFromDb's own zero-delay "this write came from IndexedDB" flag
    expect(queueOf(w)).toEqual([11, 12]);
    w.store.getState().add('s1', mk(99, 's1', { position: 2 })); // an edit made before the sync lands
    await w.store.getState().syncFromServer();
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(w)).toEqual([101, 102, 99]);
    expect(server.final('s1')).toEqual([101, 102, 99]);
  });

  it('follows the session across a re-key', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);
    sync(w, [mk(1, 'old'), mk(2, 'old')], 'old');
    await settle();

    w.store.getState().migrateSession('old', 'new');
    w.store.getState().remove('new', 1);
    w.store.getState().applyRemoteQueue('new', [mk(1, 'new'), mk(2, 'new', { position: 1 }), mk(3, 'new', { position: 2 })], null, 'other-window');
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(w, 'new')).toEqual([2, 3]);
  });

  it('moves up to what this window pushed once the server has accepted it', async () => {
    // #2 was added and pushed (so the server holds it), then consumed here. The other
    // window's list, built while #2 still existed, must not bring it back: the removal is
    // measured against the pushed list, not against the older synced one that never had #2.
    begin();
    const w = await openWindow();
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);
    sync(w, [mk(1)]);
    await settle();

    w.store.getState().add('s1', mk(2));
    await vi.advanceTimersByTimeAsync(500); // pushed [1,2] and confirmed
    w.store.getState().remove('s1', 2); // consumed #2 afterwards
    // Another window's push, built from [1,2], arrives while this removal is pending.
    w.store.getState().applyRemoteQueue('s1', [mk(1), mk(2, 's1', { position: 1 }), mk(3, 's1', { position: 2 })], null, 'other-window');
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(w)).toEqual([1, 3]);
  });
});

describe('a push that finishes late', () => {
  it('does not overwrite what a newer list from the server established', async () => {
    // M's push is still on the wire when the other window's list arrives and is applied.
    // When M's response finally comes back it says nothing about what the server holds NOW,
    // so it must not rewind the merge base to the list M sent.
    begin();
    const w = await openWindow();
    let release!: (res: Response) => void;
    const held = new Promise<Response>((resolve) => { release = resolve; });
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      calls.push(`${init?.method ?? 'GET'} ${String(input)}`);
      return init?.method === 'PUT' ? held : new Response('{}', { status: 200 });
    }));
    sync(w, [mk(1)]);
    await settle();

    w.store.getState().updateItem('s1', 1, { text: 'edited here' });
    await vi.advanceTimersByTimeAsync(500); // the push is out, unanswered
    expect(calls.filter((c) => c.startsWith('PUT'))).toHaveLength(1);

    // The other window's list lands now: #2 exists, and this window replaces its list with it.
    w.store.getState().applyRemoteQueue('s1', [mk(1), mk(2, 's1', { position: 1 })], null, 'other-window');
    release(new Response('{"ok":true}', { status: 200 }));
    await settle();

    // #2 is sent and removed here; then a stale list that still has it comes in.
    w.store.getState().remove('s1', 2);
    w.store.getState().applyRemoteQueue(
      's1', [mk(1), mk(2, 's1', { position: 1 }), mk(3, 's1', { position: 2 })], null, 'other-window',
    );

    expect(queueOf(w)).toEqual([1, 3]);
  });
});

describe('a central write while the server lacks this window’s edits (Ruling 54)', () => {
  // The route refuses a queue over its 8 MB cap: two pasted Retina screenshots are enough.
  const SCREENSHOTS = 'two retina screenshots';
  const tooBig = (put: Put) => put.items.some((i) => i.text === SCREENSHOTS);

  it('a central write merges instead of replacing while the window’s last push failed', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w], { refuse: tooBig });
    vi.stubGlobal('fetch', server.fetchMock);
    server.preload('s1', [mk(1), mk(2)]);
    sync(w, [mk(1), mk(2)]);
    await settle();

    w.store.getState().add('s1', mk(3, 's1', { text: SCREENSHOTS, position: 2 }));
    await vi.advanceTimersByTimeAsync(500); // refused: the server keeps [1, 2]
    w.store.getState().remove('s1', 1); // the scheduler sent once-item #1 and took it out
    await vi.advanceTimersByTimeAsync(500); // refused too
    expect(server.refused).toHaveLength(2);
    expect(server.final('s1')).toEqual([1, 2]);

    // A central adds #9 to the row the server holds, which still has #1.
    server.write('s1', [mk(1), mk(2), mk(9, 's1', { position: 2 })], 'mcp:central-1');
    await vi.advanceTimersByTimeAsync(500);

    // #1 does not come back to be sent again, the central's #9 is in, and the screenshots prompt is kept (after the
    // server's items, where the merge puts this window's own adds).
    expect(queueOf(w)).toEqual([2, 9, 3]);
  });

  it('installs the server’s list as it is again once a push has gone through, and does not push it back', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w], { refuse: tooBig });
    vi.stubGlobal('fetch', server.fetchMock);
    server.preload('s1', [mk(1)]);
    sync(w, [mk(1)]);
    await settle();

    w.store.getState().add('s1', mk(2, 's1', { text: SCREENSHOTS, position: 1 }));
    await vi.advanceTimersByTimeAsync(500); // refused
    w.store.getState().remove('s1', 2); // the person takes the screenshots out again
    await vi.advanceTimersByTimeAsync(500); // this one goes through
    expect(server.final('s1')).toEqual([1]);
    const pushed = server.puts.length;

    server.write('s1', [mk(1), mk(9, 's1', { position: 1 })], 'mcp:central-1');
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(w)).toEqual([1, 9]);
    expect(server.puts).toHaveLength(pushed);
  });

  it('a central write handled while the window’s PUT is on the wire keeps both edits', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);
    server.preload('s1', [mk(1), mk(2)]);
    sync(w, [mk(1), mk(2)]);
    await settle();

    w.store.getState().remove('s1', 1); // the scheduler sent #1 and took it out
    server.holdNextPut();
    await vi.advanceTimersByTimeAsync(500); // the PUT has left; the server has not handled it yet
    expect(server.fetchMock).toHaveBeenCalledTimes(1);

    // A central's write, built from the row the server still holds.
    server.write('s1', [mk(1), mk(2), mk(9, 's1', { position: 2 })], 'mcp:central-1');
    expect(queueOf(w)).toEqual([2, 9]); // #1 stays gone, #9 is in

    server.release(); // the window's PUT lands, then the merged list follows it
    await vi.advanceTimersByTimeAsync(2000);

    expect(server.final('s1')).toEqual([2, 9]);
    expect(queueOf(w)).toEqual([2, 9]);
  });

  it('takes no word from a push that fails after a newer one went through', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w], { refuse: tooBig });
    vi.stubGlobal('fetch', server.fetchMock);
    server.preload('s1', [mk(1)]);
    sync(w, [mk(1)]);
    await settle();

    w.store.getState().add('s1', mk(2, 's1', { text: SCREENSHOTS, position: 1 }));
    server.holdNextPut();
    await vi.advanceTimersByTimeAsync(500); // the big push is on the wire
    w.store.getState().remove('s1', 2);
    await vi.advanceTimersByTimeAsync(500); // the newer push goes through
    server.release(); // and the older one is refused only now
    await settle();
    expect(server.refused).toHaveLength(1);
    const pushed = server.puts.length;

    server.write('s1', [mk(1), mk(9, 's1', { position: 1 })], 'mcp:central-1');
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(w)).toEqual([1, 9]);
    expect(server.puts).toHaveLength(pushed); // the server holds this window's list: nothing to merge or send
  });
});

describe('a local edit is never swallowed by a remote apply', () => {
  it('pushes an edit made right after the server’s list was installed', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);

    // No timer turn between the two: the old zero-delay "skip the next push" flag was still set.
    w.store.getState().applyRemoteQueue('s1', [mk(1)], null, 'someone-else');
    w.store.getState().add('s1', mk(2));
    await vi.advanceTimersByTimeAsync(500);

    expect(server.puts).toHaveLength(1);
    expect(idsOf(server.puts[0].items)).toEqual([1, 2]);
  });

  it('does not push back the list it just installed', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);

    w.store.getState().applyRemoteQueue('s1', [mk(1), mk(2)], null, 'someone-else');
    await vi.advanceTimersByTimeAsync(2000);

    expect(server.puts).toHaveLength(0);
  });

  it('does not push back remote automation, but does push a local change made right after it', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);
    const { DEFAULT_AUTOMATION } = await import('./queueStore');

    w.store.getState().applyRemoteQueue('s1', [], { ...DEFAULT_AUTOMATION, paused: true }, 'someone-else');
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.puts).toHaveLength(0);

    w.store.getState().applyRemoteQueue('s2', [], { ...DEFAULT_AUTOMATION, paused: true }, 'someone-else');
    w.store.getState().setPaused('s2', false); // the user's own toggle, in the same tick
    await vi.advanceTimersByTimeAsync(500);

    const sent = server.putsFor('s2');
    expect(sent).toHaveLength(1);
    expect((sent[0].automation as { paused: boolean }).paused).toBe(false);
  });

  it('still recognises a list as the server’s after other changes have happened in between', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);

    w.store.getState().applyRemoteQueue('s1', [mk(1)], null, 'someone-else');
    await vi.advanceTimersByTimeAsync(10);
    w.store.getState().applyRemoteQueue('s1', [mk(1), mk(2, 's1', { position: 1 })], null, 'someone-else');
    await vi.advanceTimersByTimeAsync(2000);

    expect(server.puts).toHaveLength(0);
  });
});

describe('closing the window with a push still waiting', () => {
  it('sends it at once, as a keepalive request, instead of losing it', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);

    w.store.getState().add('s1', mk(1));
    expect(server.puts).toHaveLength(0); // still inside the debounce
    window.dispatchEvent(new Event('pagehide'));

    const sent = server.putsBy(w, 's1');
    expect(sent).toHaveLength(1);
    expect(sent[0].keepalive).toBe(true);
    expect(idsOf(sent[0].items)).toEqual([1]);
    expect(sent[0].originClientId).toBe(w.origin);

    // The timer that would have sent it is gone: it is not sent twice.
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.putsBy(w, 's1')).toHaveLength(1);
  });

  it('flushes every session that has a push waiting, each with its latest state', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);

    w.store.getState().add('a', mk(1, 'a'));
    w.store.getState().add('a', mk(2, 'a', { position: 1 }));
    w.store.getState().add('b', mk(3, 'b'));
    window.dispatchEvent(new Event('pagehide'));

    expect(idsOf(server.putsBy(w, 'a')[0].items)).toEqual([1, 2]);
    expect(idsOf(server.putsBy(w, 'b')[0].items)).toEqual([3]);
  });

  it('sends nothing when nothing is waiting', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);

    w.store.getState().add('s1', mk(1));
    await vi.advanceTimersByTimeAsync(500); // pushed normally
    server.puts.length = 0;
    window.dispatchEvent(new Event('pagehide'));

    expect(server.putsBy(w, 's1')).toHaveLength(0);
  });
});

describe('a window that missed an update saves an edit (versioned saves, Nov 7 2026)', () => {
  // The Mac's scheduler sent prompt 1 and removed it while the phone's socket was dead. The phone
  // then sent prompt 3 by hand, which removes it from the phone's old list [1, 2, 3], and saved
  // [1, 2]: the server kept the last list saved, so prompt 1 came back and waited to be sent again.
  async function missedUpdate(versioned: boolean) {
    begin();
    const mac = await openWindow();
    const phone = await openWindow();
    const server = startServer(() => [mac, phone], { versioned });
    vi.stubGlobal('fetch', server.fetchMock);
    server.write('s1', [mk(1), mk(2), mk(3)], 'central'); // both hear it, with its version
    await settle();

    server.deafen(phone);
    mac.store.getState().remove('s1', 1); // the queue sent prompt 1
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.final('s1')).toEqual([2, 3]);
    expect(queueOf(phone)).toEqual([1, 2, 3]); // the phone never heard

    phone.store.getState().remove('s1', 3); // SEND on prompt 3 from the old list
    await vi.advanceTimersByTimeAsync(3000);
    return { mac, phone, server };
  }

  it('the stale save is refused, merged with what the server holds, and saved again', async () => {
    const { mac, phone, server } = await missedUpdate(true);
    expect(server.stale).toHaveLength(1);
    expect(idsOf(server.stale[0].items)).toEqual([1, 2]);
    expect(server.final('s1')).toEqual([2]); // prompt 1 stays sent, prompt 3 stays sent
    expect(queueOf(phone)).toEqual([2]);
    server.hear(phone);
    expect(queueOf(mac)).toEqual([2]); // the Mac heard the merged save
  });

  it('without the version check the sent prompt comes back (what happened before)', async () => {
    const { server } = await missedUpdate(false);
    expect(server.final('s1')).toEqual([1, 2]);
  });

  it('a save names the version of the list it was built on', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w], { versioned: true });
    vi.stubGlobal('fetch', server.fetchMock);
    server.write('s1', [mk(1), mk(2)], 'central');
    await settle();
    const known = server.putsFor('s1').length;

    w.store.getState().remove('s1', 1);
    await vi.advanceTimersByTimeAsync(1000);
    const first = server.putsFor('s1')[known];
    expect(first.baseUpdatedAt).toBe(101); // the central's write
    w.store.getState().remove('s1', 2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.putsFor('s1')[known + 1].baseUpdatedAt).toBe(first.updatedAt); // its own save's answer
    expect(server.stale).toHaveLength(0);
  });

  it('before it has heard one, it says so: written where the Mac has no queue', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w], { versioned: true });
    vi.stubGlobal('fetch', server.fetchMock);
    sync(w, [mk(1), mk(2)]); // installed with no version (an IndexedDB load, an old server)

    w.store.getState().remove('s1', 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.putsFor('s1')[0].baseUpdatedAt).toBe(0);
    expect(server.final('s1')).toEqual([2]);
  });

  it('and joined to the queue the Mac has, which this window was never told of (a session shared a moment ago)', async () => {
    begin();
    const phone = await openWindow();
    const server = startServer(() => [phone], { versioned: true });
    vi.stubGlobal('fetch', server.fetchMock);
    server.preload('s1', [mk(1), mk(2)]);

    phone.store.getState().add('s1', mk(3));
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.final('s1')).toEqual([1, 2, 3]);
    expect(queueOf(phone)).toEqual([1, 2, 3]);
  });

  it('stops retrying after repeated refusals and keeps its own list', async () => {
    begin();
    const w = await openWindow();
    const server = startServer(() => [w], { versioned: true });
    vi.stubGlobal('fetch', server.fetchMock);
    server.write('s1', [mk(1), mk(2)], 'central');
    await settle();
    server.deafen(w);
    // Another writer moves the list on before each of this window's saves lands.
    const realFetch = server.fetchMock.getMockImplementation()!;
    server.fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') server.write('s1', [mk(1), mk(2), mk(9)], 'central');
      return realFetch(input, init);
    });

    w.store.getState().remove('s1', 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.stale.length).toBeGreaterThanOrEqual(2);
    expect(server.stale.length).toBeLessThanOrEqual(4); // bounded, not a PUT every 400 ms forever
    expect(queueOf(w)).not.toContain(1); // its removal is never undone

    // The other writer goes quiet. The person's next edit is a new save: refused once, merged
    // with what the server holds, and saved — not refused forever on the count the last one used up.
    server.fetchMock.mockImplementation(realFetch);
    w.store.getState().remove('s1', 2);
    await vi.advanceTimersByTimeAsync(3000);
    expect(server.final('s1')).toEqual([9]);
    expect(queueOf(w)).toEqual([9]);
  });
});

describe('syncFromServer', () => {
  const localRows = [{ id: 7, sessionId: 'local-only', text: 'Prompt #7', position: 0, createdAt: 1 }];

  it('seeds a session the server has never heard of from this window’s own copy', async () => {
    begin();
    const w = await openWindowWithDb(localRows);
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);

    await w.store.getState().loadFromDb();
    await w.store.getState().syncFromServer();
    await vi.advanceTimersByTimeAsync(500);

    expect(idsOf(server.putsFor('local-only')[0].items)).toEqual([7]);
  });

  it('pulls without seeding when asked not to, so a window can never recreate a deleted server record', async () => {
    begin();
    const w = await openWindowWithDb(localRows);
    const server = startServer(() => [w]);
    vi.stubGlobal('fetch', server.fetchMock);
    server.preload('other', [mk(5, 'other')]);

    await w.store.getState().loadFromDb();
    await w.store.getState().syncFromServer({ seed: false });
    await vi.advanceTimersByTimeAsync(2000);

    expect(queueOf(w, 'other')).toEqual([5]); // the pull still applied
    expect(server.puts).toHaveLength(0); // and nothing was created from the local copy
  });
});
