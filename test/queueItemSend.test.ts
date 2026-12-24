// test/queueItemSend.test.ts — the Mac sends one item of a session's queue (Dec 24 2026).
// The window used to type it, and took it off the queue the moment the text was written: a prompt the agent never took
// was gone, a photo that failed to upload was left out, and two senders typed into each other. The store, the sender
// and the windows are fakes here: nothing reaches a real terminal, database or process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

import {
  createQueueItemSender, FINISHED_MAX, MAX_QUEUED_TEXT, STORE_AGAIN_MS, type QueueItemChange, type QueueItemSenderDeps, type QueueRow, type QueueSendRequest,
} from '../server/queueItemSend.js';
import type { PromptProblem, PromptRequest, PromptResult } from '../server/promptSubmit.js';
import type { QueueItem } from '../src/types/queue.js';

const S = 's1';
const T = 'term-1';
const START = 1_000;
const PHOTO = { name: 'a.png', dataUrl: 'data:image/png;base64,QUJD' };

/** One prompt the fake sender was given, and how the test ends it. */
interface Sent {
  req: PromptRequest;
  end(result: PromptResult): Promise<void>;
}

let store: Map<string, QueueRow>;
let moved: Map<string, string>;
let clock: number;
let ids: number;
let sent: Sent[];
let room: boolean;
let inTheWay: () => Promise<PromptProblem | null>;
let saveImages: QueueItemSenderDeps['saveImages'];
/** How many more times the store refuses to write (a locked or full disk). */
let diskFails: number;
let told: { items: QueueItemChange[]; queues: Array<{ sessionId: string; row: QueueRow }>; sent: Array<[string, string]> };

const item = (id: number, extra: Partial<QueueItem> = {}): QueueItem =>
  ({ id, sessionId: S, text: `prompt ${id}`, position: id - 1, createdAt: 10 + id, ...extra });

const put = (items: unknown[], automation: unknown = null): void => { store.set(S, { items, automation, updatedAt: START }); };
const items = (sessionId = S): QueueItem[] => (store.get(sessionId)?.items ?? []) as QueueItem[];
const marks = (sessionId = S) => items(sessionId).map((i) => (i.send ? `${i.id}:${i.send.state}${i.send.why ? `:${i.send.why}` : ''}` : String(i.id)));

function sender() {
  return createQueueItemSender({
    readQueue: (id) => store.get(id) ?? null,
    writeQueue: (id, list, automation) => {
      if (diskFails > 0) { diskFails -= 1; throw new Error('database is locked'); }
      const row = { items: list, automation, updatedAt: Math.max(clock, (store.get(id)?.updatedAt ?? 0) + 1) };
      store.set(id, row);
      return row;
    },
    resolveSessionId: (id) => moved.get(id) ?? id,
    saveImages: (images) => saveImages(images),
    submitter: {
      submit: (req) => new Promise((resolve) => {
        sent.push({ req, end: async (result) => { resolve(result); await settle(); } });
      }),
      hasRoom: () => room,
      inTheWay: () => inTheWay(),
    },
    recordSent: (id, text) => { told.sent.push([id, text]); },
    tellItem: (change) => { told.items.push(change); },
    tellQueue: (sessionId, row) => { told.queues.push({ sessionId, row }); },
    now: () => clock,
    newId: () => `send-${++ids}`,
  });
}

const settle = async (): Promise<void> => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
const ask = (itemId: number, extra: Partial<QueueSendRequest> = {}): QueueSendRequest =>
  ({ sessionId: S, terminalId: T, itemId, baseUpdatedAt: store.get(S)?.updatedAt, enter: true, ...extra });

const TAKEN: PromptResult = { outcome: 'submitted', typed: true };
const LOST: PromptResult = { outcome: 'gave-up', typed: true, why: 'in-box' };

beforeEach(() => {
  store = new Map();
  moved = new Map();
  clock = 5_000;
  ids = 0;
  sent = [];
  room = true;
  inTheWay = async () => null;
  saveImages = (images) => images.map((_, i) => `/q/photo-${i}.png`);
  diskFails = 0;
  told = { items: [], queues: [], sent: [] };
});

describe('an item stays in the queue until the agent took it', () => {
  it('is marked as being sent, and every window hears it', async () => {
    put([item(1), item(2)], { autoSend: true });
    const answer = await sender().send(ask(1));
    const send = { id: 'send-1', state: 'sending', at: 5_000 };
    expect(answer).toEqual({ state: 'sending', change: { sessionId: S, itemId: 1, send, updatedAt: 5_000, prevUpdatedAt: START } });
    expect(items()).toEqual([{ ...item(1), send }, item(2)]);
    expect(store.get(S)!.automation).toEqual({ autoSend: true });
    expect(told.items).toEqual([(answer as { change: QueueItemChange }).change]);
    expect(told.queues).toEqual([]);
    expect(sent[0].req).toMatchObject({ sessionId: S, terminalId: T, text: 'prompt 1', imagePaths: [], mode: 'now', enter: true });
  });

  it('leaves once the agent took it, and the badge record is kept', async () => {
    put([item(1), item(2)]);
    await sender().send(ask(1));
    expect(told.sent).toEqual([]);
    await sent[0].end(TAKEN);
    expect(items()).toEqual([item(2)]);
    expect(told.queues).toEqual([{ sessionId: S, row: store.get(S) }]);
    expect(told.sent).toEqual([[S, 'prompt 1']]);
  });

  it('a slash command has gone as soon as it was entered', async () => {
    put([item(1, { text: '/compact' })]);
    await sender().send(ask(1));
    await sent[0].end({ outcome: 'unconfirmed', typed: true });
    expect(items()).toEqual([]);
  });

  it.each<[string, PromptResult, string]>([
    ['its text still sits in the box', LOST, '1:not-taken:in-box'],
    ['a question opened after it was typed', { outcome: 'stopped', typed: true, why: 'question' }, '1:not-taken:question'],
    ['its text never showed', { outcome: 'gave-up', typed: true, why: 'not-shown' }, '1:not-taken:not-shown'],
    ['the terminal went away', { outcome: 'failed', typed: true }, '1:not-taken:terminal'],
    ['the agent behind ssh went away', { outcome: 'stopped', typed: true, why: 'no-agent' }, '1:not-taken:terminal'],
    ['the agent has no such command', { outcome: 'unknown-command', typed: true }, '1:not-taken:unknown-command'],
    ['nobody can say why', { outcome: 'stopped', typed: true }, '1:not-taken'],
  ])('stays first, marked "not taken": %s', async (_why, result, mark) => {
    put([item(1), item(2)]);
    await sender().send(ask(1));
    clock = 9_000;
    await sent[0].end(result);
    expect(marks()).toEqual([mark, '2']);
    expect(items()[0].send).toMatchObject({ id: 'send-1', at: 9_000 });
    expect(told.sent).toEqual([]);
    expect(told.queues).toHaveLength(1);
  });

  it('is as it was when nothing was typed: the window tries again', async () => {
    put([item(1), item(2)]);
    await sender().send(ask(1));
    await sent[0].end({ outcome: 'stopped', typed: false, why: 'question' });
    expect(items()).toEqual([item(1), item(2)]);
    expect(told.items.at(-1)).toMatchObject({ itemId: 1, send: null });
    expect(told.queues).toEqual([]);
  });

  it('keeps the mark it had when nothing was typed: only a person sends it again', async () => {
    const send = { id: 'phone-abc', state: 'not-taken' as const, why: 'question' as const, at: 5 };
    put([item(1, { send })]);
    await sender().send(ask(1));
    expect(marks()).toEqual(['1:sending']);
    await sent[0].end({ outcome: 'stopped', typed: false, why: 'no-agent' });
    expect(items()).toEqual([item(1, { send })]);
    expect(told.items.at(-1)).toMatchObject({ itemId: 1, send });
  });

  it('a sender that breaks counts as typed: it must not go out twice', async () => {
    put([item(1)]);
    const s = createBroken();
    await s.send(ask(1));
    await settle();
    expect(marks()).toEqual(['1:not-taken:terminal']);
  });

  function createBroken() {
    return createQueueItemSender({
      readQueue: (id) => store.get(id) ?? null,
      writeQueue: (id, list, automation) => { const row = { items: list, automation, updatedAt: (store.get(id)?.updatedAt ?? 0) + 1 }; store.set(id, row); return row; },
      resolveSessionId: (id) => id,
      saveImages: () => [],
      submitter: { submit: async () => { throw new Error('pty'); }, hasRoom: () => true, inTheWay: async () => null },
      recordSent: () => {}, tellItem: () => {}, tellQueue: () => {},
    });
  }

  it('typed only (Auto-Enter off): it leaves the queue, but the badge says nothing', async () => {
    put([item(1)]);
    await sender().send(ask(1, { enter: false }));
    expect(sent[0].req.enter).toBe(false);
    await sent[0].end({ outcome: 'unconfirmed', typed: true });
    expect(items()).toEqual([]);
    expect(told.sent).toEqual([]);
  });

  it('types line breaks as such, and no control bytes', async () => {
    put([item(1, { text: 'one\\ntwo\x1b[A\rthree  ' })]);
    await sender().send(ask(1));
    expect(sent[0].req.text).toBe('one\ntwo[A\nthree');
  });
});

describe('chains, loops and schedules move on the same way', () => {
  const chain = item(1, { beforeChain: [{ text: 'first' }], afterChain: [{ text: 'last' }] } as Partial<QueueItem>);

  it('sends the step the item stands at, and moves to the next', async () => {
    put([chain]);
    const s = sender();
    await s.send(ask(1));
    expect(sent[0].req.text).toBe('first');
    await sent[0].end(TAKEN);
    expect(items()[0]).toMatchObject({ id: 1, execState: 'main' });
    expect(items()[0].send).toBeUndefined();
    await s.send(ask(1));
    expect(sent[1].req.text).toBe('prompt 1');
  });

  it('waits at a step the agent didn’t take', async () => {
    put([{ ...chain, execState: 'main', execStepIdx: 0 }]);
    await sender().send(ask(1));
    await sent[0].end(LOST);
    expect(items()[0]).toMatchObject({ execState: 'main', send: { state: 'not-taken', why: 'in-box' } });
  });

  it('a loop that wasn’t taken shows it, and goes again at its next time', async () => {
    put([item(1, { type: 'loop', intervalMs: 60_000, nextFireAt: 4_000, forceStart: true })]);
    await sender().send(ask(1));
    clock = 7_000;
    await sent[0].end(LOST);
    expect(items()[0]).toMatchObject({ nextFireAt: 67_000, send: { state: 'not-taken' } });
    expect(items()[0].forceStart).toBeUndefined();
  });

  it('a loop that was taken has its next time and no mark', async () => {
    put([item(1, { type: 'loop', intervalMs: 60_000, nextFireAt: 4_000, send: { id: 'old', state: 'not-taken', at: 1 } })]);
    await sender().send(ask(1));
    clock = 7_000;
    await sent[0].end(TAKEN);
    expect(items()[0]).toMatchObject({ id: 1, nextFireAt: 67_000 });
    expect(items()[0].send).toBeUndefined();
  });

  it('a step with nothing in it is passed over, not typed', async () => {
    put([item(1, { text: '  ' }), item(2)]);
    expect(await sender().send(ask(1))).toMatchObject({ state: 'sending', change: { itemId: 1, send: null } });
    expect(sent).toEqual([]);
    expect(items()).toEqual([item(2)]);
  });
});

describe('photos', () => {
  it('are typed with the prompt', async () => {
    put([item(1, { images: [PHOTO, PHOTO] })]);
    await sender().send(ask(1));
    expect(sent[0].req.imagePaths).toEqual(['/q/photo-0.png', '/q/photo-1.png']);
  });

  it('one that can’t be saved stops the send: nothing is typed, and the item says so', async () => {
    saveImages = () => ['/q/photo-0.png', null];
    put([item(1, { images: [PHOTO, PHOTO] }), item(2)]);
    const answer = await sender().send(ask(1));
    expect(answer).toMatchObject({ state: 'photo', change: { itemId: 1, send: { state: 'photo' } } });
    expect(sent).toEqual([]);
    expect(marks()).toEqual(['1:photo', '2']);
    expect(told.queues).toHaveLength(1);
  });
});

describe('what stops an item before it is typed', () => {
  it('a question on the screen: the item stays as it is', async () => {
    inTheWay = async () => 'question';
    put([item(1)]);
    expect(await sender().send(ask(1))).toEqual({ state: 'in-the-way', why: 'question' });
    expect(items()).toEqual([item(1)]);
    expect(sent).toEqual([]);
  });

  it('a queue that changed since the window decided', async () => {
    put([item(1)]);
    expect(await sender().send(ask(1, { baseUpdatedAt: START - 1 }))).toEqual({ state: 'stale', row: store.get(S) });
  });

  it('a queue that changes while the Mac looks at the screen', async () => {
    put([item(1)]);
    inTheWay = async () => { put([item(2)]); store.get(S)!.updatedAt = START + 5; return null; };
    expect(await sender().send(ask(1))).toMatchObject({ state: 'stale' });
    expect(sent).toEqual([]);
  });

  it('a step no send may carry: its words would hold the terminal for minutes', async () => {
    put([item(1, { text: 'x'.repeat(MAX_QUEUED_TEXT + 1) }), item(2, { images: Array(11).fill(PHOTO) }), item(3, { text: 'x'.repeat(MAX_QUEUED_TEXT), images: Array(10).fill(PHOTO) })]);
    const s = sender();
    expect(await s.send(ask(1))).toEqual({ state: 'too-large', what: 'text' });
    expect(await s.send(ask(2))).toEqual({ state: 'too-large', what: 'photos' });
    expect(sent).toEqual([]);
    expect(marks()).toEqual(['1', '2', '3']);
    expect((await s.send(ask(3))).state).toBe('sending');
  });

  it('a caller that may not have the session is only asked once nothing else is in the way', async () => {
    put([item(1)]);
    const claim = vi.fn(() => false);
    const s = sender();
    expect(await s.send(ask(1, { baseUpdatedAt: 1, claim }))).toMatchObject({ state: 'stale' });
    inTheWay = async () => 'question';
    expect(await s.send(ask(1, { claim }))).toMatchObject({ state: 'in-the-way' });
    expect(claim).not.toHaveBeenCalled();
    inTheWay = async () => null;
    expect(await s.send(ask(1, { claim }))).toEqual({ state: 'held' });
    expect(claim).toHaveBeenCalledOnce();
    expect(sent).toEqual([]);
    expect(marks()).toEqual(['1']);
  });

  it('an item that is gone, a session without a queue, and a full line', async () => {
    put([item(1)]);
    expect(await sender().send(ask(9))).toEqual({ state: 'gone' });
    expect(await sender().send(ask(1, { sessionId: 'other', baseUpdatedAt: undefined }))).toEqual({ state: 'gone' });
    room = false;
    expect(await sender().send(ask(1))).toEqual({ state: 'busy' });
    expect(items()).toEqual([item(1)]);
  });
});

describe('an item the window hands over itself: its list is over what one queue may save', () => {
  const big = item(9, { images: [PHOTO], send: { id: 'old', state: 'not-taken', at: 1 } });
  const lend = (extra: Partial<QueueSendRequest> = {}): QueueSendRequest => ask(9, { item: big, baseUpdatedAt: undefined, ...extra });

  it('joins the stored queue, being sent, and every window hears the whole of it', async () => {
    put([item(1)], { autoSend: true });
    const answer = await sender().send(lend());
    const send = { id: 'send-1', state: 'sending', at: 5_000 };
    expect(answer).toEqual({ state: 'sending', change: { sessionId: S, itemId: 9, send, updatedAt: 5_000, prevUpdatedAt: START } });
    expect(items()).toEqual([item(1), { ...big, send }]);
    expect(store.get(S)!.automation).toEqual({ autoSend: true });
    // The others don't have it: a mark alone would tell them of an item they never saw.
    expect(told.items).toEqual([]);
    expect(told.queues).toEqual([{ sessionId: S, row: store.get(S) }]);
    expect(sent[0].req).toMatchObject({ text: 'prompt 9', imagePaths: ['/q/photo-0.png'] });
    await sent[0].end(TAKEN);
    expect(items()).toEqual([item(1)]);
  });

  it('starts a queue the Mac has none of', async () => {
    await sender().send(lend());
    expect(marks()).toEqual(['9:sending']);
    expect(told.queues).toHaveLength(1);
  });

  it('is what the window shows, also where the Mac holds an older copy', async () => {
    put([item(9, { text: 'older words' }), item(1)]);
    await sender().send(lend());
    expect(items().map((i) => i.text)).toEqual(['prompt 9', 'prompt 1']);
    expect(sent[0].req.text).toBe('prompt 9');
  });

  it('waits in the stored queue when it wasn’t taken, or nothing was typed', async () => {
    const s = sender();
    await s.send(lend());
    await sent[0].end(LOST);
    expect(marks()).toEqual(['9:not-taken:in-box']);
    await s.send(lend());
    await sent[1].end({ outcome: 'stopped', typed: false });
    expect(marks()).toEqual(['9']);
  });

  it('one the agent took is gone, whatever a window that missed it hands over', async () => {
    const s = sender();
    await s.send(lend());
    await sent[0].end(TAKEN);
    expect(await s.send(lend())).toEqual({ state: 'gone' });
    expect(sent).toHaveLength(1);
    // A chain's next step is another matter: the agent hasn't had that one.
    expect(await s.send(lend({ item: { ...big, execState: 'after', execStepIdx: 0, afterChain: [{ id: 1, text: 'then' }] } }))).toMatchObject({ state: 'sending' });
  });
});

describe('two windows, one send', () => {
  it('a second request gets the same send, on an older list too', async () => {
    put([item(1)]);
    const s = sender();
    const first = await s.send(ask(1));
    const second = await s.send(ask(1, { baseUpdatedAt: START }));
    expect(second).toMatchObject({ state: 'sending', change: { send: (first as { change: QueueItemChange }).change.send } });
    expect(sent).toHaveLength(1);
    expect(s.isSending(S, 1)).toBe(true);
    await sent[0].end(TAKEN);
    expect(s.isSending(S, 1)).toBe(false);
  });

  it('also when both ask at once', async () => {
    put([item(1)]);
    const s = sender();
    const answers = await Promise.all([s.send(ask(1)), s.send(ask(1))]);
    expect(answers.map((a) => a.state)).toEqual(['sending', 'sending']);
    expect(sent).toHaveLength(1);
  });
});

describe('a list saved meanwhile is put right (heal)', () => {
  const sending = async (list: QueueItem[] = [item(1), item(2)]) => {
    put(list);
    const s = sender();
    await s.send(ask(1));
    return s;
  };

  it('an item being sent keeps its mark, also in a list built before it had one', async () => {
    const s = await sending();
    expect(s.heal(S, [item(2), item(1)], false)).toEqual({ items: [item(2), items()[0]], changed: true });
    expect(s.heal(S, items(), true)).toEqual({ items: items(), changed: false });
  });

  it('one the agent took doesn’t come back', async () => {
    const s = await sending();
    const before = items();
    await sent[0].end(TAKEN);
    // A list with its mark, and an older one without.
    expect(s.heal(S, before, true)).toEqual({ items: [item(2)], changed: true });
    expect(s.heal(S, [item(1), item(2)], false)).toEqual({ items: [item(2)], changed: true });
  });

  it('one that wasn’t taken gets its mark, but not over what the person did since', async () => {
    const s = await sending();
    const before = items();
    await sent[0].end(LOST);
    const marked = items()[0];
    expect(s.heal(S, before, false).items).toEqual([marked, item(2)]);
    expect(s.heal(S, [item(1), item(2)], false).items).toEqual([marked, item(2)]);
    // Built on the newest version: the person took the mark off (Send again, or an edit).
    expect(s.heal(S, [item(1), item(2)], true)).toEqual({ items: [item(1), item(2)], changed: false });
    expect(s.heal(S, [marked, item(2)], false)).toEqual({ items: [marked, item(2)], changed: false });
  });

  it('one that was never typed is left as it is', async () => {
    const s = await sending();
    const before = items();
    await sent[0].end({ outcome: 'stopped', typed: false });
    expect(s.heal(S, before, false)).toEqual({ items: [item(1), item(2)], changed: true });
    expect(s.heal(S, [item(1), item(2)], false)).toEqual({ items: [item(1), item(2)], changed: false });
  });

  it('a chain moves on in an older list as well', async () => {
    const chain = item(1, { beforeChain: [{ text: 'first' }] } as Partial<QueueItem>);
    const s = await sending([chain]);
    await sent[0].end(TAKEN);
    const healed = s.heal(S, [chain], false).items as QueueItem[];
    expect(healed).toEqual(items());
    expect(healed[0].execState).toBe('main');
  });

  it('a new item that took the same id is not the one that was sent', async () => {
    const s = await sending();
    await sent[0].end(TAKEN);
    const other = item(1, { createdAt: 999 });
    expect(s.heal(S, [other], false)).toEqual({ items: [other], changed: false });
  });

  it('a mark nobody knows (a restart) reads "not taken"', () => {
    const lost = item(1, { send: { id: 'before-the-restart', state: 'sending', at: 1 } });
    expect(sender().heal(S, [lost], true).items).toEqual([{ ...lost, send: { id: 'before-the-restart', state: 'not-taken', at: 5_000, why: 'restarted' } }]);
  });

  it('keeps whatever else a client saved', () => {
    const odd = [null, 'text', { id: 'x' }, { id: 3 }];
    expect(sender().heal(S, odd, true)).toEqual({ items: odd, changed: false });
  });
});

describe('the person takes the item out while it is being sent', () => {
  it('no more keystrokes, and it doesn’t come back', async () => {
    put([item(1), item(2)]);
    const s = sender();
    await s.send(ask(1));
    expect(sent[0].req.mayDrive!(S)).toBe(true);
    const { items: healed } = s.heal(S, [item(2)], true);
    store.set(S, { items: healed, automation: null, updatedAt: 6_000 });
    expect(sent[0].req.mayDrive!(S)).toBe(false);
    await sent[0].end({ outcome: 'stopped', typed: true });
    expect(items()).toEqual([item(2)]);
    expect(told.queues).toEqual([]);
  });

  it('an older list without it says nothing', async () => {
    put([item(1), item(2)]);
    const s = sender();
    await s.send(ask(1));
    s.heal(S, [item(2)], false);
    expect(sent[0].req.mayDrive!(S)).toBe(true);
  });

  it('keeps to the caller’s own rails too', async () => {
    put([item(1)]);
    let mayDrive = true;
    await sender().send(ask(1, { mayDrive: () => mayDrive }));
    expect(sent[0].req.mayDrive!(S)).toBe(true);
    mayDrive = false;
    expect(sent[0].req.mayDrive!(S)).toBe(false);
  });
});

describe('the session gets another id while its item is being sent (/clear)', () => {
  it('the item is settled in the queue’s new place', async () => {
    put([item(1, { text: '/clear' }), item(2)]);
    const s = sender();
    await s.send(ask(1));
    store.set('s2', store.get(S)!);
    store.delete(S);
    moved.set(S, 's2');
    expect(s.isSending('s2', 1)).toBe(true);
    await sent[0].end({ outcome: 'unconfirmed', typed: true });
    expect(items('s2')).toEqual([item(2)]);
    expect(told.queues[0].sessionId).toBe('s2');
    expect(told.sent).toEqual([['s2', '/clear']]);
  });

  it('a window that saves its own old list under the new id doesn’t bring it back', async () => {
    put([item(1, { text: '/clear' }), item(2)]);
    const s = sender();
    await s.send(ask(1));
    const old = items();
    moved.set(S, 's2');
    await sent[0].end({ outcome: 'unconfirmed', typed: true });
    expect(s.heal('s2', old, false)).toEqual({ items: [item(2)], changed: true });
  });
});

describe('the end of a send can’t be stored at once', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('it is stored a little later: the item doesn’t read "Sending…" for good', async () => {
    put([item(1), item(2)]);
    const s = sender();
    await s.send(ask(1));
    diskFails = 2;
    await sent[0].end(TAKEN);
    expect(marks()).toEqual(['1:sending', '2']);
    // Asked again meanwhile: still the same send, not a second one.
    expect(s.isSending(S, 1)).toBe(true);
    expect((await s.send(ask(1))).state).toBe('sending');
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(STORE_AGAIN_MS[0]);
    expect(marks()).toEqual(['1:sending', '2']);
    await vi.advanceTimersByTimeAsync(STORE_AGAIN_MS[1]);
    expect(marks()).toEqual(['2']);
    expect(s.isSending(S, 1)).toBe(false);
    expect(told.sent).toEqual([[S, 'prompt 1']]);
  });

  it('given up: the next saved list puts it right', async () => {
    put([item(1), item(2)]);
    const s = sender();
    await s.send(ask(1));
    const before = items();
    diskFails = 99;
    await sent[0].end(TAKEN);
    await vi.advanceTimersByTimeAsync(STORE_AGAIN_MS.reduce((a, b) => a + b, 0));
    expect(s.isSending(S, 1)).toBe(false);
    expect(s.heal(S, before, true)).toEqual({ items: [item(2)], changed: true });
  });
});

describe('after a restart', () => {
  it('a loop that was cut off waits for its next time, as one that wasn’t taken does', () => {
    const loop = (id: number) => item(id, { type: 'loop', intervalMs: 60_000, nextFireAt: 900, forceStart: true, send: { id: `x${id}`, state: 'sending', at: 1 } });
    put([loop(1)]);
    sender().sweep([{ sessionId: S, items: items(), automation: null }]);
    expect(items()[0]).toMatchObject({ nextFireAt: 65_000, send: { state: 'not-taken', why: 'restarted' } });
    expect(items()[0]).not.toHaveProperty('forceStart');
    // The same in a list a window saves later.
    expect(sender().heal(S, [loop(2)], true).items[0]).toMatchObject({ nextFireAt: 65_000, send: { state: 'not-taken', why: 'restarted' } });
  });

  it('an item that was being sent reads "not taken", the others stay', () => {
    const lost = item(1, { send: { id: 'x', state: 'sending', at: 1 } });
    const seen = item(2, { send: { id: 'y', state: 'not-taken', at: 1, why: 'in-box' } });
    put([lost, seen, item(3)], { paused: true });
    sender().sweep([{ sessionId: S, items: items(), automation: { paused: true } }, { sessionId: 'quiet', items: [item(4)], automation: null }]);
    expect(marks()).toEqual(['1:not-taken:restarted', '2:not-taken:in-box', '3']);
    expect(store.get(S)!.automation).toEqual({ paused: true });
    expect(store.has('quiet')).toBe(false);
  });
});

it('remembers a limited number of ended sends', async () => {
  const s = sender();
  put([item(1)]);
  await s.send(ask(1));
  const old = items();
  await sent[0].end(TAKEN);
  for (let i = 0; i < FINISHED_MAX; i += 1) {
    put([item(2)]);
    await s.send(ask(2));
    await sent.at(-1)!.end(TAKEN);
  }
  // Forgotten: the mark reads as one from before a restart.
  expect((s.heal(S, old, true).items[0] as QueueItem).send?.state).toBe('not-taken');
});

describe('a prompt the agent took after all', () => {
  const NOT_TAKEN = { id: 'phone-1', state: 'not-taken', at: 1, why: 'question' } as const;

  it('leaves the queue, its photos and line breaks aside', () => {
    put([item(1, { text: 'fix\nthe login', send: NOT_TAKEN }), item(2)]);
    expect(sender().takenAfterAll(S, 'fix the login [Image #1]')).toBe(true);
    expect(marks()).toEqual(['2']);
    expect(told.sent).toEqual([[S, 'fix\nthe login']]);
  });

  it('a photo alone is known by being one', () => {
    put([item(1, { text: '', images: [PHOTO], send: NOT_TAKEN })]);
    expect(sender().takenAfterAll(S, 'something else')).toBe(false);
    expect(sender().takenAfterAll(S, '[Image #1]')).toBe(true);
    expect(items()).toEqual([]);
  });

  it('nothing else moves: other words, or an item nobody tried to send', () => {
    put([item(1), item(2, { send: NOT_TAKEN })]);
    expect(sender().takenAfterAll(S, 'prompt 1')).toBe(false);
    expect(marks()).toEqual(['1', '2:not-taken:question']);
  });
});
