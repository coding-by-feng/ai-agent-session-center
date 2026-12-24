// SessionSwitcher.railTags.test.tsx — the rail tag cloud in the session rail (Dec 24 2026): placed right under the
// search box, left rail only, its project chips filter the list, and the no-match line names the active filter.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

import SessionSwitcher from './SessionSwitcher';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';

vi.mock('@/hooks/useKnownProjects', () => ({ useKnownProjects: () => [] }));
vi.mock('./DiskChip', () => ({ default: () => null }));

const makeSession = (over: Partial<Session>): Session => ({
  sessionId: 's', title: 'Session', projectName: 'agent-manager', projectPath: '/Users/me/agent-manager',
  status: 'idle', startedAt: Date.now(), lastActivityAt: Date.now(), ...over,
} as Session);
const room = (over: Partial<Room>): Room => ({ id: 'r', name: 'Room', sessionIds: [], collapsed: false, createdAt: 0, ...over });

const current = makeSession({ sessionId: 'cur', title: 'Current work' });
const alpha = makeSession({ sessionId: 'a', title: 'Alpha fixes' });
const beta = makeSession({ sessionId: 'b', title: 'Beta docs', projectPath: '/w/website' });

function renderStrip() {
  const all = [current, alpha, beta];
  return render(
    <SessionSwitcher currentSession={current} sessions={new Map(all.map((s) => [s.sessionId, s]))} onSwitch={vi.fn()} />,
  );
}
const strip = () => document.querySelector('[class*="sessionTabStrip"]') as HTMLElement;
const listed = (title: string) => within(strip()).queryAllByRole('button').some((b) => (b.textContent ?? '').includes(title));

beforeEach(() => {
  try { localStorage.clear(); } catch { /* ignore */ }
  useCentralFeatureStore.setState({ on: true });
  useSessionStore.setState({ sessions: new Map() } as never);
  useUiStore.setState({
    activeModal: null, sessionSortMode: 'room', navPosition: 'left', maximized: false, navRailCollapsed: false,
    selectedRoomIds: new Set(), selectedProjectKeys: new Set(), railTagsOpen: { rooms: false, projects: false },
  } as never);
  useRoomStore.setState({ rooms: [room({ id: 'r1', name: 'XCLAUDE', sessionIds: ['cur', 'a', 'b'], listOrder: 0 })] });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
});
afterEach(() => {
  useRoomStore.setState({ rooms: [] });
  useUiStore.setState({ navPosition: 'top', selectedProjectKeys: new Set() } as never);
  vi.unstubAllGlobals();
});

describe('SessionSwitcher — rail tag cloud', () => {
  it('sits right after the search box in the left rail', () => {
    renderStrip();
    const search = screen.getByRole('search');
    const rooms = screen.getByRole('group', { name: 'Rooms' });
    expect(search.compareDocumentPosition(rooms) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(rooms).getByRole('button', { name: 'XCLAUDE, 3 sessions' })).toBeInTheDocument();
  });

  it('is not drawn in the top bar', () => {
    useUiStore.setState({ navPosition: 'top' });
    renderStrip();
    expect(screen.queryByRole('group', { name: 'Rooms' })).toBeNull();
  });

  it('a project chip narrows the list', () => {
    renderStrip();
    expect(listed('Alpha fixes')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /^website/ }));
    expect(listed('Beta docs')).toBe(true);
    expect(listed('Alpha fixes')).toBe(false);
  });

  it('the no-match line names the chips that are on', () => {
    useUiStore.setState({ selectedRoomIds: new Set(['r1']), selectedProjectKeys: new Set(['localhost|/Users/me/agent-manager']) } as never);
    renderStrip();
    fireEvent.change(screen.getByRole('textbox', { name: /search sessions/i }), { target: { value: 'zzz' } });
    expect(screen.getByText(/No session matches “zzz”/).textContent).toBe('No session matches “zzz” in XCLAUDE, agent-manager.');
  });
});
