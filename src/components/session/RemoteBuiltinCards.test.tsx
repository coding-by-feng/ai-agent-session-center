// RemoteBuiltinCards.test.tsx — plan Part B, D2 (Dec 19 2026): other computers' pinned and lately opened sessions in
// this window's PINNED and RECENT frames, naming their computer.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const show = vi.hoisted(() => vi.fn());
vi.mock('./showRemoteSession', () => ({ showRemoteSession: show }));

import RemotePinnedCards from './RemoteBuiltinCards';
import { useComputerControlStore } from '@/stores/computerControlStore';
import { useRemoteChecksStore } from '@/stores/remoteChecksStore';
import { useRemoteViewStore, REMOTE_RECENT_MAX } from '@/stores/remoteViewStore';

const row = (id: string, title: string, pinned: boolean) => ({
  id, title, status: 'working', cli: 'claude' as const, needsYou: false, queueCount: 0, lastActivityAt: 1,
  pinned, proceed: false, remark: null, roomPath: null, request: null, roomId: null, project: null, asleep: false, busy: null, usageLimit: null,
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
    render(<RemotePinnedCards />);
    const card = screen.getByTestId('remote-pinned-a');
    expect(card).toHaveTextContent('Release notes');
    expect(card).toHaveTextContent('Mac mini');
    expect(screen.queryByTestId('remote-pinned-b')).toBeNull();
    fireEvent.click(card);
    expect(show).toHaveBeenCalledWith('mini', 'Mac mini', 'a');
  });

  it('remembers at most a few of the sessions opened here', () => {
    const { show: open } = useRemoteViewStore.getState();
    for (let i = 0; i < REMOTE_RECENT_MAX + 3; i++) open({ computerId: 'x', computerName: 'X', sessionId: `s${i}` });
    expect(useRemoteViewStore.getState().recent).toHaveLength(REMOTE_RECENT_MAX);
    expect(useRemoteViewStore.getState().recent[0].sessionId).toBe(`s${REMOTE_RECENT_MAX + 2}`);
  });
});
