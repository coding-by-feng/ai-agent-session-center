import { describe, it, expect } from 'vitest';
import type { QueueItem } from '@/types/queue';
import { gateAfter, sendEnd, sentWords, watchSend, type SendWatch } from './queueWatch';

const T0 = 1_800_000_000_000;
const item = (over: Partial<QueueItem> = {}): QueueItem => ({
  id: 1, sessionId: 's1', text: 'run the tests', position: 0, createdAt: T0, type: 'once', nextFireAt: 0, ...over,
});
const sending = (id = 'a') => ({ id, state: 'sending' as const, at: T0 });
const session = (lastActivityAt = T0 - 5_000) => ({ lastActivityAt, events: [] });
const watch = (of: QueueItem, over: Partial<SendWatch> = {}): SendWatch => ({
  ...watchSend(of, of.send?.id ?? 'a', session(), { enter: true, mine: true, now: T0 }), ...over,
});

describe('how a watched send ends', () => {
  const w = watch(item({ send: sending() }));

  it('goes on while the item says so', () => {
    expect(sendEnd(w, [item({ send: sending() })], false)).toBe('going');
  });

  it('is taken once the item has gone, unless a person took it out', () => {
    expect(sendEnd(w, [], false)).toBe('taken');
    expect(sendEnd(w, [], true)).toBe('taken-out');
  });

  it('is taken once a chain or a loop stands somewhere else', () => {
    expect(sendEnd(w, [item({ execState: 'main' })], false)).toBe('taken');
    expect(sendEnd(w, [item({ lastFiredAt: T0 + 1 })], false)).toBe('taken');
  });

  it('is marked when the item waits for a person, and left when nothing was typed', () => {
    expect(sendEnd(w, [item({ send: { id: 'a', state: 'not-taken', at: T0, why: 'in-box' } })], false)).toBe('marked');
    expect(sendEnd(w, [item()], false)).toBe('left');
  });

  it('has ended when the same item is being sent again', () => {
    expect(sendEnd(w, [item({ send: sending('b') })], false)).toBe('left');
  });
});

describe('the gate it leaves', () => {
  it('holds the next prompt after a send that was taken', () => {
    const gate = gateAfter(watch(item(), { sawWork: true }), 'taken', session(T0), T0 + 1_000);
    expect(gate).toMatchObject({ sawWork: true, openedAt: T0 + 1_000, activityAtOpen: T0 - 5_000, startsSession: false, localCommand: false });
  });

  it('is none for a mark, nor for an item that went back as it was', () => {
    expect(gateAfter(watch(item()), 'marked', session(T0), T0)).toBeNull();
    expect(gateAfter(watch(item()), 'left', session(T0), T0)).toBeNull();
  });

  it('holds after an item was taken out only when the agent had it already', () => {
    expect(gateAfter(watch(item()), 'taken-out', session(), T0)).toBeNull();
    expect(gateAfter(watch(item(), { sawWork: true }), 'taken-out', session(T0 + 500), T0)).not.toBeNull();
  });

  it('counts what happened since the send began, though this window noticed it later', () => {
    const late = watchSend(item({ send: sending() }), 'a', session(T0 + 4_000), { enter: true, mine: false, now: T0 + 5_000 });
    expect(late.activityAtOpen).toBe(T0);
  });

  it('takes nothing from the mark of an earlier try', () => {
    const again = watchSend(item({ send: { id: 'old', state: 'not-taken', at: T0 - 60_000 } }), 'a', session(), { enter: true, mine: true, now: T0 });
    expect(again.activityAtOpen).toBe(T0 - 5_000);
  });

  it('knows a command that starts a session from one that fires no turn', () => {
    expect(watch(item({ text: '/clear' })).memo).toMatchObject({ startsSession: true, localCommand: false });
    expect(watch(item({ text: '/effort high' })).memo).toMatchObject({ startsSession: false, localCommand: true });
    const typedOnly = watchSend(item({ text: '/effort high' }), 'a', session(), { enter: false, mine: true, now: T0 });
    expect(typedOnly.memo.localCommand).toBe(false);
  });
});

describe('what it says about its own sends', () => {
  it('names a chain step, and the kind of the item when it is done', () => {
    const chain = item({ beforeChain: [{ text: 'a' }], afterChain: [{ text: 'c' }] } as Partial<QueueItem>);
    expect(sentWords(chain, true)).toBe('Chain before-step 1 sent (1 / 3)');
    expect(sentWords({ ...chain, execState: 'main' }, true)).toBe('Chain main sent (2 / 3)');
    expect(sentWords(item(), false)).toBe('Auto-sent queued prompt');
    expect(sentWords(item({ type: 'loop' }), false)).toBe('Loop fired');
    expect(sentWords(item({ type: 'schedule' }), false)).toBe('Scheduled prompt fired');
  });
});
