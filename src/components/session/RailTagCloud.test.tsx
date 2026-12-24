// RailTagCloud (Dec 24 2026): the rail's room and project chips. A room chip and the View menu's room checkbox are one
// filter (uiStore.selectedRoomIds); a project chip drives uiStore.selectedProjectKeys; ✕ clears both; each row folds
// to two lines behind "+N".
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import RailTagCloud from './RailTagCloud';
import SessionViewMenu from './SessionViewMenu';
import { useUiStore } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import type { Session } from '@/types';

const session = (id: string, projectPath: string) => ({
  sessionId: id, title: id, projectPath, status: 'idle', startedAt: 1, lastActivityAt: 1,
}) as Session;

const sessions = [
  session('a', '/w/agent-manager'), session('b', '/w/agent-manager'), session('c', '/w/site'), session('d', '/w/xclaude'),
];

function Harness() {
  const selectedRoomIds = useUiStore((s) => s.selectedRoomIds);
  const selectedProjectKeys = useUiStore((s) => s.selectedProjectKeys);
  const toggleRoomFilter = useUiStore((s) => s.toggleRoomFilter);
  const clearRoomFilter = useUiStore((s) => s.clearRoomFilter);
  const rooms = useRoomStore((s) => s.rooms);
  return (
    <>
      <SessionViewMenu
        mode="room" onModeChange={vi.fn()} rooms={rooms} selectedRoomIds={selectedRoomIds}
        selectedProjectCount={selectedProjectKeys.size}
        onToggleRoom={toggleRoomFilter} onClearRooms={clearRoomFilter} cardMode="chips" onCardModeChange={vi.fn()}
        navPosition="left" onToggleNavPosition={vi.fn()} maximized={false} onToggleMaximized={vi.fn()}
      />
      <RailTagCloud sessions={sessions} />
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  useUiStore.setState({
    selectedRoomIds: new Set(), selectedProjectKeys: new Set(), projectOrder: [], railTagsOpen: { rooms: false, projects: false },
  } as never);
  useRoomStore.setState({
    rooms: [
      { id: 'r1', name: 'XCLAUDE', sessionIds: ['d', 'a'], collapsed: false, createdAt: 0, roomIndex: 0 },
      { id: 'r2', name: 'Ops', sessionIds: ['b'], collapsed: false, createdAt: 0, roomIndex: 1 },
    ],
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useRoomStore.setState({ rooms: [] });
});

describe('RailTagCloud', () => {
  it('draws a chip per room and per project, with counts, unpressed', () => {
    render(<RailTagCloud sessions={sessions} />);
    const roomsRow = screen.getByRole('group', { name: 'Rooms' });
    expect(within(roomsRow).getAllByRole('button').map((b) => b.textContent)).toEqual(['XCLAUDE2', 'Ops1']);
    const projectsRow = screen.getByRole('group', { name: 'Projects' });
    expect(within(projectsRow).getAllByRole('button').map((b) => b.textContent)).toEqual(['agent-manager2', 'site1', 'xclaude1']);
    expect(screen.getByRole('button', { name: /XCLAUDE/ })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(/filtering:/)).toBeNull();
  });

  it('a room chip and the View menu share the room filter', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /^XCLAUDE/ }));
    expect([...useUiStore.getState().selectedRoomIds]).toEqual(['r1']);
    expect(screen.getByRole('button', { name: /^XCLAUDE/ })).toHaveAttribute('aria-pressed', 'true');
    // The View menu's checkbox for the same room is ticked.
    fireEvent.click(screen.getByRole('button', { name: /^View/ }));
    expect(screen.getByRole('menuitemcheckbox', { name: /XCLAUDE/ })).toHaveAttribute('aria-checked', 'true');
    // Unticking it in the menu turns the chip off.
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /XCLAUDE/ }));
    expect(useUiStore.getState().selectedRoomIds.size).toBe(0);
    expect(screen.getByRole('button', { name: /^XCLAUDE/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('the View menu summary counts a project filter', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /^site/ }));
    expect(screen.getByRole('button', { name: /^View/ }).getAttribute('aria-label')).toMatch(/1 project shown/);
  });

  it('a project chip toggles the project filter', () => {
    render(<RailTagCloud sessions={sessions} />);
    fireEvent.click(screen.getByRole('button', { name: /^agent-manager/ }));
    expect([...useUiStore.getState().selectedProjectKeys]).toEqual(['localhost|/w/agent-manager']);
    fireEvent.click(screen.getByRole('button', { name: /^agent-manager/ }));
    expect(useUiStore.getState().selectedProjectKeys.size).toBe(0);
  });

  it('names what is on in one line, and its ✕ clears rooms and projects', () => {
    render(<RailTagCloud sessions={sessions} />);
    fireEvent.click(screen.getByRole('button', { name: /^XCLAUDE/ }));
    fireEvent.click(screen.getByRole('button', { name: /^agent-manager/ }));
    expect(screen.getByText(/filtering:/).textContent).toContain('XCLAUDE, agent-manager');
    fireEvent.click(screen.getByRole('button', { name: 'Clear room and project filters' }));
    expect(useUiStore.getState().selectedRoomIds.size).toBe(0);
    expect(useUiStore.getState().selectedProjectKeys.size).toBe(0);
    expect(screen.queryByText(/filtering:/)).toBeNull();
  });

  it('hides with no rooms and one project, and hides an empty row', () => {
    useRoomStore.setState({ rooms: [] });
    const { container, rerender } = render(<RailTagCloud sessions={[session('a', '/w/one')]} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<RailTagCloud sessions={sessions} />);
    expect(screen.queryByRole('group', { name: 'Rooms' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Projects' })).toBeInTheDocument();
  });

  it('folds a row past two lines into "+N", which opens the rest and remembers it', () => {
    const many = Array.from({ length: 6 }, (_, i) => session(`s${i}`, `/w/p${i}`));
    useRoomStore.setState({ rooms: [] });
    // Laid out as 200px rows of 90px chips: two per line.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.dataset.railTagsRow !== undefined ? 200 : this.dataset.railTag !== undefined ? 90 : 0;
      return { width, height: 24, top: 0, left: 0, right: width, bottom: 24, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    render(<RailTagCloud sessions={many} />);
    const row = screen.getByRole('group', { name: 'Projects' });
    expect(within(row).getAllByRole('button', { pressed: false })).toHaveLength(3);
    const more = screen.getByRole('button', { name: 'Show 3 more projects' });
    expect(more.textContent).toBe('+3');
    fireEvent.click(more);
    expect(within(row).getAllByRole('button', { pressed: false })).toHaveLength(6);
    expect(useUiStore.getState().railTagsOpen.projects).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer projects' }));
    expect(within(row).getAllByRole('button', { pressed: false })).toHaveLength(3);
  });

  it('keeps a chosen chip that folded away named in the filter line', () => {
    const many = Array.from({ length: 6 }, (_, i) => session(`s${i}`, `/w/p${i}`));
    useRoomStore.setState({ rooms: [] });
    useUiStore.setState({ selectedProjectKeys: new Set(['localhost|/w/p5']) } as never);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.dataset.railTagsRow !== undefined ? 200 : this.dataset.railTag !== undefined ? 90 : 0;
      return { width, height: 24, top: 0, left: 0, right: width, bottom: 24, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
    render(<RailTagCloud sessions={many} />);
    expect(screen.getByText(/filtering:/).textContent).toContain('p5');
  });
});
