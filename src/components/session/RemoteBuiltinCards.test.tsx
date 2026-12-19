// RemoteBuiltinCards.test.tsx — plan Part B, D2 (Dec 19 2026): other computers' pinned and lately opened sessions in
// this window's PINNED and RECENT frames, naming their computer.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const show = vi.hoisted(() => vi.fn());
vi.mock('./showRemoteSession', () => ({ showRemoteSession: show }));

import RemoteBuiltinCards from './RemoteBuiltinCards';
import { useComputerControlStore } from '@/stores/computerControlStore';
import { useRemoteChecksStore } from '@/stores/remoteChecksStore';
import { useRemoteViewStore, REMOTE_RECENT_MAX } from '@/stores/remoteViewStore';

const row = (id: string, title: string, pinned: boolean) => ({
  id, title, status: 'working', cli: 'claude' as const, needsYou: false, queueCount: 0, lastActivityAt: 1,
  pinned, proceed: false, remark: null, roomPath: null, request: null,
});

beforeEach(() => {
  show.mockClear();
  useRemoteChecksStore.setState({ computers: [{ id: 'mini', name: 'Mac mini' }] as never });
  useComputerControlStore.setState({
    errors: {},
    byComputer: { mini: { level: 'act', at: 1, rows: { a: row('a', 'Release notes', true), b: row('b', 'Docs', false) } } },
  });
  useRemoteViewStore.setState({ shown: null, recent: [] });
});
afterEach(cleanup);

describe('RemoteBuiltinCards', () => {
  it('PINNED lists only the sessions pinned on their own computer, naming it, and opens one here', () => {
    render(<RemoteBuiltinCards kind="pinned" />);
    const card = screen.getByTestId('remote-pinned-a');
    expect(card).toHaveTextContent('Release notes');
    expect(card).toHaveTextContent('Mac mini');
    expect(screen.queryByTestId('remote-pinned-b')).toBeNull();
    fireEvent.click(card);
    expect(show).toHaveBeenCalledWith('mini', 'Mac mini', 'a');
  });

  it('RECENT lists what was opened here, newest first, and drops a session no longer shared', () => {
    const { show: open } = useRemoteViewStore.getState();
    open({ computerId: 'mini', computerName: 'Mac mini', sessionId: 'b' });
    open({ computerId: 'mini', computerName: 'Mac mini', sessionId: 'gone' });
    open({ computerId: 'mini', computerName: 'Mac mini', sessionId: 'a' });
    render(<RemoteBuiltinCards kind="recent" />);
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('data-testid'))).toEqual(['remote-recent-a', 'remote-recent-b']);
    expect(screen.getByTestId('remote-recent-a').getAttribute('aria-current')).toBe('true');
  });

  it('keeps at most a few recent ones', () => {
    const { show: open } = useRemoteViewStore.getState();
    for (let i = 0; i < REMOTE_RECENT_MAX + 3; i++) open({ computerId: 'x', computerName: 'X', sessionId: `s${i}` });
    expect(useRemoteViewStore.getState().recent).toHaveLength(REMOTE_RECENT_MAX);
    expect(useRemoteViewStore.getState().recent[0].sessionId).toBe(`s${REMOTE_RECENT_MAX + 2}`);
  });
});
