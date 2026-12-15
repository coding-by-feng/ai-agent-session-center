// Dec 14 2026: sub-rooms in the strip — drawn after their parent, no reorder of their own, folded with the parent.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import SessionSwitcher from './SessionSwitcher';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { getClientId } from '@/lib/deviceIdentity';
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

describe('an empty sub-room and dropping a session (Dec 15 2026)', () => {
  const roomsWithEmpty = (parentCollapsed = false) => useRoomStore.setState({
    rooms: [
      { id: 'p', name: 'Exmouth', sessionIds: ['a', 'b'], collapsed: parentCollapsed, createdAt: 0, roomIndex: 0 },
      { id: 'c', name: 'Payments', sessionIds: [], collapsed: false, createdAt: 0, parentId: 'p' },
    ],
  });
  const idsOf = (roomId: string) => useRoomStore.getState().rooms.find((r) => r.id === roomId)?.sessionIds;
  const transfer = () => {
    const data = new Map<string, string>();
    return {
      get types() { return [...data.keys()]; },
      setData: (k: string, v: string) => void data.set(k, v),
      getData: (k: string) => data.get(k) ?? '',
      effectAllowed: '', dropEffect: '',
    };
  };
  beforeEach(() => {
    usePresenceStore.setState({ received: true, workspaceWriter: getClientId() } as never);
  });

  it('shows the empty sub-room as a row, and its button files the open session there', () => {
    roomsWithEmpty();
    render(strip());
    expect(screen.getByRole('group', { name: 'Sub-room Payments, empty' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Move this session to Payments' }));
    expect(idsOf('c')).toEqual(['a']);
    expect(idsOf('p')).toEqual(['b']);
  });

  it('folds away with its parent', () => {
    roomsWithEmpty(true);
    render(strip());
    expect(screen.queryByRole('group', { name: 'Sub-room Payments, empty' })).toBeNull();
  });

  it('a card dropped on the row moves there, and on the parent’s frame moves back', () => {
    roomsWithEmpty();
    render(strip());
    const dt = transfer();
    const card = screen.getAllByText('T b').map((el) => el.closest('button')).find(Boolean)!;
    fireEvent.dragStart(card, { dataTransfer: dt });
    const row = screen.getByRole('group', { name: 'Sub-room Payments, empty' });
    fireEvent.dragOver(row, { dataTransfer: dt });
    expect(row).toHaveAttribute('data-drop-over', 'true');
    fireEvent.drop(row, { dataTransfer: dt });
    expect(idsOf('c')).toEqual(['b']);
    fireEvent.drop(screen.getByRole('group', { name: 'Room Exmouth' }), { dataTransfer: dt });
    expect(idsOf('c')).toEqual([]);
    expect(idsOf('p')).toEqual(['a', 'b']);
  });

  it('a PINNED card that reorders by pointer is no native drag, which would cancel that gesture', () => {
    const pinned = new Map([...all].map(([id, s], i) => [id, { ...s, pinned: true, pinOrder: i } as Session]));
    useSessionStore.setState({ sessions: pinned } as never);
    useUiStore.setState({ navPosition: 'left', pinnedRoomHidden: false } as never);
    roomsWithEmpty();
    const { container } = render(<SessionSwitcher currentSession={pinned.get('a')!} sessions={pinned} onSwitch={vi.fn()} onClose={vi.fn()} />);
    const slots = [...container.querySelectorAll('[data-pinned-slot] button[data-status]')];
    expect(slots).toHaveLength(2);
    slots.forEach((el) => expect(el).toHaveAttribute('draggable', 'false'));
    const inRoom = screen.getByRole('group', { name: 'Room Exmouth' }).querySelector('button[data-status]');
    expect(inRoom).toHaveAttribute('draggable', 'true');
  });

  it('ignores a drop that is not a session card', () => {
    roomsWithEmpty();
    render(strip());
    const dt = transfer();
    dt.setData('text/plain', 'b');
    fireEvent.drop(screen.getByRole('group', { name: 'Sub-room Payments, empty' }), { dataTransfer: dt });
    expect(idsOf('c')).toEqual([]);
  });
});
