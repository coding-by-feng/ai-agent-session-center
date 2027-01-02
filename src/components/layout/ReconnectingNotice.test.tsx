import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWsStore } from '@/stores/wsStore';
import ReconnectingNotice, { NOTICE_AFTER_MS } from './ReconnectingNotice';

const words = /Reconnecting/;
beforeEach(() => { vi.useFakeTimers(); useWsStore.setState({ connected: true, snapshotReceived: true }); });
afterEach(() => { vi.useRealTimers(); useWsStore.setState({ connected: false, snapshotReceived: false }); });

describe('ReconnectingNotice', () => {
  it('says the page is out of date once the server has been gone for a moment, and leaves when it is back', () => {
    render(<ReconnectingNotice />);
    act(() => { useWsStore.setState({ connected: false }); });
    expect(screen.queryByText(words)).toBeNull();
    act(() => { vi.advanceTimersByTime(NOTICE_AFTER_MS); });
    expect(screen.getByRole('status').textContent).toMatch(words);
    act(() => { useWsStore.setState({ connected: true }); });
    expect(screen.queryByText(words)).toBeNull();
  });

  it('stays away for a short gap, and while the first list is still loading', () => {
    render(<ReconnectingNotice />);
    act(() => { useWsStore.setState({ connected: false }); vi.advanceTimersByTime(NOTICE_AFTER_MS - 1); });
    act(() => { useWsStore.setState({ connected: true }); });
    act(() => { vi.advanceTimersByTime(NOTICE_AFTER_MS * 2); });
    expect(screen.queryByText(words)).toBeNull();
    act(() => { useWsStore.setState({ connected: false, snapshotReceived: false }); });
    act(() => { vi.advanceTimersByTime(NOTICE_AFTER_MS * 2); });
    expect(screen.queryByText(words)).toBeNull();
  });
});
