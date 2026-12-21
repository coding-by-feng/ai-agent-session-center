/**
 * Other computers' shared sessions in the ⌘E switcher (Nov 30 2026): interleaved by activity, with the
 * computer's name, from the cached checks only; letting go on one opens that computer's window at the session.
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import SessionSwitchOverlay from './SessionSwitchOverlay';
import { useSessionStore } from '@/stores/sessionStore';
import { useRemoteChecksStore } from '@/stores/remoteChecksStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { isMac } from '@/lib/shortcutKeys';
import type { Session } from '@/types';
import type { RemoteComputer, RemoteComputerCheck } from '@/types/electron';

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
});

const MOD = isMac ? 'Meta' : 'Control';
const modKey = isMac ? { metaKey: true } : { ctrlKey: true };

function local(id: string, title: string): Session {
  return {
    sessionId: id, status: 'waiting', title, projectName: 'p', projectPath: '/tmp/p', source: 'terminal',
    startedAt: Date.now(), lastActivityAt: Date.now(), endedAt: null, promptHistory: [], toolLog: [],
    responseLog: [], events: [], toolUsage: {}, totalToolCalls: 0, archived: 0, queueCount: 0,
  } as unknown as Session;
}

const linux = { id: 'lnx', name: 'Linux box', status: 'active' } as RemoteComputer;
const check: RemoteComputerCheck = {
  state: 'online', via: 'tailnet', sharedSessions: 2, needsYou: 0, message: null,
  sessions: [
    { id: 'r1', title: 'Nightly build', status: 'waiting', agent: 'claude', lastActivityAt: Date.now() - 120_000 },
    { id: 'r2', title: 'Scraper fix', status: 'working', agent: 'codex', lastActivityAt: Date.now() },
  ],
} as RemoteComputerCheck;

const open = vi.fn(async () => ({ ok: true as const, data: null }));

function tapE() {
  fireEvent.keyDown(document, { key: 'e', ...modKey });
  fireEvent.keyUp(document, { key: 'e', ...modKey });
}
function release() {
  fireEvent.keyUp(document, { key: MOD });
}

function seedRemote(at = Date.now()) {
  act(() => {
    useRemoteChecksStore.getState().setComputers([linux]);
    useRemoteChecksStore.getState().put('lnx', check, at);
  });
}

describe('SessionSwitchOverlay — other computers', () => {
  beforeEach(() => {
    open.mockClear();
    useRemoteViewStore.setState({ shown: null, recent: [] });
    (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { open } };
    useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
    useRemoteChecksStore.setState({ checks: {}, computers: [] });
  });
  afterEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('interleaves devices by work, keeping the computer name on every remote row', () => {
    const session = local('l1', 'Local one');
    session.events = [{ type: 'PostToolUse', timestamp: Date.now() - 30_000 } as Session['events'][number]];
    useSessionStore.setState({ sessions: new Map([['l1', session]]), selectedSessionId: null });
    seedRemote();
    render(<SessionSwitchOverlay />);
    act(() => tapE());
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Open Scraper fix on Linux box (opens its window)',
      'Switch to Local one',
      'Open Nightly build on Linux box (opens its window)',
    ]);
    expect(screen.getAllByText('Linux box')).toHaveLength(2);
  });

  it('excludes only the foreground remote session, even if a local id matches', () => {
    useSessionStore.setState({ sessions: new Map([['r2', local('r2', 'Local one')]]), selectedSessionId: 'r2' });
    seedRemote();
    useRemoteViewStore.setState({ shown: { computerId: 'lnx', computerName: 'Linux box', sessionId: 'r2' } });
    render(<SessionSwitchOverlay />);
    act(() => tapE());
    expect(screen.queryByText('Scraper fix')).toBeNull();
    expect(screen.getByText('Local one')).toBeInTheDocument();
    expect(screen.getByText('Nightly build')).toBeInTheDocument();
  });

  it('letting go on a remote row opens that computer at the session, without selecting a local one', () => {
    useSessionStore.setState({ sessions: new Map([['l1', local('l1', 'Local one')]]), selectedSessionId: null });
    seedRemote();
    render(<SessionSwitchOverlay />);
    act(() => { tapE(); tapE(); });
    act(() => release());
    expect(open).toHaveBeenCalledWith('lnx', 'r1');
    expect(useSessionStore.getState().selectedSessionId).toBeNull();
  });

  it('opens with only remote sessions to switch to', () => {
    seedRemote();
    render(<SessionSwitchOverlay />);
    act(() => tapE());
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('leaves out a stale check and asks nothing new', () => {
    seedRemote(Date.now() - 10 * 60_000);
    useSessionStore.setState({ sessions: new Map([['l1', local('l1', 'Local one')]]), selectedSessionId: null });
    render(<SessionSwitchOverlay />);
    act(() => tapE());
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(open).not.toHaveBeenCalled();
  });

  it('shows no remote rows outside the desktop app', () => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    useSessionStore.setState({ sessions: new Map([['l1', local('l1', 'Local one')]]), selectedSessionId: null });
    seedRemote();
    render(<SessionSwitchOverlay />);
    act(() => tapE());
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });
});
