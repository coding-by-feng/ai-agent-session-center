// CallFocusPanel.test.tsx — the calls focus panel (Dec 24 2026, voice-ui-spec Part 5). Store seeded directly.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { Session } from '@/types';
import { useVoiceCallStore, resetVoiceCallsForTests, type DesktopCall } from '@/stores/voiceCallStore';
import { useUiStore } from '@/stores/uiStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { CALL_FOCUS_VIEW_KEY } from '@/lib/voice/callFocusPrefs';

const openCallSession = vi.fn();
vi.mock('@/lib/voice/openCallSession', () => ({ openCallSession: (...a: unknown[]) => openCallSession(...a) }));
vi.mock('@/lib/voice/desktopCall', async (orig) => ({
  ...(await orig<typeof import('@/lib/voice/desktopCall')>()),
  pageCanCall: () => true,
}));

import CallFocusPanel from './CallFocusPanel';

const call = (key: string, sessionId: string, over: Partial<DesktopCall> = {}): DesktopCall => ({
  key, callId: `c-${key}`, target: { sessionId, title: sessionId }, phase: 'live', message: null, muted: false, paused: false,
  pausedAt: null, startedAt: Date.now(), lines: [], sessionState: null, waiting: null, centralId: null, added: [], endedAt: null,
  panelClosed: false, changedAt: 0, ...over,
});
const s = (id: string, over: Partial<Session> = {}): Session =>
  ({ sessionId: id, title: id, status: 'idle', lastActivityAt: 1, events: [], promptHistory: [], terminalId: `t-${id}`, cliSource: 'claude', ...over }) as unknown as Session;

const switchTo = vi.fn(async () => {});
const start = vi.fn(async () => {});
const togglePause = vi.fn();
const toggleMute = vi.fn();
const end = vi.fn();

function setup() {
  useSessionStore.setState({
    sessions: new Map([
      ['live', s('live')],
      ['paused', s('paused')],
      ['kid', s('kid', { openedBy: { sessionId: 'live', centralId: null } } as Partial<Session>)],
      ['pin', s('pin', { pinned: true, status: 'working' } as Partial<Session>)],
    ]),
  });
  useVoiceCallStore.setState({
    calls: { a: call('a', 'paused', { paused: true }), b: call('b', 'live') }, currentKey: 'b',
    switchTo, start, togglePause, toggleMute, end,
  });
  return render(<MemoryRouter><CallFocusPanel /></MemoryRouter>);
}

beforeEach(() => {
  resetVoiceCallsForTests();
  [switchTo, start, togglePause, toggleMute, end, openCallSession].forEach((f) => f.mockClear());
  useUiStore.setState({ callFocusOpen: true, callFocusView: '2d', callFocusExpanded: new Set() });
  useSettingsStore.setState({ scene3dEnabled: false } as never);
});
afterEach(() => {
  const init = useVoiceCallStore.getInitialState();
  useVoiceCallStore.setState({ switchTo: init.switchTo, start: init.start, togglePause: init.togglePause, toggleMute: init.toggleMute, end: init.end });
  resetVoiceCallsForTests();
});

describe('CallFocusPanel', () => {
  it('titles the counts and lists In a call (live first, with its descendants) then Pinned', () => {
    setup();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Calls · 2Pinned · 1');
    const inCall = screen.getByRole('region', { name: 'In a call' });
    const avatars = within(inCall).getAllByRole('button', { name: /call$/i });
    expect(avatars.map((b) => b.getAttribute('title'))).toEqual(['live', 'paused']);
    expect(within(inCall).getByRole('list', { name: 'Sessions under live' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Pinned' })).getByText('pin')).toBeTruthy();
  });

  it('a call’s avatar switches to it and the panel stays; a descendant or a pinned session opens it', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /^paused, .*Go to this call$/ }));
    expect(switchTo).toHaveBeenCalledWith('a');
    fireEvent.click(screen.getByRole('button', { name: /^kid, .*Open it$/ }));
    expect(openCallSession).toHaveBeenCalledWith('kid');
    fireEvent.click(screen.getByRole('button', { name: /^pin, .*Open it$/ }));
    expect(openCallSession).toHaveBeenLastCalledWith('pin');
  });

  it('every card jumps to its session’s TERMINAL tab, in a call or pinned, in both views (asked on a call, Dec 24 2026)', () => {
    setup();
    for (const id of ['live', 'paused', 'pin']) {
      openCallSession.mockClear();
      fireEvent.click(screen.getByRole('button', { name: `Open ${id}’s terminal` }));
      expect(openCallSession).toHaveBeenCalledWith(id, 'terminal');
    }
    expect(switchTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'A list (☰)' }));
    openCallSession.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Open live’s terminal' }));
    expect(openCallSession).toHaveBeenCalledWith('live', 'terminal');
  });

  it('a waiting card keeps Handle as its way to the terminal, with no second terminal button', () => {
    setup();
    act(() => {
      useSessionStore.setState((st) => ({ sessions: new Map(st.sessions).set('pin', s('pin', { pinned: true, status: 'approval' } as Partial<Session>)) }));
    });
    expect(screen.queryByRole('button', { name: 'Open pin’s terminal' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Handle what pin asks' }));
    expect(openCallSession).toHaveBeenCalledWith('pin', 'terminal');
  });

  it('a pinned session not in a call offers 📞 Call, which starts one', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Call pin' }));
    expect(start).toHaveBeenCalledWith({ sessionId: 'pin', title: 'pin' });
  });

  it('the bottom controls act on the live call only', () => {
    setup();
    const controls = screen.getByRole('group', { name: 'Live call: live' });
    fireEvent.click(within(controls).getByRole('button', { name: '⏸ Pause' }));
    fireEvent.click(within(controls).getByRole('button', { name: '🔇 Mute' }));
    fireEvent.click(within(controls).getByRole('button', { name: '✕ End' }));
    expect(togglePause).toHaveBeenCalledWith('b');
    expect(toggleMute).toHaveBeenCalledWith('b');
    expect(end).toHaveBeenCalledWith('b');
  });

  it('switches to the list view and remembers it; 3D is off without the 3D setting', () => {
    setup();
    const threeD = screen.getByRole('button', { name: /3D office/ });
    expect(threeD).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'A list (☰)' }));
    expect(useUiStore.getState().callFocusView).toBe('list');
    expect(localStorage.getItem(CALL_FOCUS_VIEW_KEY)).toBe('list');
    expect(screen.getByRole('button', { name: 'A list (☰)' })).toHaveAttribute('aria-pressed', 'true');
    useUiStore.getState().setCallFocusView('2d');
  });

  it('marks a card that carries a tree (it takes a whole row in a narrow window)', () => {
    const { container } = setup();
    const cells = [...container.querySelectorAll('li[data-look]')];
    const live = cells.find((c) => c.textContent?.includes('live'));
    const paused = cells.find((c) => c.textContent?.includes('paused') && !c.textContent?.includes('kid'));
    expect(live?.hasAttribute('data-has-tree')).toBe(true);
    expect(paused?.hasAttribute('data-has-tree')).toBe(false);
  });

  it('Esc and ✕ close it', () => {
    setup();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(useUiStore.getState().callFocusOpen).toBe(false);
    useUiStore.setState({ callFocusOpen: true });
    fireEvent.click(screen.getByRole('button', { name: 'Close calls panel' }));
    expect(useUiStore.getState().callFocusOpen).toBe(false);
  });

  it('closing it gives focus back to the rail’s 📞N, which opened it', () => {
    const opener = document.createElement('button');
    opener.dataset.testid = 'rail-calls-button';
    document.body.appendChild(opener);
    try {
      const { unmount } = setup();
      expect(document.activeElement).not.toBe(opener);
      unmount(); // App unmounts the panel when callFocusOpen goes false
      expect(document.activeElement).toBe(opener);
    } finally {
      opener.remove();
    }
  });

  it('Esc closes only the panel: it never reaches the detail panel hidden under it (window listeners)', () => {
    setup();
    const behind = vi.fn();
    window.addEventListener('keydown', behind);
    document.addEventListener('keydown', behind);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    window.removeEventListener('keydown', behind);
    document.removeEventListener('keydown', behind);
    expect(useUiStore.getState().callFocusOpen).toBe(false);
    expect(behind).not.toHaveBeenCalled();
  });

  it('leaves Escape to something open in its 3D view that closes itself (the style menu, a robot\'s card)', () => {
    setup();
    const menu = document.body.appendChild(document.createElement('div'));
    menu.setAttribute('data-own-escape', '');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(useUiStore.getState().callFocusOpen).toBe(true);
    menu.remove();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(useUiStore.getState().callFocusOpen).toBe(false);
  });

  it('arrow keys move between entries', () => {
    setup();
    const first = screen.getByRole('button', { name: /^live, .*Live call$/ });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement?.getAttribute('title')).toBe('kid');
  });
});
