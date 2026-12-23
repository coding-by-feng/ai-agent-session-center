// RailAttentionBell.test.tsx — the rail's copy of the header bell (Dec 23 2026): the same count and list, Open goes to
// that session on LIVE, and it never sounds or shows a hint itself (the header bell does that once).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore } from '@/stores/roomStore';
import { useAttentionStore } from '@/stores/attentionStore';
import { useAlertConfigStore } from '@/stores/alertConfigStore';
import { DEFAULT_ALERT_CONFIG } from '@/lib/attention';
import type { Session } from '@/types';

const sound = vi.hoisted(() => ({ play: vi.fn(), playLoud: vi.fn() }));
vi.mock('@/lib/soundEngine', () => ({ soundEngine: sound }));

import RailAttentionBell from './RailAttentionBell';

const mk = (sessionId: string, over: Partial<Session> = {}): Session =>
  ({ sessionId, status: 'working', title: `Title ${sessionId}`, projectName: 'proj', lastActivityAt: 1, ...over }) as Session;

function renderBell(path = '/queue') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<><p>LIVE</p><RailAttentionBell /></>} />
        <Route path="*" element={<RailAttentionBell />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }));
  useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
  useRoomStore.setState({ rooms: [] });
  useAlertConfigStore.setState({ config: DEFAULT_ALERT_CONFIG });
  useAttentionStore.setState({ alerts: [], hidden: new Set(), seenAt: new Map(), hint: null });
  sound.play.mockClear();
  sound.playLoud.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('RailAttentionBell', () => {
  it('counts what waits on you, as the header bell does', () => {
    renderBell();
    expect(screen.getByRole('button', { name: 'Nothing waiting on you' })).toBeInTheDocument();
    act(() => useSessionStore.setState({
      sessions: new Map([['s1', mk('s1', { status: 'approval' })], ['s2', mk('s2', { status: 'input' })], ['s3', mk('s3')]]),
    }));
    const bell = screen.getByRole('button', { name: '2 waiting on you' });
    expect(bell.textContent).toContain('2');
  });

  it('opens the list, and Open goes to that session on LIVE', () => {
    useSessionStore.setState({ sessions: new Map([['s1', mk('s1', { status: 'approval' })]]) });
    renderBell();
    fireEvent.click(screen.getByRole('button', { name: '1 waiting on you' }));
    const list = screen.getByRole('dialog');
    fireEvent.click(within(list).getByRole('button', { name: 'Open Title s1' }));
    expect(useSessionStore.getState().selectedSessionId).toBe('s1');
    expect(screen.getByText('LIVE')).toBeInTheDocument();
  });

  it('never sounds or shows a hint of its own when a new wait comes', () => {
    renderBell();
    act(() => useSessionStore.setState({ sessions: new Map([['s1', mk('s1', { status: 'approval' })]]) }));
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(sound.play).not.toHaveBeenCalled();
    expect(sound.playLoud).not.toHaveBeenCalled();
    expect(useAttentionStore.getState().hint).toBeNull();
  });

  it('renders nothing outside the app’s router', () => {
    const { container } = render(<RailAttentionBell />);
    expect(container.textContent).toBe('');
  });
});
