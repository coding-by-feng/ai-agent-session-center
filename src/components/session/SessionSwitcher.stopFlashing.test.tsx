// SessionSwitcher.stopFlashing.test.tsx — ✓✓ beside the search box (Dec 30 2026): one press takes the glow off every
// card, a finished turn's ✓ goes with it, and a session that still waits keeps its badge.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import SessionSwitcher from './SessionSwitcher';
import type { Session } from '@/types';
import { useAttentionStore } from '@/stores/attentionStore';
import { useCardEffectStore } from '@/stores/cardEffectStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';

vi.mock('./DiskChip', () => ({ default: () => null }));
vi.mock('@/hooks/useKnownProjects', () => ({ useKnownProjects: () => [] }));

const make = (sessionId: string, status: string): Session => ({
  sessionId, title: sessionId, projectName: 'p', projectPath: '/p', status, startedAt: 1, lastActivityAt: 1,
}) as Session;
const room = (over: Partial<Room>): Room => ({ id: 'r', name: 'R', sessionIds: [], collapsed: false, createdAt: 0, ...over }) as Room;

let rerender: (ui: React.ReactElement) => void;
function show(list: Session[]) {
  const sessions = new Map(list.map((s) => [s.sessionId, s]));
  act(() => useSessionStore.setState({ sessions }));
  const ui = <SessionSwitcher currentSession={list[0]} sessions={sessions} onSwitch={vi.fn()} />;
  if (rerender) rerender(ui);
  else ({ rerender } = render(ui));
}
const glowing = () => [...document.querySelectorAll('[data-alerting="true"]')].map((el) => el.getAttribute('data-session-card'));

beforeEach(() => {
  rerender = undefined as never;
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  useAttentionStore.setState({ records: [] });
  useCardEffectStore.setState({ on: true, stopped: new Map(), shaking: new Set(), robot: null });
  useRoomStore.setState({ rooms: [] });
  useUiStore.setState({ sessionSortMode: 'activity', navPosition: 'left', maximized: false, navRailCollapsed: false, selectedRoomIds: new Set(), cardDisplayMode: 'list' });
});
afterEach(() => vi.unstubAllGlobals());

describe('SessionSwitcher — stop flashing', () => {
  it('is there only while something flashes, and quiets it all in one press', () => {
    show([make('cur', 'idle'), make('a', 'working'), make('b', 'working')]);
    expect(screen.queryByTestId('stop-flashing')).toBeNull();
    show([make('cur', 'idle'), make('a', 'waiting'), make('b', 'approval')]);
    expect(new Set(glowing())).toEqual(new Set(['a', 'b']));
    fireEvent.click(screen.getByRole('button', { name: 'Stop 2 flashing sessions' }));
    expect(glowing()).toEqual([]);
    expect(screen.queryByTestId('stop-flashing')).toBeNull();
    // The one that waits still says so; the finished one no longer asks to be looked at.
    expect(document.querySelector('[data-session-card="b"] [class*="sessionTabStatusBadge"]')?.getAttribute('aria-label')).toMatch(/approval/i);
    expect(document.querySelector('[aria-label="Completed — ready for review"]')).toBeNull();
    // Its next moment flashes again.
    show([make('cur', 'idle'), make('a', 'waiting'), make('b', 'working')]);
    show([make('cur', 'idle'), make('a', 'waiting'), make('b', 'approval')]);
    expect(new Set(glowing())).toEqual(new Set(['b']));
    expect(screen.getByRole('button', { name: 'Stop 1 flashing session' })).toBeTruthy();
  });

  it('the cards follow a request that replaces another under the same status, in the Rooms view', () => {
    useUiStore.setState({ sessionSortMode: 'room' });
    useRoomStore.setState({ rooms: [room({ sessionIds: ['cur', 'b'] })] });
    const asks = (raisedAt: number) => ({ ...make('b', 'approval'), pendingRequest: { kind: 'permission', tool: 'Bash', raisedAt } }) as unknown as Session;
    show([make('cur', 'idle'), asks(100)]);
    show([make('cur', 'idle'), asks(200)]);
    fireEvent.click(screen.getByTestId('stop-flashing'));
    expect(glowing()).toEqual([]);
    expect(screen.getByRole('status').textContent).toBe('Stopped 1 flashing session');
    show([make('cur', 'idle'), asks(300)]);
    expect(new Set(glowing())).toEqual(new Set(['b']));
    expect(screen.getByTestId('stop-flashing')).toBeTruthy();
  });

  it('counts a session in a folded room, never the open one, and none while card effects are off', () => {
    useUiStore.setState({ sessionSortMode: 'room' });
    useRoomStore.setState({ rooms: [room({ sessionIds: ['b'], collapsed: true })] });
    show([make('cur', 'approval'), make('b', 'approval')]);
    expect(screen.getByRole('button', { name: 'Stop 1 flashing session' })).toBeTruthy();
    act(() => useCardEffectStore.setState({ on: false }));
    expect(screen.queryByTestId('stop-flashing')).toBeNull();
  });
});
