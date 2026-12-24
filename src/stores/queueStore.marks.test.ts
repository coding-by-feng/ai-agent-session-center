/**
 * The Mac's marks on queue items, and saving a list before the Mac is asked to send from it (Dec 24 2026).
 *
 * The Mac sends queue items itself (server/queueItemSend.ts) and says so in the item: `sending`, `not-taken`, `photo`.
 * A mark reaches a window as a small `queue_item` message with the version it made. What matters here is that a mark
 * is never pushed back as if this window had made it, never brings a sent prompt back, and that the window knows which
 * version of the list it is looking at before it asks for anything to be sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem } from './queueStore';

const { showToast } = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast }));

type QueueModule = typeof import('./queueStore');

const mk = (id: number, over: Partial<QueueItem> = {}): QueueItem => ({ id, sessionId: 's1', text: `Prompt #${id}`, position: id - 1, createdAt: id, ...over });
const sending = { id: 'send-1', state: 'sending' as const, at: 1_000 };
const notTaken = { id: 'send-1', state: 'not-taken' as const, at: 2_000, why: 'in-box' as const };
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

interface Put { items: QueueItem[]; automation: unknown; baseUpdatedAt?: number }

/** One stored queue, answering as the routes do. */
function fakeServer(start: { items: QueueItem[] | null; updatedAt: number } = { items: null, updatedAt: 0 }) {
  const server = {
    items: start.items,
    updatedAt: start.updatedAt,
    puts: [] as Put[],
    reads: 0,
    /** What the next saves answer instead of storing. */
    answer: null as null | (() => Response | Promise<Response>),
    fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (init?.method !== 'PUT') {
        server.reads += 1;
        return json({ sessionId: 's1', items: server.items, automation: null, updatedAt: server.updatedAt });
      }
      const put = JSON.parse(String(init.body)) as Put;
      server.puts.push(put);
      if (server.answer) return server.answer();
      if (server.items && put.baseUpdatedAt !== undefined && put.baseUpdatedAt !== server.updatedAt) {
        return json({ code: 'stale', queue: { items: server.items, automation: null, updatedAt: server.updatedAt } }, 409);
      }
      server.items = put.items;
      server.updatedAt += 1;
      return json({ ok: true, updatedAt: server.updatedAt });
    }),
  };
  vi.stubGlobal('fetch', server.fetch);
  return server;
}

let store: QueueModule['useQueueStore'];
const queue = (id = 's1') => store.getState().queues.get(id) ?? [];
const toasts = () => showToast.mock.calls.map(([words]) => words);
const hear = (items: QueueItem[], updatedAt: number) => store.getState().applyRemoteQueue('s1', items, null, null, updatedAt);
const mark = (itemId: number, send: QueueItem['send'] | null, updatedAt: number, prevUpdatedAt = updatedAt - 1) =>
  store.getState().applyRemoteItem({ sessionId: 's1', itemId, send: send ?? null, updatedAt, prevUpdatedAt });

async function open(rows: Array<Record<string, unknown>> = []) {
  vi.resetModules();
  const saved: Array<Record<string, unknown>> = [];
  vi.doMock('@/lib/db', () => ({
    db: {
      queueAutomation: { toArray: async () => [], put: async () => undefined, delete: async () => undefined },
      promptQueue: {
        toArray: async () => rows,
        where: () => ({ equals: () => ({ primaryKeys: async () => [] }) }),
        bulkDelete: async () => undefined,
        bulkAdd: async (added: Array<Record<string, unknown>>) => { saved.push(...added); },
      },
      transaction: async (_mode: string, _table: unknown, fn: () => Promise<void>) => fn(),
    },
  }));
  store = (await import('./queueStore')).useQueueStore;
  return { saved };
}

beforeEach(async () => {
  vi.useFakeTimers();
  showToast.mockClear();
  await open();
});

afterEach(async () => {
  await vi.advanceTimersByTimeAsync(5_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('@/lib/db');
});

describe('a mark from the Mac', () => {
  it('shows on its item and is not saved back', async () => {
    const server = fakeServer({ items: [mk(1), mk(2)], updatedAt: 10 });
    hear([mk(1), mk(2)], 10);

    mark(1, sending, 11);

    expect(queue().map((i) => i.send?.state)).toEqual(['sending', undefined]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(server.puts).toHaveLength(0);
    expect(server.reads).toBe(0);
  });

  it('comes off again, and the next save names the version it left', async () => {
    const server = fakeServer({ items: [mk(1), mk(2)], updatedAt: 12 });
    hear([mk(1), mk(2)], 10);
    mark(1, sending, 11);
    mark(1, null, 12);
    expect(queue()[0]).not.toHaveProperty('send');

    store.getState().remove('s1', 2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(server.puts.map((p) => p.baseUpdatedAt)).toEqual([12]);
  });

  it('is applied once, from the answer to a send or its broadcast', () => {
    fakeServer();
    hear([mk(1)], 10);
    mark(1, sending, 11);
    const before = queue();
    mark(1, sending, 11);
    expect(queue()).toBe(before);
  });

  it('makes a window that missed something read the queue again', async () => {
    const server = fakeServer({ items: [mk(2, { send: sending })], updatedAt: 21 });
    hear([mk(1), mk(2)], 10);
    mark(2, sending, 21, 20);
    await vi.advanceTimersByTimeAsync(0);
    expect(server.reads).toBe(1);
    expect(queue().map((i) => [i.id, i.send?.state])).toEqual([[2, 'sending']]);
  });

  it('goes out with a change this window has not saved yet', async () => {
    const server = fakeServer({ items: [mk(1), mk(2)], updatedAt: 11 });
    hear([mk(1), mk(2)], 10);
    store.getState().add('s1', mk(3));
    mark(1, sending, 11);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]).toMatchObject({ baseUpdatedAt: 11, items: [{ id: 1, send: sending }, { id: 2 }, { id: 3 }] });
  });

  it('a prompt the Mac sent does not come back from a list read earlier', () => {
    fakeServer();
    hear([mk(1), mk(2)], 10);
    hear([mk(2)], 12); // the agent took prompt 1
    hear([mk(1), mk(2)], 10); // a slow answer from before
    expect(queue().map((i) => i.id)).toEqual([2]);
  });
});

describe('words saved too late', () => {
  const WORDS = 'This prompt was sent before your change was saved. Your version is in the queue, switched off';
  const shown = () => queue().map((i) => [i.text, i.disabled ?? false, i.send?.state ?? null]);

  it('become a prompt of their own behind the one the Mac is typing, and the person hears it', async () => {
    const server = fakeServer({ items: [mk(1), mk(2)], updatedAt: 11 });
    hear([mk(1), mk(2)], 10);
    store.getState().updateItem('s1', 1, { text: 'better words' });
    mark(1, sending, 11);
    const expected = [['Prompt #1', false, 'sending'], ['better words', true, null], ['Prompt #2', false, null]];
    expect(shown()).toEqual(expected);
    expect(toasts()).toEqual([WORDS]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]).toMatchObject({ baseUpdatedAt: 11 });
    expect(server.items?.map((i) => i.text)).toEqual(['Prompt #1', 'better words', 'Prompt #2']);
    expect(toasts()).toHaveLength(1);
  });

  it('the same when the mark comes with a list', () => {
    fakeServer();
    hear([mk(1), mk(2)], 10);
    store.getState().updateItem('s1', 1, { text: 'better words' });
    hear([mk(1, { send: sending }), mk(2)], 12);
    expect(shown()).toEqual([['Prompt #1', false, 'sending'], ['better words', true, null], ['Prompt #2', false, null]]);
    expect(toasts()).toEqual([WORDS]);
  });

  it('nothing is said when the words had been saved in time', () => {
    fakeServer();
    hear([mk(1)], 10);
    mark(1, sending, 11);
    expect(queue()).toHaveLength(1);
    expect(toasts()).toEqual([]);
  });
});

describe('a prompt that is taken out while this window asks for it', () => {
  it('was taken out, not taken by the agent, once the Mac’s answer arrives', async () => {
    fakeServer({ items: [mk(1), mk(2)], updatedAt: 10 });
    hear([mk(1), mk(2)], 10);
    const { beginAsk } = await import('./queueAskStore');
    const { wasTakenOut } = await import('./queueStore');
    beginAsk(1, 'queue');
    store.getState().remove('s1', 1);
    // Its save was answered first, so the mark is older than what this window knows.
    hear([mk(2)], 20);
    mark(1, sending, 11);
    expect(wasTakenOut('send-1')).toBe(true);
    expect(queue().map((i) => i.id)).toEqual([2]);
  });

  it('while it is asked for, it is not moved away or merged', async () => {
    fakeServer();
    hear([mk(1), mk(2)], 10);
    const { beginAsk, endAsk } = await import('./queueAskStore');
    beginAsk(1, 'queue');
    expect(store.getState().moveToSession([1, 2], 's1', 's2')).toEqual([2]);
    hear([mk(1), mk(2)], 12);
    expect(store.getState().mergeItems('s1', [1, 2], { text: 'both' })).toBe(false);
    endAsk(1, 'queue');
    expect(store.getState().mergeItems('s1', [1, 2], { text: 'both' })).toBe(true);
  });
});

describe('an edit and a mark', () => {
  const withMark = (send: QueueItem['send'], over: Partial<QueueItem> = {}) => {
    fakeServer();
    hear([mk(1, { send, ...over })], 10);
  };
  const edit = (patch: Partial<QueueItem>) => store.getState().updateItem('s1', 1, patch);

  it.each<[string, Partial<QueueItem>]>([
    ['its text', { text: 'other' }],
    ['a photo', { images: [{ name: 'a.png', dataUrl: 'data:,' }] }],
    ['a step after it', { afterChain: [{ id: 1, text: 'then' }] }],
    ['⚡', { forceStart: true }],
  ])('"not taken" goes when a person changes %s', (_what, patch) => {
    withMark(notTaken);
    edit(patch);
    expect(queue()[0]).toMatchObject(patch);
    expect(queue()[0]).not.toHaveProperty('send');
  });

  it('"not taken" stays when nothing the agent would read changes', () => {
    withMark(notTaken);
    edit({ text: 'Prompt #1', disabled: true });
    expect(queue()[0]).toMatchObject({ disabled: true, send: notTaken });
  });

  it('a prompt being typed keeps its words; the rest may change', () => {
    withMark(sending);
    edit({ text: 'other', historyId: 4 });
    expect(queue()[0]).toMatchObject({ text: 'Prompt #1', historyId: 4, send: sending });
  });

  it('moved to another session, a "not taken" prompt is a fresh one there; one being typed stays', () => {
    fakeServer();
    hear([mk(1, { send: notTaken }), mk(2, { send: sending })], 10);
    store.getState().moveToSession([1, 2], 's1', 's2');
    expect(queue().map((i) => i.id)).toEqual([2]);
    expect(queue('s2')).toHaveLength(1);
    expect(queue('s2')[0]).not.toHaveProperty('send');
  });
});

describe('saveNow', () => {
  const saveNow = () => store.getState().saveNow('s1');

  it('sends a waiting change at once and says which version the Mac holds', async () => {
    const server = fakeServer({ items: [mk(1)], updatedAt: 10 });
    hear([mk(1)], 10);
    store.getState().add('s1', mk(2));
    expect(await saveNow()).toEqual({ state: 'held', version: 11 });
    expect(server.puts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(server.puts).toHaveLength(1); // the debounce doesn't send it a second time
  });

  it('asks nothing when the Mac holds the list already', async () => {
    const server = fakeServer({ items: [mk(1)], updatedAt: 10 });
    hear([mk(1)], 10);
    expect(await saveNow()).toEqual({ state: 'held', version: 10 });
    expect(server.fetch).not.toHaveBeenCalled();
  });

  it('waits for a save that is on the wire', async () => {
    const server = fakeServer({ items: [mk(1)], updatedAt: 10 });
    hear([mk(1)], 10);
    let land: (res: Response) => void = () => {};
    server.answer = () => new Promise((resolve) => { land = resolve; });
    store.getState().add('s1', mk(2));
    await vi.advanceTimersByTimeAsync(500);
    let answer: unknown = null;
    void saveNow().then((a) => { answer = a; });
    await vi.advanceTimersByTimeAsync(10);
    expect(answer).toBeNull();
    land(json({ ok: true, updatedAt: 30 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(answer).toEqual({ state: 'held', version: 30 });
    expect(server.puts).toHaveLength(1);
  });

  it('a save refused as old is merged with what the Mac holds and saved again', async () => {
    const server = fakeServer({ items: [mk(2)], updatedAt: 20 }); // prompt 1 was sent meanwhile
    hear([mk(1), mk(2)], 10);
    store.getState().add('s1', mk(3));
    expect(await saveNow()).toEqual({ state: 'held', version: 21 });
    expect(server.items?.map((i) => i.id)).toEqual([2, 3]);
    expect(queue().map((i) => i.id)).toEqual([2, 3]);
  });

  it('says so when the list is too large, and does not send the same list again', async () => {
    const server = fakeServer({ items: [mk(1)], updatedAt: 10 });
    hear([mk(1)], 10);
    server.answer = () => json({ success: false, error: 'Queue payload too large to sync' }, 400);
    store.getState().add('s1', mk(2));
    expect(await saveNow()).toEqual({ state: 'too-large' });
    expect(await saveNow()).toEqual({ state: 'too-large' });
    expect(server.puts).toHaveLength(1);
    server.answer = null;
    store.getState().remove('s1', 2); // another list is worth sending
    expect(await saveNow()).toEqual({ state: 'held', version: 11 });
  });

  it('says so when the Mac can’t be reached, and saves on the next try', async () => {
    const server = fakeServer({ items: [mk(1)], updatedAt: 10 });
    hear([mk(1)], 10);
    server.answer = () => Promise.reject(new TypeError('Failed to fetch'));
    store.getState().add('s1', mk(2));
    expect(await saveNow()).toEqual({ state: 'unreachable' });
    server.answer = null;
    expect(await saveNow()).toEqual({ state: 'held', version: 11 });
    expect(server.items?.map((i) => i.id)).toEqual([1, 2]);
  });

  it('a window that never heard which version the Mac holds reads it first', async () => {
    const server = fakeServer({ items: [mk(2)], updatedAt: 40 });
    await open([{ id: 7, sessionId: 's1', text: 'old copy', position: 0, createdAt: 1 }]);
    await store.getState().loadFromDb();
    expect(await saveNow()).toEqual({ state: 'held', version: 40 });
    expect(queue().map((i) => i.id)).toEqual([2]);
    expect(server.puts).toHaveLength(0);
  });

  it('and saves its own list when the Mac holds none', async () => {
    const server = fakeServer();
    await open([{ id: 7, sessionId: 's1', text: 'mine', position: 0, createdAt: 1 }]);
    await store.getState().loadFromDb();
    expect(await saveNow()).toEqual({ state: 'held', version: 1 });
    expect(server.items?.map((i) => i.id)).toEqual([7]);
  });
});

describe('a saved list the Mac put right', () => {
  it('is taken over: a prompt it sent meanwhile is gone', async () => {
    const server = fakeServer({ items: [mk(1), mk(2)], updatedAt: 10 });
    hear([mk(1), mk(2)], 10);
    server.answer = () => json({ ok: true, updatedAt: 15, items: [mk(2), mk(3)] });
    store.getState().add('s1', mk(3));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(queue().map((i) => i.id)).toEqual([2, 3]);
    expect(server.puts).toHaveLength(1); // and not saved back
    server.answer = null;
    server.updatedAt = 15;
    expect(await store.getState().saveNow('s1')).toEqual({ state: 'held', version: 15 });
  });
});

describe('this window’s own copy (IndexedDB)', () => {
  it('keeps a mark, and a prompt cut off while it was sent waits for the person after a reload', async () => {
    fakeServer();
    const { saved } = await open();
    store.getState().setQueue('s1', [mk(1, { send: sending }), mk(2, { send: notTaken }), mk(3)]);
    await vi.advanceTimersByTimeAsync(1);
    expect(saved.map((row) => (row.send ? (JSON.parse(String(row.send)) as { state: string }).state : null))).toEqual(['sending', 'not-taken', null]);

    await open(saved.map((row, i) => ({ ...row, id: i + 1 })));
    await store.getState().loadFromDb();
    expect(queue().map((i) => [i.send?.state, i.send?.why])).toEqual([['not-taken', 'restarted'], ['not-taken', 'in-box'], [undefined, undefined]]);
  });
});
