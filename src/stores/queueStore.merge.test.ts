import { beforeEach, describe, expect, it } from 'vitest';
import { useQueueStore, type QueueItem } from './queueStore';

const item = (id: number, position: number, extra: Partial<QueueItem> = {}): QueueItem => ({
  id,
  sessionId: 's1',
  text: `p${id}`,
  position,
  createdAt: 100 + id,
  ...extra,
});

describe('queueStore.mergeItems', () => {
  beforeEach(() => {
    useQueueStore.setState({
      queues: new Map([['s1', [item(1, 0), item(2, 1, { disabled: true, historyId: 9 }), item(3, 2), item(4, 3)]]]),
    });
  });

  it('replaces the selected items with one active Once item at the first one’s place, in one write', () => {
    let writes = 0;
    const off = useQueueStore.subscribe(() => { writes++; });
    useQueueStore.getState().mergeItems('s1', [4, 2], { text: 'merged', images: [] });
    off();
    const q = useQueueStore.getState().queues.get('s1')!;
    expect(writes).toBe(1);
    expect(q.map((i) => [i.id, i.position, i.text])).toEqual([
      [1, 0, 'p1'],
      [2, 1, 'merged'],
      [3, 2, 'p3'],
    ]);
    expect(q[1].type).toBe('once');
    expect(q[1].images).toBeUndefined();
    expect(q[1].disabled).toBeUndefined();
    expect(q[1].historyId).toBeUndefined();
  });

  it('does nothing for fewer than two items or unknown ids', () => {
    const before = useQueueStore.getState().queues;
    useQueueStore.getState().mergeItems('s1', [1], { text: 'x' });
    useQueueStore.getState().mergeItems('s1', [77, 78], { text: 'x' });
    expect(useQueueStore.getState().queues).toBe(before);
  });
});
