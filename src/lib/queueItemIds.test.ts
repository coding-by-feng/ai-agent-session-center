import { describe, expect, it } from 'vitest';
import { keptItemIds } from './queueItemIds';

describe('keptItemIds', () => {
  it('keeps every saved id', () => {
    expect(keptItemIds([{ id: 1796073023344 }, { id: 7 }], 100)).toEqual([1796073023344, 7]);
  });

  it('gives a new one to an item with none, a bad one or a repeat, never one another item has', () => {
    expect(keptItemIds([{}, { id: 101 }, { id: 101 }, { id: -1 }, { id: 'x' }, { id: 1.5 }], 100)).toEqual([100, 101, 102, 103, 104, 105]);
  });
});

describe('a prompt moved to another session', () => {
  it('keeps its id, unless that queue has an item with it', async () => {
    const { useQueueStore } = await import('@/stores/queueStore');
    const item = (id: number, sessionId: string) => ({ id, sessionId, text: `${sessionId}${id}`, position: id, createdAt: 1 });
    useQueueStore.setState({ queues: new Map([['a', [item(1, 'a'), item(2, 'a')]], ['b', [item(1, 'b')]]]) });
    useQueueStore.getState().moveToSession([1, 2], 'a', 'b');
    const moved = useQueueStore.getState().queues.get('b')!;
    expect(moved.map((q) => q.text)).toEqual(['b1', 'a1', 'a2']);
    expect(new Set(moved.map((q) => q.id)).size).toBe(3);
    expect([moved[0].id, moved[2].id]).toEqual([1, 2]);
  });
});
