// Mark read on a phone: the finish counts as seen on every device (Jan 2 2027), so the session leaves the Finished room.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAttentionStore } from '@/stores/attentionStore';
import type { Session } from '@/types';
import type { NotificationRecord } from '@/types/notification';
import { useSessionActions } from './useSessionActions';

const rec = (sessionId: string) => ({ id: sessionId, key: `|${sessionId}|finished`, kind: 'finished', sessionId, computerId: null, raisedAt: 1, endedAt: null, dismissedAt: null }) as unknown as NotificationRecord;
const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));

beforeEach(() => { vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); useAttentionStore.setState({ records: [rec('a'), rec('b')] }); });
afterEach(() => { vi.unstubAllGlobals(); useAttentionStore.setState({ records: [] }); });

it('marks only that session’s finish seen', async () => {
  const { result } = renderHook(() => useSessionActions());
  await act(async () => result.current.markRead({ sessionId: 'a', lastActivityAt: 5 } as Session));
  expect(useAttentionStore.getState().records.map((r) => r.sessionId)).toEqual(['b']);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
