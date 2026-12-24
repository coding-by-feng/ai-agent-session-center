/** Saving a queued prompt's edit form (Dec 24 2026): never over a prompt that is on its way, and never lost. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

import { showToast } from '@/components/ui/ToastContainer';
import { beginAsk, endAsk } from '@/stores/queueAskStore';
import { useQueueStore, type QueueItem } from '@/stores/queueStore';
import { itemNow, saveQueueEdit } from './queueEdit';

const item = (over: Partial<QueueItem> = {}): QueueItem => ({ id: 1, sessionId: 's1', text: 'old words', position: 0, createdAt: 1, ...over });
const queue = (id = 's1') => useQueueStore.getState().queues.get(id) ?? [];
const hold = (...items: QueueItem[]) => useQueueStore.setState({ queues: new Map([['s1', items]]) });
const said = () => vi.mocked(showToast).mock.calls.map(([words]) => words);

beforeEach(() => vi.mocked(showToast).mockClear());

describe('saveQueueEdit', () => {
  it('saves', () => {
    hold(item());
    expect(saveQueueEdit('s1', item(), { text: 'new words' })).toBe(true);
    expect(queue().map((i) => i.text)).toEqual(['new words']);
    expect(said()).toEqual([]);
  });

  it('refuses while the prompt is being sent, or the Mac is asked to, and says so: the form keeps the new words', () => {
    hold(item({ send: { id: 'a', state: 'sending', at: 1 } }));
    expect(saveQueueEdit('s1', item(), { text: 'new words' })).toBe(false);
    hold(item());
    for (const by of ['person', 'queue'] as const) {
      beginAsk(1, by);
      expect(saveQueueEdit('s1', item(), { text: 'new words' })).toBe(false);
      endAsk(1, by);
    }
    expect(queue().map((i) => i.text)).toEqual(['old words']);
    expect(said()).toEqual(Array(3).fill('Not saved: this prompt is being sent'));
  });

  it('new words take a “not taken” off the prompt: it goes again', () => {
    hold(item({ send: { id: 'a', state: 'not-taken', at: 1 } }));
    saveQueueEdit('s1', item(), { text: 'new words' });
    expect(queue()[0].send).toBeUndefined();
  });

  it('a prompt that left the queue takes no words: they become a new one, at the end, that starts afresh', () => {
    hold(item({ id: 2, text: 'the next one' }));
    const opened = item({
      images: [{ name: 'a.png', dataUrl: 'data:,' }], afterChain: [{ id: 7, text: 'then' }], execState: 'main', execStepIdx: 0,
      forceStart: true, lastFiredAt: 5, totalFires: 2, send: { id: 'a', state: 'not-taken', at: 1 },
    });
    expect(saveQueueEdit('s1', opened, { text: 'new words' })).toBe(true);
    expect(queue().map((i) => [i.text, i.position])).toEqual([['the next one', 0], ['new words', 1]]);
    const added = queue()[1];
    expect(added).toMatchObject({ sessionId: 's1', images: opened.images, afterChain: opened.afterChain });
    expect(added.id).toBeGreaterThan(2);
    for (const field of ['execState', 'execStepIdx', 'forceStart', 'lastFiredAt', 'totalFires', 'send']) expect(added).not.toHaveProperty(field);
  });

  it('follows a session to the id it has now', () => {
    hold(item());
    useQueueStore.getState().migrateSession('s1', 's1-cleared');
    expect(itemNow(useQueueStore.getState().queues, 's1', 1)?.text).toBe('old words');
    expect(saveQueueEdit('s1', item(), { text: 'new words' })).toBe(true);
    expect(queue('s1-cleared').map((i) => i.text)).toEqual(['new words']);
    expect(queue()).toEqual([]);
    useQueueStore.getState().migrateSession('s1-cleared', 's1');
  });
});
