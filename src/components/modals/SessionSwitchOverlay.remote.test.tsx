/**
 * Other computers' shared sessions in the ⌘E switcher (Nov 30 2026): listed after this computer's own, under the
 * computer's name, from the cached checks only; letting go on one opens that computer's window at the session.
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import SessionSwitchOverlay from './SessionSwitchOverlay';
import { useSessionStore } from '@/stores/sessionStore';
import { useRemoteChecksStore } from '@/stores/remoteChecksStore';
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
    (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { open } };
    useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
    useRemoteChecksStore.setState({ checks: {}, computers: [] });
  });
  afterEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('lists shared sessions after this computer’s, under the computer’s name', () => {
    useSessionStore.setState({ sessions: new Map([['l1', local('l1', 'Local one')]]), selectedSessionId: null });
    seedRemote();
    render(<SessionSwitchOverlay />);
    act(() => tapE());
    const rows = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(rows[0]).toBe('Switch to Local one');
    expect(rows.slice(1)).toEqual([
      'Open Nightly build on Linux box (opens its window)',
      'Open Scraper fix on Linux box (opens its window)',
    ]);
    expect(screen.getByText('Linux box')).toBeTruthy();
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
