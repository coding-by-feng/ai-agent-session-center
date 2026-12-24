import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore } from '@/stores/roomStore';
import { useUiStore } from '@/stores/uiStore';
import { useWsStore } from '@/stores/wsStore';
import type { Session } from '@/types/session';
import TerminalToolbar from '@/components/terminal/TerminalToolbar';
import LiteClientView from './LiteClientView';

vi.mock('@/lib/liteClient', () => ({ IS_LITE_CLIENT: true }));
vi.mock('./DetailPanel', () => ({
  TerminalContent: ({ sessionId }: { sessionId: string }) => <div>Terminal {sessionId}</div>,
}));
vi.mock('@/components/terminal/SwitchAgentMenu', () => ({
  default: () => <button aria-label="Switch agent" />,
}));

const session = (id: string, pinned = false) => ({
  sessionId: id, title: id, terminalId: 'term-' + id, status: 'idle', pinned, events: [], promptHistory: [],
}) as unknown as Session;

describe('Lite Client session shell', () => {
  beforeEach(() => {
    localStorage.clear();
    useWsStore.setState({ connected: true, snapshotReceived: true });
    useUiStore.getState().closeModal();
    useRoomStore.setState({ rooms: [] });
    useSessionStore.setState({
      sessions: new Map([['a', session('a')], ['b', session('b', true)]]),
      selectedSessionId: null,
    });
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('opens the last live session and exposes only the two tabs, including after a selection change', () => {
    localStorage.setItem('lite-client-last-session', 'b');
    render(<LiteClientView />);
    expect(screen.getByText('Terminal b')).toBeTruthy();
    expect(screen.getAllByRole('tab').map(t => t.textContent)).toEqual(['Terminal', 'Project']);
    fireEvent.click(screen.getByRole('button', { name: 'a' }));
    expect(screen.getByText('Terminal a')).toBeTruthy();
    expect(localStorage.getItem('lite-client-last-session')).toBe('a');
    expect(screen.getByText('Pinned')).toBeTruthy();
    expect(screen.queryByText('Active now')).toBeNull();
  });

  it('lists the sessions working or waiting for you under Active now', () => {
    useSessionStore.setState({ sessions: new Map([['a', { ...session('a'), status: 'working' as const }], ['c', session('c')]]) });
    render(<LiteClientView />);
    const active = screen.getByText('Active now').closest('details')!;
    expect(within(active).getByRole('button', { name: 'a' })).toBeTruthy();
    expect(within(active).queryByRole('button', { name: 'c' })).toBeNull();
  });

  it('opens creation even with no sessions and preserves pending selection until the server responds', () => {
    useSessionStore.setState({ sessions: new Map() });
    render(<LiteClientView />);
    fireEvent.click(screen.getByRole('button', { name: /New Session/ }));
    expect(useUiStore.getState().activeModal).toBe('new-session');
    act(() => useSessionStore.setState({ sessions: new Map([['a', session('a')]]), selectedSessionId: 'c' }));
    expect(useSessionStore.getState().selectedSessionId).toBe('c');
    act(() => useSessionStore.setState({ sessions: new Map([['a', session('a')], ['c', session('c')]]) }));
    expect(screen.getByText('Terminal c')).toBeTruthy();
  });

  it('confirms the row target independently of the current session, without Archive', () => {
    useSessionStore.setState({ selectedSessionId: 'a' });
    render(<LiteClientView />);
    fireEvent.click(screen.getByRole('button', { name: 'Kill session b' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('"b"');
    expect(within(dialog).queryByText(/archive/i)).toBeNull();
    fireEvent.click(within(dialog).getByText('CANCEL'));
    expect(useSessionStore.getState().selectedSessionId).toBe('a');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([false, true])('only shows the eight terminal actions (fullscreen %s)', isFullscreen => {
    const handler = vi.fn();
    render(<TerminalToolbar isFullscreen={isFullscreen} onFullscreen={handler} onSendEscape={handler}
      onSendArrowUp={handler} onSendArrowDown={handler} onSendEnter={handler} onPaste={handler}
      onAttachFiles={handler} onToggleSearch={handler} onPopOut={handler} onFork={handler}
      onClone={handler} switchAgentSessionId="a" onRestart={handler} onClearOutput={handler}
      onToggleAiPopup={handler} onToggleAutoScroll={handler} onCall={handler} />);
    const labels = screen.getAllByRole('button').map(b => b.getAttribute('aria-label'));
    expect(labels).toEqual(['Attach files', expect.stringMatching(/fullscreen/i), 'Find in terminal',
      'Pop out to a window', 'Fork this session', 'Clone session', 'Switch agent', 'Restart session']);
  });
});
