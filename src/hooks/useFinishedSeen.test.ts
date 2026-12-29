// useFinishedSeen.test.ts — a finished turn is seen once its session is on a screen a person can see (Dec 29 2026).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAttentionStore } from '@/stores/attentionStore';
import type { NotificationRecord } from '@/types/notification';
import { useFinishedCleared, useFinishedSeen } from './useFinishedSeen';

const finish = (sessionId: string, raisedAt = 1): NotificationRecord => ({
  id: sessionId, key: `local|${sessionId}:finished`, kind: 'finished', sessionId, computerId: null, computer: null, title: sessionId, detail: '',
  raisedAt, endedAt: null, end: null, endedBy: null, dismissedAt: null, dismissedBy: null, alertId: null,
});
const setRecords = (records: NotificationRecord[]) => act(() => useAttentionStore.getState().setRecords(records));
const real = useAttentionStore.getState().markFinishedSeen;
const mark = vi.fn();

beforeEach(() => {
  mark.mockReset();
  useAttentionStore.setState({ records: [], markFinishedSeen: mark });
});
afterEach(() => useAttentionStore.setState({ records: [], markFinishedSeen: real }));

describe('useFinishedSeen', () => {
  it('marks only the session on screen, also when it finishes while open', () => {
    useAttentionStore.setState({ records: [finish('a'), finish('b')] });
    renderHook(() => useFinishedSeen('a', null, () => true));
    expect(mark.mock.calls).toEqual([[['local|a:finished']]]);
    setRecords([finish('a', 2), finish('b')]);
    expect(mark).toHaveBeenCalledTimes(2);
  });

  it('waits until a person can see it', () => {
    let visible = false;
    const look = () => visible;
    useAttentionStore.setState({ records: [finish('a')] });
    renderHook(() => useFinishedSeen('a', null, look));
    expect(mark).not.toHaveBeenCalled();
    visible = true;
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(mark).toHaveBeenCalledTimes(1);
  });

  it('a refusal is not asked again until the person comes back', () => {
    useAttentionStore.setState({ records: [finish('a')] });
    renderHook(() => useFinishedSeen('a', null, () => true));
    setRecords([finish('a')]);
    setRecords([finish('a')]);
    expect(mark).toHaveBeenCalledTimes(1);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(mark).toHaveBeenCalledTimes(2);
  });
});

describe('useFinishedCleared', () => {
  it('says which finishes went, on whatever device they were seen', () => {
    const cleared = vi.fn();
    useAttentionStore.setState({ records: [finish('a'), finish('b')] });
    renderHook(() => useFinishedCleared(null, cleared));
    setRecords([finish('b')]);
    expect(cleared.mock.calls).toEqual([['a']]);
  });
});
