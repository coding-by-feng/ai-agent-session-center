import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import SceneOverlay from './SceneOverlay';
import { useSettingsStore } from '@/stores/settingsStore';
import { useRoomStore } from '@/stores/roomStore';
import { getClientId } from '@/lib/deviceIdentity';
import { usePresenceStore } from '@/stores/presenceStore';
import { useOfficeViewStore } from '@/stores/officeViewStore';

vi.mock('@/lib/soundEngine', () => ({ soundEngine: { unlock: vi.fn() } }));

// AASC-11: the HUD moved from inline styles (hover painted from JS, no focus or
// pressed state) to a CSS module; its toggles say their state to assistive tech.
describe('SceneOverlay — the LIVE HUD', () => {
  beforeEach(() => {
    useSettingsStore.setState({ scene3dEnabled: false } as never);
    useSettingsStore.getState().updateSoundSettings({ enabled: true });
    useRoomStore.setState({ rooms: [{ id: 'r1', name: 'AASC', sessionIds: [], collapsed: false, createdAt: 1, roomIndex: 0 }] });
  });

  it('shows the unit count under its caption', () => {
    render(<SceneOverlay sessionCount={21} />);
    expect(screen.getByText('Units Online')).toBeInTheDocument();
    expect(screen.getByText('21')).toBeInTheDocument();
  });

  it('sound and 3D are toggles with a fixed name that say whether they are on', () => {
    render(<SceneOverlay sessionCount={1} />);
    const sound = screen.getByRole('button', { name: 'Sound' });
    expect(sound).toHaveAttribute('aria-pressed', 'true');
    expect(sound).toHaveTextContent('Sound On');
    fireEvent.click(sound);
    expect(screen.getByRole('button', { name: 'Sound' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Sound' })).toHaveTextContent('Muted');
    expect(screen.getByRole('button', { name: '3D scene' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('offers no switch between 3D looks: the styles have their own menu', () => {
    useSettingsStore.setState({ scene3dEnabled: true } as never);
    render(<SceneOverlay sessionCount={1} />);
    expect(screen.queryByRole('button', { name: /3D look/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/^(Cyberdrome|Diorama)$/i)).not.toBeInTheDocument();
  });

  it('carries no inline colours: every state lives in the stylesheet', () => {
    const { container } = render(<SceneOverlay sessionCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: /Rooms \(1\)/ }));
    for (const el of container.querySelectorAll<HTMLElement>('button, input')) {
      expect(el.getAttribute('style') ?? '').not.toMatch(/color|background|border/);
    }
  });

  it('the rooms toggle says whether the list is open', () => {
    render(<SceneOverlay sessionCount={1} />);
    const toggle = screen.getByRole('button', { name: /Rooms \(1\)/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('a room is a real button that flies the camera there, reachable from the keyboard', () => {
    const send = vi.fn();
    useSettingsStore.setState({ scene3dEnabled: true } as never);
    useOfficeViewStore.setState({ send });
    render(<SceneOverlay sessionCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: /Rooms \(1\)/ }));
    const room = screen.getByRole('button', { name: 'Show room AASC' });
    fireEvent.click(room);
    expect(send.mock.calls).toEqual([[{ type: 'room', roomId: 'r1' }]]);
    fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
    expect(send).toHaveBeenLastCalledWith({ type: 'home' });
    const row = room.parentElement as HTMLElement;
    expect(within(row).getByRole('button', { name: 'Rename room AASC' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Delete room AASC' })).toBeInTheDocument();
  });

  describe('what a room is for (Dec 30 2026)', () => {
    const open = (scene3dEnabled: boolean) => {
      useSettingsStore.setState({ scene3dEnabled } as never);
      usePresenceStore.setState({ received: true, workspaceWriter: getClientId() } as never);
      render(<SceneOverlay sessionCount={1} />);
      fireEvent.click(screen.getByRole('button', { name: /^Rooms/ }));
    };

    it('makes a new room for a purpose, or a plain one', () => {
      open(true);
      fireEvent.click(screen.getByRole('button', { name: '+ New Room' }));
      fireEvent.click(screen.getByRole('button', { name: 'Testing' }));
      expect(useRoomStore.getState().rooms.at(-1)).toMatchObject({ name: 'Testing', purpose: 'testing' });
      expect(screen.queryByRole('group', { name: 'What it is for' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '+ New Room' }));
      fireEvent.click(screen.getByRole('button', { name: 'Plain' }));
      expect(useRoomStore.getState().rooms.at(-1)?.name).toBe('Room 3');
    });

    it('changes it later, and says which one it has', () => {
      open(true);
      fireEvent.click(screen.getByRole('button', { name: 'What room AASC is for' }));
      expect(screen.getByRole('button', { name: 'Plain' })).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      expect(useRoomStore.getState().rooms[0].purpose).toBe('review');
      expect(screen.getByRole('button', { name: 'What room AASC is for' })).toHaveTextContent('👀');
    });

    it('is not offered with 3D off: + New Room makes one at once', () => {
      open(false);
      expect(screen.queryByRole('button', { name: 'What room AASC is for' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '+ New Room' }));
      expect(useRoomStore.getState().rooms).toHaveLength(2);
    });
  });

  it('with 3D off there is no Overview and a room is only named, but can still be renamed and deleted', () => {
    render(<SceneOverlay sessionCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: /Rooms \(1\)/ }));
    expect(screen.getByText('AASC')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show room AASC' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Overview' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Rename room AASC' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete room AASC' })).toBeInTheDocument();
  });

  it('lists the rooms as the session list does: by list order, sub-rooms under their room', () => {
    const room = (id: string, roomIndex: number, listOrder: number, parentId?: string) => ({ id, name: id, sessionIds: [], collapsed: false, createdAt: 1, roomIndex, listOrder, ...(parentId ? { parentId } : {}) });
    useRoomStore.setState({ rooms: [room('First', 0, 2), room('Second', 1, 0), room('Part', 2, 3, 'Second')] });
    render(<SceneOverlay sessionCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: /Rooms \(3\)/ }));
    expect(screen.getAllByRole('button', { name: /^Rename room/ }).map((b) => b.getAttribute('aria-label')?.slice(12))).toEqual(['Second', 'Part', 'First']);
  });

  it('a sub-room shows the room it stands in', () => {
    const send = vi.fn();
    useSettingsStore.setState({ scene3dEnabled: true } as never);
    useOfficeViewStore.setState({ send });
    useRoomStore.setState({ rooms: [
      { id: 'r1', name: 'AASC', sessionIds: [], collapsed: false, createdAt: 1, roomIndex: 0 },
      { id: 'r2', name: 'Site', sessionIds: [], collapsed: false, createdAt: 2, roomIndex: 1, parentId: 'r1' },
    ] });
    render(<SceneOverlay sessionCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: /Rooms \(2\)/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Show room Site' }));
    expect(send).toHaveBeenCalledWith({ type: 'room', roomId: 'r1' });
  });

  // Dec 5 2026: each room is one line (the count is a number beside the name, its
  // words in the name), and the rows scroll between Overview and + New Room.
  it('a room is one line: the count is a number, read out as sessions, and the rows scroll between Overview and + New Room', async () => {
    useSettingsStore.setState({ scene3dEnabled: true } as never);
    const { useSessionStore } = await import('@/stores/sessionStore');
    useSessionStore.setState({ sessions: new Map([
      ['s1', { sessionId: 's1', status: 'working' }],
      ['s2', { sessionId: 's2', status: 'idle' }],
      ['s3', { sessionId: 's3', status: 'ended' }],
    ]) } as never);
    useRoomStore.setState({ rooms: [
      { id: 'r1', name: 'AASC', sessionIds: ['s1', 's2', 's3'], collapsed: false, createdAt: 1, roomIndex: 0 },
      { id: 'r2', name: 'Thesis', sessionIds: [], collapsed: false, createdAt: 2, roomIndex: 1 },
    ] });
    render(<SceneOverlay sessionCount={2} />);
    fireEvent.click(screen.getByRole('button', { name: /Rooms \(2\)/ }));

    const aasc = screen.getByRole('button', { name: 'Show room AASC (2 sessions)' });
    expect(aasc).toHaveTextContent(/^AASC2$/);
    expect(screen.getByRole('button', { name: 'Show room Thesis' })).toHaveTextContent(/^Thesis$/);

    const scroll = screen.getByTestId('room-scroll');
    expect(within(scroll).getAllByRole('button', { name: /^Show room/ })).toHaveLength(2);
    expect(within(scroll).queryByRole('button', { name: 'Overview' })).toBeNull();
    expect(within(scroll).queryByRole('button', { name: /New Room/ })).toBeNull();
  });
});

// Review of AASC-11: with the rooms list open the HUD grows up to 100vh - 80px,
// past the board's fixed 232px bottom gutter, and covered the last row's right card.
describe('SceneOverlay — the board keeps clear of its real height', () => {
  it('publishes its footprint as --hud-clear-bottom on its parent, and takes it back on unmount', () => {
    let notify: (() => void) | null = null;
    class FakeRO { constructor(cb: () => void) { notify = cb; } observe() {} disconnect() {} }
    vi.stubGlobal('ResizeObserver', FakeRO);
    try {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const { container, unmount } = render(<SceneOverlay sessionCount={1} />, { container: host });
      const panel = container.querySelector<HTMLElement>('[class*="panel"]')!;
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue({ height: 400 } as DOMRect);
      notify!();
      // 400 tall + 16 from the bottom edge + a 16px gap.
      expect(host.style.getPropertyValue('--hud-clear-bottom')).toBe('432px');
      unmount();
      expect(host.style.getPropertyValue('--hud-clear-bottom')).toBe('');
      host.remove();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
