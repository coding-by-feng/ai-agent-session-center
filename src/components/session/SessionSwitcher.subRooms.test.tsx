// Dec 14 2026: sub-rooms in the strip — drawn after their parent, no reorder of their own, folded with the parent.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import SessionSwitcher from './SessionSwitcher';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';

vi.mock('./DiskChip', () => ({ default: () => null }));
vi.mock('@/hooks/useKnownProjects', () => ({ useKnownProjects: () => [] }));

const session = (id: string) => ({
  sessionId: id, title: `T ${id}`, projectName: id, projectPath: `/w/${id}`,
  status: 'idle', cliSource: 'claude', startedAt: Date.now(), lastActivityAt: Date.now(),
}) as Session;
const all = new Map(['a', 'b'].map((id) => [id, session(id)]));
const strip = () => <SessionSwitcher currentSession={all.get('a')!} sessions={all} onSwitch={vi.fn()} onClose={vi.fn()} />;

const seedRooms = (parentCollapsed: boolean) => useRoomStore.setState({
  rooms: [
    { id: 'p', name: 'Exmouth', sessionIds: ['a'], collapsed: parentCollapsed, createdAt: 0, roomIndex: 0 },
    { id: 'c', name: 'Payments', sessionIds: ['b'], collapsed: false, createdAt: 0, parentId: 'p' },
  ],
});

beforeEach(() => {
  useCentralFeatureStore.setState({ on: true });
  useSessionStore.setState({ sessions: all } as never);
  useUiStore.setState({
    activeModal: null, sessionSortMode: 'room', navPosition: 'top', maximized: false,
    navRailCollapsed: false, selectedRoomIds: new Set(), cardDisplayMode: 'detailed',
  } as never);
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useRoomStore.setState({ rooms: [] });
});

describe('sub-rooms in the session strip', () => {
  it('draws the sub-room frame after its parent, without reorder buttons of its own', () => {
    seedRooms(false);
    render(strip());
    const groups = screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'));
    expect(groups.indexOf('Room Exmouth')).toBeGreaterThanOrEqual(0);
    expect(groups.indexOf('Sub-room Payments')).toBe(groups.indexOf('Room Exmouth') + 1);
    expect(screen.queryByRole('button', { name: 'Move room Payments up' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Collapse room Payments' })).toBeInTheDocument();
    // The parent's kill reaches its sub-room's session too.
    expect(screen.getByRole('button', { name: 'Kill all 2 sessions in room Exmouth' })).toBeInTheDocument();
  });

  it('folds the sub-room away with its parent, and the parent counts both', () => {
    seedRooms(true);
    render(strip());
    expect(screen.queryByRole('group', { name: 'Sub-room Payments' })).toBeNull();
    const parent = screen.getByRole('group', { name: 'Room Exmouth' });
    expect(parent.textContent).toContain('2');
  });
});
