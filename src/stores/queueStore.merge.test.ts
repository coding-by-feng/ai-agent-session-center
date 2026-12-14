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

  // Dec 14 2026: the editor stays open while the scheduler and other devices keep working, so the sources are
  // checked again at save time against what the draft was built from.
  describe('with the sources the draft was built from', () => {
    const sources = () => useQueueStore.getState().queues.get('s1')!.filter((i) => i.id === 1 || i.id === 3);

    it('merges when they are unchanged, and says so', () => {
      const ok = useQueueStore.getState().mergeItems('s1', [1, 3], { text: 'merged' }, sources());
      expect(ok).toBe(true);
      expect(useQueueStore.getState().queues.get('s1')!.map((i) => i.text)).toEqual(['merged', 'p2', 'p4']);
    });

    it('refuses when one started sending meanwhile (its text would go out twice)', () => {
      const snap = sources();
      const q = useQueueStore.getState().queues.get('s1')!;
      useQueueStore.setState({ queues: new Map([['s1', q.map((i) => (i.id === 1 ? { ...i, execState: 'main' as const } : i))]]) });
      const before = useQueueStore.getState().queues;
      expect(useQueueStore.getState().mergeItems('s1', [1, 3], { text: 'merged' }, snap)).toBe(false);
      expect(useQueueStore.getState().queues).toBe(before);
    });

    it('refuses when one was edited or removed elsewhere', () => {
      const snap = sources();
      const q = useQueueStore.getState().queues.get('s1')!;
      useQueueStore.setState({ queues: new Map([['s1', q.map((i) => (i.id === 3 ? { ...i, text: 'edited on the phone' } : i))]]) });
      expect(useQueueStore.getState().mergeItems('s1', [1, 3], { text: 'merged' }, snap)).toBe(false);
      useQueueStore.setState({ queues: new Map([['s1', q.filter((i) => i.id !== 3)]]) });
      expect(useQueueStore.getState().mergeItems('s1', [1, 3], { text: 'merged' }, snap)).toBe(false);
      expect(useQueueStore.getState().queues.get('s1')!.map((i) => i.text)).toEqual(['p1', 'p2', 'p4']);
    });
  });
});

