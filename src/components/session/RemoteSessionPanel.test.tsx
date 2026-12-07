// RemoteSessionPanel — another computer's shared session in this window's panel (Dec 3 2026), driven by a fake relay.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import type { RemoteRelayAPI, RemoteRelayEvent, RemoteRelaySession } from '@/types/electron';

const terminal = vi.hoisted(() => ({
  options: [] as Array<{ ws: unknown; remote?: boolean }>,
  attach: vi.fn(),
  detach: vi.fn(),
  output: vi.fn(),
  closed: vi.fn(),
}));
vi.mock('@/hooks/useTerminal', () => ({
  useTerminal: (opts: { ws: unknown; remote?: boolean }) => {
    terminal.options.push(opts);
    return {
      containerRef: { current: null },
      attach: terminal.attach,
      detach: terminal.detach,
      focusTerminal: () => {},
      handleTerminalOutput: terminal.output,
      handleTerminalReady: vi.fn(),
      handleTerminalClosed: terminal.closed,
      handleTerminalGeometry: vi.fn(),
      handleTerminalCleared: vi.fn(),
    };
  },
}));
const openWindow = vi.hoisted(() => vi.fn());
vi.mock('./openRemoteSession', () => ({ openRemoteSession: openWindow }));

import RemoteSessionPanel from './RemoteSessionPanel';
import { remoteNotice as noticeFor } from '@/lib/remoteSessionNotice';
import { useRemoteViewStore } from '@/stores/remoteViewStore';

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const VIEW = { computerId: ID, computerName: 'Studio Mac', sessionId: 's1' };
const SESSION: RemoteRelaySession = {
  sessionId: 's1', title: 'Exmouth fix', projectName: 'exmouth', status: 'working', terminalId: 'term-9', cliSource: 'claude', lastActivityAt: 1,
};

function fakeRelay() {
  let listener: ((e: RemoteRelayEvent) => void) | null = null;
  const relay = {
    open: vi.fn(() => Promise.resolve(true)),
    close: vi.fn(() => Promise.resolve(true)),
    send: vi.fn(),
    onEvent: vi.fn((fn: (e: RemoteRelayEvent) => void) => {
      listener = fn;
      return () => { listener = null; };
    }),
  } satisfies RemoteRelayAPI;
  const emit = (e: RemoteRelayEvent) => act(() => { listener?.(e); });
  return { relay, emit };
}

const lastWs = () => terminal.options[terminal.options.length - 1]?.ws as { send(d: string): void } | null;

beforeEach(() => {
  terminal.options = [];
  vi.clearAllMocks();
  useRemoteViewStore.setState({ shown: VIEW });
});

describe('RemoteSessionPanel', () => {
  it('opens the relay for that computer while shown, as a remote terminal, and lets go when gone', () => {
    const { relay } = fakeRelay();
    const { unmount } = render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    expect(relay.open).toHaveBeenCalledWith(ID);
    expect(screen.getByText('Connecting to Studio Mac…')).toBeInTheDocument();
    expect(terminal.options.every((o) => o.remote === true)).toBe(true);
    unmount();
    expect(relay.close).toHaveBeenCalledWith(ID);
  });

  it('once open, attaches the session\'s terminal and drives it through the relay', () => {
    const { relay, emit } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    emit({ id: ID, kind: 'state', state: 'open', message: null });
    emit({ id: ID, kind: 'sessions', sessions: [SESSION] });
    expect(terminal.attach).toHaveBeenCalledWith('term-9');
    expect(screen.getByText('Exmouth fix')).toBeInTheDocument();
    expect(screen.queryByText(/Connecting/)).not.toBeInTheDocument();
    const ws = lastWs();
    expect(ws).not.toBeNull();
    ws!.send('{"type":"terminal_subscribe","terminalId":"term-9"}');
    expect(relay.send).toHaveBeenCalledWith(ID, '{"type":"terminal_subscribe","terminalId":"term-9"}');
    emit({ id: ID, kind: 'frame', data: '{"type":"terminal_output","terminalId":"term-9","data":"aGk="}' });
    expect(terminal.output).toHaveBeenCalledWith('term-9', 'aGk=');
  });

  it('ignores another computer\'s events', () => {
    const { relay, emit } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    emit({ id: 'other', kind: 'state', state: 'open', message: null });
    expect(screen.getByText('Connecting to Studio Mac…')).toBeInTheDocument();
  });

  it('says when another device drives the session there', () => {
    const { relay, emit } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    emit({ id: ID, kind: 'state', state: 'open', message: null });
    emit({ id: ID, kind: 'sessions', sessions: [SESSION] });
    emit({ id: ID, kind: 'frame', data: '{"type":"control_denied","sessionId":"s1","terminalId":"term-9","by":"iPhone"}' });
    expect(screen.getByRole('status')).toHaveTextContent('iPhone is driving this session there. Your keys weren’t sent.');
  });

  it('a refused or unreachable computer shows its message and Try again, which asks again', () => {
    const { relay, emit } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    emit({ id: ID, kind: 'state', state: 'revoked', message: 'Studio Mac removed this computer.' });
    expect(screen.getByRole('alert')).toHaveTextContent('Studio Mac removed this computer.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(relay.close).toHaveBeenCalledTimes(1);
    expect(relay.open).toHaveBeenCalledTimes(2);
  });

  it('⧉ opens the whole dashboard in its own window; ✕ goes back to this computer', () => {
    const { relay } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    fireEvent.click(screen.getByRole('button', { name: "Open Studio Mac's dashboard" }));
    expect(openWindow).toHaveBeenCalledWith(ID, 'Studio Mac', 's1');
    fireEvent.click(screen.getByRole('button', { name: /^Close/ }));
    expect(useRemoteViewStore.getState().shown).toBeNull();
  });
});

describe('remoteNotice', () => {
  const base = {
    hasRelay: true, state: 'open' as const, message: null, computerName: 'Studio', sessionsLoaded: true,
    session: SESSION, terminalId: 'term-9', closed: false,
  };
  it('is null only when the terminal can be shown', () => {
    expect(noticeFor(base)).toBeNull();
    expect(noticeFor({ ...base, session: null })).toBe('Studio no longer shares this session.');
    expect(noticeFor({ ...base, terminalId: null })).toBe('This session has no terminal on Studio.');
    expect(noticeFor({ ...base, closed: true })).toBe('Its terminal closed on Studio.');
    expect(noticeFor({ ...base, sessionsLoaded: false })).toBe('Connecting to Studio…');
    expect(noticeFor({ ...base, state: 'offline', message: null })).toBe('Can’t reach Studio.');
    expect(noticeFor({ ...base, hasRelay: false })).toBe('This edition opens other computers in their own window.');
  });
});
