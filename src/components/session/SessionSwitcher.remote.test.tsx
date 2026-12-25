// Nov 29 2026: other computers' shared sessions in the strip, and the View menu's Computer filter.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import SessionSwitcher from './SessionSwitcher';
import type { Session } from '@/types';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';
import { useComputerFilterStore, useRemoteChecksStore } from '@/stores/remoteChecksStore';
import { COMPUTER_FILTER_KEY } from '@/lib/remoteStrip';
import type { RemoteComputer, RemoteComputerCheck } from '@/types/electron';

const { KNOWN_PROJECTS } = vi.hoisted(() => ({ KNOWN_PROJECTS: [] as string[] }));
vi.mock('./DiskChip', () => ({ default: () => null }));
vi.mock('@/hooks/useKnownProjects', () => ({ useKnownProjects: () => KNOWN_PROJECTS }));

const local = {
  sessionId: 's1', title: 'Local work', projectName: 'agent-manager', projectPath: '/p',
  status: 'working', cliSource: 'claude', startedAt: Date.now(), lastActivityAt: Date.now(),
} as Session;
const STUDIO = { id: 'studio', name: 'Studio', status: 'active' } as RemoteComputer;
const CHECK: RemoteComputerCheck = {
  state: 'online', via: 'lan', sharedSessions: 1, needsYou: 0, message: null,
  sessions: [{ id: 'r1', title: 'Remote build', status: 'working', agent: 'codex', lastActivityAt: Date.now() }],
};

const remotes = {
  list: vi.fn(async () => [STUDIO]),
  check: vi.fn(async () => ({ ok: true as const, data: CHECK })),
  open: vi.fn(async () => ({ ok: true as const, data: null })),
};

const renderStrip = () =>
  render(<SessionSwitcher currentSession={local} sessions={new Map([[local.sessionId, local]])} onSwitch={vi.fn()} onClose={vi.fn()} />);
const viewTrigger = () => screen.getByRole('button', { name: /^View:/ });
const viewMenu = () => screen.getByRole('menu', { name: 'View' });
// Another computer's cards are the same card (Dec 25 2026), told apart by their test id.
const localCards = (c: HTMLElement) => c.querySelectorAll('[class*="sessionTabCard"]:not([data-testid^="remote-"])');

beforeEach(() => {
  useCentralFeatureStore.setState({ on: true });
  useSessionStore.setState({ sessions: new Map() } as never);
  useRoomStore.setState({ rooms: [] });
  useUiStore.setState({
    activeModal: null, sessionSortMode: 'room', navPosition: 'top', maximized: false,
    navRailCollapsed: false, selectedRoomIds: new Set(), cardDisplayMode: 'detailed',
  } as never);
  useRemoteChecksStore.setState({ checks: {} });
  useComputerFilterStore.setState({ filter: 'all' });
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  vi.unstubAllGlobals();
});

describe('other computers in the session strip', () => {
  it('lists a computer\'s shared sessions after this computer\'s own', async () => {
    (window as unknown as { electronAPI: unknown }).electronAPI = { remotes };
    const { container } = renderStrip();
    const frame = await screen.findByTestId('remote-frame-studio');
    expect(within(frame).getByText('Remote build')).toBeInTheDocument();
    expect(localCards(container).length).toBeGreaterThan(0);
    // Active now lists their running work too. Local rooms remain local.
    expect(screen.getByTestId('remote-recent-r1')).toHaveTextContent('Studio');
    expect(useRoomStore.getState().rooms.flatMap((r) => r.sessionIds)).not.toContain('r1');
  });

  it('filters by computer from the View menu, and remembers it', async () => {
    (window as unknown as { electronAPI: unknown }).electronAPI = { remotes };
    const { container } = renderStrip();
    await screen.findByTestId('remote-frame-studio');
    fireEvent.click(viewTrigger());
    const group = within(viewMenu()).getByRole('group', { name: 'Computers shown' });
    fireEvent.click(within(group).getByRole('menuitemradio', { name: 'Studio' }));
    expect(localCards(container)).toHaveLength(0);
    expect(screen.getByTestId('remote-frame-studio')).toBeInTheDocument();
    expect(localStorage.getItem(COMPUTER_FILTER_KEY)).toBe('computer:studio');
    expect(viewTrigger()).toHaveAccessibleName(/Studio only/);

    if (!screen.queryByRole('menu', { name: 'View' })) fireEvent.click(viewTrigger());
    fireEvent.click(within(viewMenu()).getByRole('menuitemradio', { name: 'This computer' }));
    expect(screen.queryByTestId('remote-frame-studio')).toBeNull();
    expect(localCards(container).length).toBeGreaterThan(0);
  });

  it('offers no Computer filter where there are no other computers', async () => {
    renderStrip();
    fireEvent.click(viewTrigger());
    expect(within(viewMenu()).queryByRole('group', { name: 'Computers shown' })).toBeNull();
  });

  it('asks nothing while the list is hidden (maximized)', async () => {
    useUiStore.setState({ maximized: true } as never);
    (window as unknown as { electronAPI: unknown }).electronAPI = { remotes };
    renderStrip();
    await waitFor(() => expect(remotes.list).not.toHaveBeenCalled());
    expect(remotes.check).not.toHaveBeenCalled();
  });
});
