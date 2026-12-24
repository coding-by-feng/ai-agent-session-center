// useCalledSessions.test.ts — which sessions this device has a voice call with (Dec 25 2026): read now and every
// CALLS_POLL_MS, never again once the Mac says it has no such route.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CALLS_POLL_MS, resetCalledSessionsForTest, useCalledSessions } from './useCalledSessions';

const calls = (...ids: (string | null)[]) => new Response(JSON.stringify({
  success: true, data: { calls: ids.map((id, i) => ({ callId: `c${i}`, target: id ? { sessionId: id, title: id } : null, live: true, paused: false })) },
}), { status: 200 });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { resetCalledSessionsForTest(); vi.useFakeTimers(); fetchMock = vi.fn(async () => calls('s1', null)); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('useCalledSessions', () => {
  it('names the sessions in a call, leaving out a call to the Voice central, and follows changes', async () => {
    const { result } = renderHook(() => useCalledSessions());
    await flush();
    expect([...result.current]).toEqual(['s1']);
    const first = result.current;
    await act(async () => { await vi.advanceTimersByTimeAsync(CALLS_POLL_MS); });
    expect(result.current).toBe(first); // the same calls: no new set, so no re-render of the list
    fetchMock.mockImplementation(async () => calls());
    await act(async () => { await vi.advanceTimersByTimeAsync(CALLS_POLL_MS); });
    expect(result.current.size).toBe(0);
  });

  it('stops asking a Mac without calls', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 404 }));
    renderHook(() => useCalledSessions());
    await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(CALLS_POLL_MS * 3); });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the last answer when a read fails or is not the expected shape', async () => {
    const { result } = renderHook(() => useCalledSessions());
    await flush();
    fetchMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response('[]', { status: 200 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(CALLS_POLL_MS * 2); });
    expect([...result.current]).toEqual(['s1']);
  });

  it('asks only while the list is on show', async () => {
    const { rerender } = renderHook(({ on }) => useCalledSessions(on), { initialProps: { on: false } });
    await act(async () => { await vi.advanceTimersByTimeAsync(CALLS_POLL_MS * 2); });
    expect(fetchMock).not.toHaveBeenCalled();
    rerender({ on: true });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks nothing more after it is gone', async () => {
    const { unmount } = renderHook(() => useCalledSessions());
    await flush();
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(CALLS_POLL_MS * 2); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
