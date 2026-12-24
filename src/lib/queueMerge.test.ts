import { describe, it, expect } from 'vitest';
import { mergeAutomation, mergeQueueItems } from './queueMerge';
import { DEFAULT_AUTOMATION } from '@/stores/queueStore';
import type { QueueAutomationConfig, QueueItem } from '@/stores/queueStore';

const item = (id: number, over: Partial<QueueItem> = {}): QueueItem => ({
  id,
  sessionId: 's1',
  text: `prompt ${id}`,
  position: 0,
  createdAt: 1,
  ...over,
});

/** A list with positions 0..n-1, the shape the store keeps. */
const list = (...items: QueueItem[]): QueueItem[] => items.map((it, i) => ({ ...it, position: i }));
const ids = (items: readonly QueueItem[]) => items.map((i) => i.id);
const textOf = (items: readonly QueueItem[], id: number) => items.find((i) => i.id === id)?.text;

const X = item(1);
const Y = item(2);
const Z = item(3);

// `mergeQueueItems(base, local, remote)`: base is the list this window last knew the
// server to hold, local is what it holds now (with edits the server has not seen), and
// remote is what just arrived. The result is what to hold AND push next.
describe('mergeQueueItems', () => {
  describe('words saved too late: the Mac is typing the prompt as it was', () => {
    const NOW = 1_800_000_000_000;
    const sending = { id: 'send-1', state: 'sending' as const, at: 5 };
    const merge = (base: QueueItem[], local: QueueItem[], remote: QueueItem[]) => mergeQueueItems(list(...base), list(...local), list(...remote), NOW);

    it('become a prompt of their own right behind it, switched off', () => {
      const merged = merge([X, Y], [{ ...X, text: 'better words' }, Y], [{ ...X, send: sending }, Y]);
      expect(merged.map((i) => [i.id, i.text, i.disabled ?? false, i.send?.state ?? null])).toEqual([
        [1, 'prompt 1', false, 'sending'],
        [NOW, 'better words', true, null],
        [2, 'prompt 2', false, null],
      ]);
      expect(merged.map((i) => i.position)).toEqual([0, 1, 2]);
    });

    it('so do photos, and the whole of a chain; the copy starts from its first step', () => {
      const chain = item(1, { beforeChain: [{ id: 7, text: 'first' }], execState: 'main', execStepIdx: 0, forceStart: true });
      const photo = [{ name: 'a.png', dataUrl: 'data:,' }];
      const merged = merge([chain], [{ ...chain, images: photo }], [{ ...chain, send: sending }]);
      expect(merged).toHaveLength(2);
      expect(merged[0].images).toBeUndefined();
      expect(merged[1]).toMatchObject({ images: photo, beforeChain: chain.beforeChain, disabled: true });
      expect([merged[1].execState, merged[1].execStepIdx, merged[1].forceStart]).toEqual([undefined, undefined, undefined]);
    });

    it('not when only a later step changed, or something the agent never reads', () => {
      const chain = item(1, { afterChain: [{ id: 7, text: 'then' }] });
      const later = merge([chain], [{ ...chain, afterChain: [{ id: 7, text: 'then this' }], historyId: 4 }], [{ ...chain, send: sending }]);
      expect(later).toHaveLength(1);
      expect(later[0]).toMatchObject({ send: sending, historyId: 4, afterChain: [{ id: 7, text: 'then this' }] });
    });

    it('not for a loop, which has the new words from its next time on', () => {
      const loop = item(1, { type: 'loop', intervalMs: 60_000 });
      const merged = merge([loop], [{ ...loop, text: 'better words' }], [{ ...loop, send: sending }]);
      expect(merged).toHaveLength(1);
      expect(merged[0]).toMatchObject({ text: 'better words', send: sending });
    });

    it('not when the other side changed the words and this one didn’t', () => {
      const merged = merge([X], [{ ...X, disabled: undefined }], [{ ...X, text: 'theirs', send: sending }]);
      expect(merged).toHaveLength(1);
      expect(merged[0].text).toBe('theirs');
    });
  });

  it('is just the remote list when this window has changed nothing since base', () => {
    const base = list(X, Y);
    const remote = list(X, Y, Z);
    expect(ids(mergeQueueItems(base, base, remote))).toEqual([1, 2, 3]);
  });

  it('does not bring back an item this window sent and removed (the double-send)', () => {
    // M's scheduler sent X and removed it; F's push, built before it saw that, still has X.
    const base = list(X, Y);
    const local = list(Y);
    const remote = list(X, Y, Z);
    expect(ids(mergeQueueItems(base, local, remote))).toEqual([2, 3]);
  });

  it("keeps the other window's add alongside this window's removal", () => {
    const merged = mergeQueueItems(list(X, Y), list(Y), list(X, Y, Z));
    expect(ids(merged)).toContain(3);
    expect(ids(merged)).not.toContain(1);
  });

  it('keeps an item only this window added, after the remote ones', () => {
    // The mirror image: F's pending add must survive M's removal arriving.
    const base = list(X, Y);
    const local = list(X, Y, Z);
    const remote = list(Y);
    expect(ids(mergeQueueItems(base, local, remote))).toEqual([2, 3]);
  });

  it('puts remote items first, in the remote order, then this window’s additions', () => {
    const base = list(X);
    const local = list(X, item(10), item(11));
    const remote = list(item(5), X, item(6));
    expect(ids(mergeQueueItems(base, local, remote))).toEqual([5, 1, 6, 10, 11]);
  });

  it('takes the remote copy of an item this window left alone', () => {
    const base = list(X, Y);
    const local = list(X, Y);
    const remote = list(X, { ...Y, text: 'edited elsewhere' });
    expect(textOf(mergeQueueItems(base, local, remote), 2)).toBe('edited elsewhere');
  });

  it('keeps this window’s copy of an item it edited', () => {
    const base = list(X, Y);
    const local = list(X, { ...Y, text: 'edited here' });
    const remote = list(X, { ...Y, text: 'edited elsewhere' });
    expect(textOf(mergeQueueItems(base, local, remote), 2)).toBe('edited here');
  });

  describe('an item both sides changed', () => {
    // The scheduler keeps rewriting an item's own bookkeeping (lastFiredAt, nextFireAt, execState)
    // while someone edits its text in another window. Keeping one side's whole copy would throw the
    // other side's change away, so the item is merged field by field.
    it('keeps both when the changes are to different fields', () => {
      const base = list({ ...X, totalFires: 1 });
      const local = list({ ...X, totalFires: 2, lastFiredAt: 500 }); // the scheduler fired it here
      const remote = list({ ...X, totalFires: 1, text: 'reworded in the float' });
      const merged = mergeQueueItems(base, local, remote)[0];
      expect(merged.text).toBe('reworded in the float');
      expect(merged.totalFires).toBe(2);
      expect(merged.lastFiredAt).toBe(500);
    });

    it('lets this window win a field both of them changed', () => {
      const base = list(X);
      const local = list({ ...X, text: 'mine' });
      const remote = list({ ...X, text: 'theirs' });
      expect(textOf(mergeQueueItems(base, local, remote), 1)).toBe('mine');
    });

    it('keeps a field this window cleared cleared', () => {
      // ⚡ NOW's `forceStart` is consumed here after it fires; the remote copy still says true.
      const base = list({ ...X, forceStart: true });
      const local = list({ ...X, forceStart: undefined });
      const remote = list({ ...X, forceStart: true, text: 'reworded in the float' });
      const merged = mergeQueueItems(base, local, remote)[0];
      expect(merged.forceStart).toBeUndefined();
      expect(Object.keys(merged)).not.toContain('forceStart'); // gone, not set to undefined
      expect(merged.text).toBe('reworded in the float');
    });

    it('merges nested values as a whole: the chain this window changed replaces the other one', () => {
      const base = list({ ...X, beforeChain: [{ id: 1, text: 'a' }] });
      const local = list({ ...X, beforeChain: [{ id: 1, text: 'b' }] });
      const remote = list({ ...X, beforeChain: [{ id: 1, text: 'c' }], text: 'reworded in the float' });
      const merged = mergeQueueItems(base, local, remote)[0];
      expect(merged.beforeChain).toEqual([{ id: 1, text: 'b' }]);
      expect(merged.text).toBe('reworded in the float');
    });

    it('takes the position and the session from the remote list, which the merge numbers itself', () => {
      const base = list(X, Y);
      const local = list({ ...Y, text: 'edited here' }, { ...X });
      const remote = list(X, Y);
      const merged = mergeQueueItems(base, local, remote);
      expect(ids(merged)).toEqual([1, 2]);
      expect(merged.map((i) => i.position)).toEqual([0, 1]);
    });
  });

  it('keeps this window’s edit when the other side did not touch the item', () => {
    const base = list(X, Y);
    const local = list(X, { ...Y, text: 'edited here' });
    const remote = list(X, Y, Z);
    const merged = mergeQueueItems(base, local, remote);
    expect(textOf(merged, 2)).toBe('edited here');
    expect(ids(merged)).toEqual([1, 2, 3]);
  });

  it('lets a remote deletion beat a local edit of that item', () => {
    // Someone removed Y (it was sent). Editing it here must not resurrect it.
    const base = list(X, Y);
    const local = list(X, { ...Y, text: 'edited here' });
    const remote = list(X);
    expect(ids(mergeQueueItems(base, local, remote))).toEqual([1]);
  });

  it('drops an unchanged item the remote deleted', () => {
    expect(ids(mergeQueueItems(list(X, Y), list(X, Y), list(X)))).toEqual([1]);
  });

  it('treats everything local as new when there is no base, and keeps the remote items too', () => {
    // A session this window created and has not synced yet.
    const merged = mergeQueueItems([], list(Z), list(X, Y));
    expect(ids(merged)).toEqual([1, 2, 3]);
  });

  it('prefers the local copy of an id both sides hold when there is no base to say who changed it', () => {
    const local = list({ ...X, text: 'mine' });
    const remote = list({ ...X, text: 'theirs' });
    expect(textOf(mergeQueueItems([], local, remote), 1)).toBe('mine');
  });

  it('numbers the result densely in list order', () => {
    const merged = mergeQueueItems(list(X, Y), list(Y), list(X, Y, Z));
    expect(merged.map((i) => i.position)).toEqual([0, 1]);
    expect(ids(merged)).toEqual([2, 3]);
  });

  describe('what counts as "this window changed the item"', () => {
    it('ignores position: a renumbering is not an edit', () => {
      const base = list(X, Y);
      const local = [{ ...X, position: 7 }, { ...Y, position: 9 }];
      const remote = list({ ...X, text: 'edited elsewhere' }, Y);
      const merged = mergeQueueItems(base, local, remote);
      expect(textOf(merged, 1)).toBe('edited elsewhere');
      // Nothing was changed here, so the remote's own objects come back untouched.
      expect(merged[0]).toBe(remote[0]);
      expect(merged[1]).toBe(remote[1]);
    });

    it('ignores sessionId: a re-key is not an edit', () => {
      const base = list(X);
      const local = list({ ...X, sessionId: 'rekeyed' });
      const remote = list({ ...X, text: 'edited elsewhere' });
      const merged = mergeQueueItems(base, local, remote);
      expect(textOf(merged, 1)).toBe('edited elsewhere');
      expect(merged[0]).toBe(remote[0]);
    });

    it('does count a change inside a nested field', () => {
      const base = list({ ...X, beforeChain: [{ id: 1, text: 'a' }] });
      const local = list({ ...X, beforeChain: [{ id: 1, text: 'b' }] });
      const remote = list({ ...X, beforeChain: [{ id: 1, text: 'a' }], text: 'edited elsewhere' });
      const merged = mergeQueueItems(base, local, remote)[0];
      // The chain edit is this window's change and survives; the text edit is the remote's and lands too.
      expect(merged.beforeChain).toEqual([{ id: 1, text: 'b' }]);
      expect(merged.text).toBe('edited elsewhere');
    });

    it('does not count a field that is absent on one side and undefined on the other', () => {
      const base = list(X);
      const local = list({ ...X, intervalMs: undefined });
      const remote = list({ ...X, text: 'edited elsewhere' });
      expect(textOf(mergeQueueItems(base, local, remote), 1)).toBe('edited elsewhere');
    });

    it('does count a flipped flag such as ⚡ NOW', () => {
      const base = list(X);
      const local = list({ ...X, forceStart: true });
      const remote = list({ ...X, text: 'edited elsewhere' });
      expect(mergeQueueItems(base, local, remote)[0].forceStart).toBe(true);
    });
  });

  it('never modifies the lists it is given', () => {
    const deepFreeze = <T extends object>(o: T): T => {
      Object.values(o).forEach((v) => { if (v && typeof v === 'object') deepFreeze(v as object); });
      return Object.freeze(o);
    };
    const base = deepFreeze(list(X, Y));
    const local = deepFreeze(list(Y, item(9)));
    const remote = deepFreeze(list(X, Y, Z));
    expect(() => mergeQueueItems(base, local, remote)).not.toThrow();
  });

  it('returns an empty list when nothing is left on either side', () => {
    expect(mergeQueueItems(list(X), [], [])).toEqual([]);
    expect(mergeQueueItems([], [], [])).toEqual([]);
  });
});

// `mergeAutomation(base, mine, theirs)`: the switches, key by key, against the config the server last held.
// The Mac sends queue items itself and marks them meanwhile (`send`, server/queueItemSend.ts, Dec 24 2026).
describe('the Mac’s mark on an item', () => {
  const sending = { id: 'a', state: 'sending' as const, at: 1 };
  const notTaken = { id: 'a', state: 'not-taken' as const, at: 2 };
  const marks = (items: readonly QueueItem[]) => items.map((i) => i.send?.state ?? null);

  it('is the remote’s, whatever this window last heard of it', () => {
    const base = list(X, Y);
    const local = list(item(1, { send: sending }), item(2, { historyId: 4 }));
    expect(marks(mergeQueueItems(base, local, list(item(1, { send: notTaken }), item(2, { send: sending }))))).toEqual(['not-taken', 'sending']);
    expect(marks(mergeQueueItems(base, local, list(X, Y)))).toEqual([null, null]);
    // The change beside it still counts.
    expect(mergeQueueItems(base, local, list(X, item(2, { send: sending })))[1]).toMatchObject({ historyId: 4, send: sending });
  });

  it('is the remote’s for an item base never had', () => {
    const merged = mergeQueueItems([], list(item(1, { historyId: 4 })), list(item(1, { send: sending })));
    expect(merged).toEqual(list(item(1, { historyId: 4, send: sending })));
  });

  it('stays off when this window took it off by changing the item, until the Mac sends it again', () => {
    const base = list(item(1, { send: notTaken }));
    const local = list(item(1, { text: 'other words' }));
    expect(mergeQueueItems(base, local, base)[0]).toEqual(local[0]);
    // Sent again from another window, with the words it had there.
    const again = { ...sending, id: 'b' };
    const both = mergeQueueItems(base, local, list(item(1, { send: again })));
    expect(both.map((i) => [i.text, i.send?.id ?? null, i.disabled ?? false])).toEqual([['prompt 1', 'b', false], ['other words', null, true]]);
  });

  it('an item the Mac marked and no longer holds was sent or removed there: it does not come back', () => {
    // Base never had it: this window's save of it was answered after a newer list had come in.
    const local = list(item(1, { send: sending }), Z);
    expect(ids(mergeQueueItems([], local, []))).toEqual([3]);
  });
});

describe('mergeAutomation', () => {
  const cfg = (over: Partial<QueueAutomationConfig> = {}): QueueAutomationConfig => ({ ...DEFAULT_AUTOMATION, ...over });

  it('takes the remote whole when the window changed nothing since base', () => {
    const base = cfg();
    const theirs = cfg({ paused: true, resumeMaxRetries: 7 });
    expect(mergeAutomation(base, cfg(), theirs)).toEqual(theirs);
  });

  it('keeps a switch the window changed and takes the others from the remote', () => {
    const merged = mergeAutomation(cfg(), cfg({ autoEnter: false }), cfg({ paused: true }));
    expect(merged).toEqual(cfg({ autoEnter: false, paused: true }));
  });

  it('gives a key both sides changed to the window', () => {
    const merged = mergeAutomation(cfg({ resumeMaxRetries: 3 }), cfg({ resumeMaxRetries: 5 }), cfg({ resumeMaxRetries: 7, idleGuard: false }));
    expect(merged).toEqual(cfg({ resumeMaxRetries: 5, idleGuard: false }));
  });

  it('keeps a key the window cleared cleared, whatever the remote says', () => {
    const base = cfg({ resumePrompt: 'go on' });
    const mine = { ...base } as Partial<QueueAutomationConfig>;
    delete mine.resumePrompt;
    const merged = mergeAutomation(base, mine as QueueAutomationConfig, cfg({ resumePrompt: 'carry on', paused: true }));
    expect('resumePrompt' in merged).toBe(false);
    expect(merged.paused).toBe(true);
  });

  it('keeps a key the remote added and the window never had', () => {
    const merged = mergeAutomation(cfg(), cfg({ autoSend: false }), cfg({ loopExcludeWindows: [{ id: 1, startHHMM: '01:00', endHHMM: '02:00' }] }));
    expect(merged.autoSend).toBe(false);
    expect(merged.loopExcludeWindows).toEqual([{ id: 1, startHHMM: '01:00', endHHMM: '02:00' }]);
  });

  it('answers the window\'s own object when the remote adds nothing to it', () => {
    const mine = cfg({ autoEnter: false });
    expect(mergeAutomation(cfg(), mine, cfg())).toBe(mine);
  });

  it('edits none of its inputs', () => {
    const base = cfg();
    const mine = cfg({ autoEnter: false });
    const theirs = cfg({ paused: true });
    const copies = [structuredClone(base), structuredClone(mine), structuredClone(theirs)];
    mergeAutomation(base, mine, theirs);
    expect([base, mine, theirs]).toEqual(copies);
  });
});
