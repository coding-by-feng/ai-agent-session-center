// RemoteSessionList.test.tsx — Dec 25 2026: another computer's sessions in the frames this computer's own list has.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';

const { act, show, detail } = vi.hoisted(() => ({ act: vi.fn(async () => true), show: vi.fn(), detail: vi.fn() }));
vi.mock('./runRemoteAct', () => ({ runRemoteAct: act }));
vi.mock('./showRemoteSession', () => ({ showRemoteSession: show }));
vi.mock('@/lib/computersApi', async (original) => ({ ...(await original<object>()), loadComputerSession: detail }));

import RemoteSessionList from './RemoteSessionList';
import RemoteTagCloud from './RemoteTagCloud';
import { RemoteBuiltinCard } from './RemoteBuiltinCards';
import RemotePromptPeek from './RemotePromptPeek';
import { useComputerControlStore, type ComputerControl } from '@/stores/computerControlStore';
import { useLabelStore } from '@/stores/labelStore';
import { useQueueStore } from '@/stores/queueStore';
import { useRemoteRailStore, useRemoteTagFilter } from '@/stores/remoteRailStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useRoomStore } from '@/stores/roomStore';
import { useUiStore } from '@/stores/uiStore';
import type { ComputerSessionRow } from '@/lib/computersApi';
import type { RemoteFrame } from '@/lib/remoteStrip';
import { remoteSession, remoteTags } from '@/lib/remoteSessions';

const NOW = Date.now();
const row = (id: string, over: Partial<ComputerSessionRow> = {}): ComputerSessionRow => ({
  id, title: id, status: 'idle', cli: 'claude', needsYou: false, queueCount: 0, lastActivityAt: NOW, pinned: false,
  proceed: false, remark: null, roomPath: null, roomId: null, project: null, request: null, asleep: false, busy: null, usageLimit: null, ...over,
});
const ROWS = [
  row('Alpha', { roomId: 'content', status: 'working', project: '/w/site', queueCount: 3 }),
  row('Beta', { roomId: 'post', pinned: true, project: '/w/app' }),
  row('Gamma', { roomId: 'reels', project: '/w/app' }),
  row('Loose'),
];
const control = (over: Partial<ComputerControl> = {}): ComputerControl => ({
  level: 'act', at: NOW, rows: Object.fromEntries(ROWS.map((r) => [r.id, r])),
  rooms: [
    { id: 'post', name: 'Post', parentId: null, color: '#ff69b4' },
    { id: 'reels', name: 'Reels', parentId: 'post', color: null },
    { id: 'content', name: 'Content', parentId: null, color: '#4a9eff' },
  ],
  ...over,
});
const frameOf = (rows = ROWS): RemoteFrame => ({
  id: 'mini', name: 'Mini', online: true, message: null, sharedSessions: rows.length, needsYou: 0,
  sessions: rows.map((r) => ({ id: r.id, title: r.title, status: r.status, agent: 'claude', lastActivityAt: NOW })),
});
const list = (props: Partial<React.ComponentProps<typeof RemoteSessionList>> = {}) =>
  <RemoteSessionList frame={frameOf()} control={control()} now={NOW} vertical alone searching={false} {...props} />;
const group = (name: string) => screen.getByRole('group', { name });
const cardsIn = (el: HTMLElement) => within(el).queryAllByTestId(/^remote-card-/).map((c) => c.getAttribute('data-testid'));

beforeEach(() => {
  vi.clearAllMocks();
  act.mockResolvedValue(true);
  localStorage.clear();
  useUiStore.setState({
    sessionSortMode: 'room', cardDisplayMode: 'card', navPosition: 'left', maximized: false, pinnedRoomFlat: true,
    recentRoomOrder: 'active', frameGroupFolds: new Set(), projectOrder: [],
  } as never);
  useRemoteRailStore.setState({ computerId: null, rooms: new Set(), projects: new Set(), killing: null });
  useRemoteViewStore.setState({ shown: null, recent: [] });
  useRoomStore.setState({ rooms: [] });
  useComputerControlStore.setState({ byComputer: { mini: control() }, errors: {} });
});
afterEach(cleanup);

describe('another computer’s list on the rail', () => {
  it('alone: Pinned, Active now, then its rooms in its order, sub-rooms inside, and the unfiled last', () => {
    const { container } = render(list());
    expect(screen.getByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('Active now')).toBeInTheDocument();
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label')))
      .toEqual(['Room Post on Mini', 'Sub-room Reels on Mini', 'Room Content on Mini', 'No room on Mini']);
    expect(cardsIn(group('No room on Mini'))).toHaveLength(1);
    expect(cardsIn(group('Room Post on Mini'))).toEqual(['remote-card-Beta']);
    expect(cardsIn(group('Sub-room Reels on Mini'))).toEqual(['remote-card-Gamma']);
    expect([...container.querySelectorAll('[data-testid^="remote-card-"]')].at(-1)).toHaveTextContent('Loose');
  });

  it('among all computers: its rooms only, for its pinned and active ones are in this list’s own frames', () => {
    render(list({ alone: false }));
    expect(screen.queryByText('Pinned')).toBeNull();
    expect(screen.queryByText('Active now')).toBeNull();
    expect(group('Room Content on Mini')).toBeInTheDocument();
  });

  it('follows the View menu: by project, or one flat list', () => {
    useUiStore.setState({ sessionSortMode: 'project' });
    const { unmount } = render(list());
    expect(cardsIn(group('Project app on Mini')).sort()).toEqual(['remote-card-Beta', 'remote-card-Gamma']);
    unmount();
    useUiStore.setState({ sessionSortMode: 'activity' });
    render(list());
    expect(screen.queryAllByRole('group')).toHaveLength(0);
    expect(screen.getAllByTestId(/^remote-card-/)).toHaveLength(4);
  });

  it('folding a room hides its cards and sub-rooms, says how many, and a search opens it', () => {
    const { rerender } = render(list());
    fireEvent.click(screen.getByRole('button', { name: 'Collapse room Post on Mini' }));
    expect(cardsIn(group('Room Post on Mini'))).toEqual([]);
    expect(group('Room Post on Mini')).toHaveTextContent('2');
    expect(screen.queryByRole('group', { name: 'Sub-room Reels on Mini' })).toBeNull();
    rerender(list({ searching: true }));
    expect(cardsIn(group('Room Post on Mini'))).toEqual(['remote-card-Beta']);
    expect(act).not.toHaveBeenCalled();
  });

  it('List draws a row for every session, quiet ones too, as this computer’s list does', () => {
    useUiStore.setState({ cardDisplayMode: 'list' });
    render(list());
    expect(cardsIn(group('Sub-room Reels on Mini'))).toEqual(['remote-card-Gamma']);
    expect(within(group('Sub-room Reels on Mini')).getByTestId('remote-card-Gamma').className).toContain('railRow');
    expect(cardsIn(group('Room Content on Mini'))).toEqual(['remote-card-Alpha']);
  });

  it('shows that computer’s queue count, never this one’s queue or label for the same id', () => {
    useQueueStore.setState({ queues: new Map([['Beta', [{}, {}]]]) } as never);
    useLabelStore.setState({ labels: { Beta: 'urgent' } });
    render(list({ alone: false }));
    expect(within(group('Room Content on Mini')).getByLabelText('3 queued prompts')).toBeInTheDocument();
    const post = group('Room Post on Mini');
    expect(within(post).queryByLabelText(/queued prompt/)).toBeNull();
    expect(within(post).queryByLabelText(/^Label/)).toBeNull();
    useQueueStore.setState({ queues: new Map() });
    useLabelStore.setState({ labels: {} });
  });

  it('a click opens it here; the open one is marked, and a double-click then renames it there', async () => {
    useRemoteViewStore.setState({ shown: { computerId: 'mini', computerName: 'Mini', sessionId: 'Gamma' } });
    render(list({ alone: false }));
    fireEvent.click(screen.getByTestId('remote-card-Beta'));
    expect(show).toHaveBeenCalledWith('mini', 'Mini', 'Beta');
    const open = screen.getByTestId('remote-card-Gamma');
    expect(open).toHaveAttribute('aria-current', 'true');
    fireEvent.mouseDown(open, { detail: 1 });
    fireEvent.doubleClick(within(open).getByText('Gamma'));
    const input = screen.getByRole('textbox', { name: 'Session title' });
    fireEvent.change(input, { target: { value: 'Reel cuts' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(act).toHaveBeenCalledWith('mini', 'Gamma', 'set_title', { title: 'Reel cuts' }));
  });

  it('a card dropped on another of its rooms moves there; its own room and this computer’s cards do nothing', async () => {
    render(list({ alone: false }));
    const data = new Map<string, string>();
    const transfer = { setData: (t: string, v: string) => data.set(t, v), getData: (t: string) => data.get(t) ?? '', get types() { return [...data.keys()]; } };
    fireEvent.dragStart(screen.getByTestId('remote-card-Beta'), { dataTransfer: transfer });
    fireEvent.drop(group('Room Post on Mini'), { dataTransfer: transfer });
    expect(act).not.toHaveBeenCalled();
    fireEvent.drop(group('Room Content on Mini'), { dataTransfer: transfer });
    await waitFor(() => expect(act).toHaveBeenCalledWith('mini', 'Beta', 'room_move', { roomId: 'content' }));
    act.mockClear();
    data.clear();
    data.set('application/x-aasc-session', 'Beta');
    fireEvent.drop(group('Room Content on Mini'), { dataTransfer: transfer });
    expect(act).not.toHaveBeenCalled();
  });

  it('a team computer: each session’s own level decides its buttons, not the list’s', () => {
    const rows = { ...control().rows, Beta: { ...ROWS[1], level: 'read' as const }, Gamma: { ...ROWS[2], level: 'manage' as const } };
    render(list({ alone: false, control: control({ level: 'manage', rows }) }));
    expect(screen.queryByRole('button', { name: /Beta on Mini/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Kill Gamma on Mini' })).toBeInTheDocument();
  });

  it('drops a session its rows no longer hold, though the last check still lists it', () => {
    const rows = Object.fromEntries(Object.entries(control().rows).filter(([id]) => id !== 'Beta'));
    render(list({ alone: false, control: control({ rows }) }));
    expect(screen.queryByTestId('remote-card-Beta')).toBeNull();
    useComputerControlStore.setState({ byComputer: { mini: control({ rows }) } });
    render(<RemoteBuiltinCard kind="recent" computerId="mini" computerName="Mini" summary={frameOf().sessions[1]} />);
    expect(screen.queryByTestId('remote-recent-Beta')).toBeNull();
  });

  it('still says Compacting on a card that has been up for over ten minutes', () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const compacting = (at: number) => ({ byComputer: { mini: control({ at, rows: { Alpha: { ...ROWS[0], busy: 'compacting' } } }) } });
    useComputerControlStore.setState(compacting(NOW));
    const card = <RemoteBuiltinCard kind="recent" computerId="mini" computerName="Mini" summary={frameOf().sessions[0]} />;
    const { rerender } = render(card);
    vi.setSystemTime(NOW + 11 * 60_000);
    useComputerControlStore.setState(compacting(NOW + 11 * 60_000));
    rerender(card);
    expect(screen.getByTestId('remote-recent-Alpha')).toHaveTextContent('Compacting');
    vi.useRealTimers();
  });

  it('can’t be dragged or renamed where that computer lets people only watch', () => {
    render(list({ alone: false, control: control({ level: 'read' }) }));
    expect(screen.getByTestId('remote-card-Beta')).toHaveAttribute('draggable', 'false');
    expect(screen.queryByRole('button', { name: /^(Pin|Unpin|Kill) / })).toBeNull();
  });

  it('marks one that finished while you looked elsewhere, until you open it', () => {
    const { rerender } = render(list({ alone: false }));
    const done = ROWS.map((r) => (r.id === 'Alpha' ? { ...r, status: 'waiting' } : r));
    rerender(list({ alone: false, frame: frameOf(done), control: control({ rows: Object.fromEntries(done.map((r) => [r.id, r])) }) }));
    expect(within(group('Room Content on Mini')).getByLabelText('Completed — ready for review')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('remote-card-Alpha'));
    expect(within(group('Room Content on Mini')).queryByLabelText('Completed — ready for review')).toBeNull();
  });

  it('without its rows (plain HTTP, an older computer): the same cards in one list, no buttons', () => {
    render(list({ control: undefined }));
    expect(screen.queryAllByRole('group')).toHaveLength(0);
    expect(screen.getAllByTestId('remote-card-Beta')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Pin / })).toBeNull();
  });
});

describe('its room and project chips', () => {
  // As SessionSwitcher wires them: the chips, and the list they leave.
  function Rail() {
    const chosen = useRemoteTagFilter('mini');
    const tags = remoteTags(frameOf().sessions, control(), chosen, [], NOW);
    return (
      <>
        <RemoteTagCloud computerId="mini" roomChips={tags.roomChips} projectChips={tags.projectChips} />
        {list({ frame: { ...frameOf(), sessions: [...tags.shown] } })}
      </>
    );
  }

  it('narrow its list, not this computer’s, and clear', () => {
    render(<Rail />);
    fireEvent.click(screen.getByRole('button', { name: 'Post, 2 sessions' }));
    expect(screen.queryByRole('group', { name: 'Room Content on Mini' })).toBeNull();
    expect(cardsIn(group('Room Post on Mini'))).toEqual(['remote-card-Beta']);
    expect(useUiStore.getState().selectedRoomIds.size).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Clear room and project filters' }));
    expect(group('Room Content on Mini')).toBeInTheDocument();
  });

  it('are another computer’s own: choosing one there leaves none chosen here', () => {
    useRemoteRailStore.getState().toggle('mini', 'rooms', 'post');
    useRemoteRailStore.getState().toggle('air', 'projects', 'x');
    expect(useRemoteRailStore.getState()).toMatchObject({ computerId: 'air', rooms: new Set(), projects: new Set(['x']) });
  });
});

describe('RemotePromptPeek', () => {
  const session = remoteSession(frameOf().sessions[1], { ...ROWS[1], remark: 'ship friday' }, NOW);
  it('reads the last prompt when it opens', async () => {
    detail.mockResolvedValue({ lastPrompt: { text: 'post the reel', at: NOW - 120_000 } });
    render(<RemotePromptPeek computerId="mini" computerName="Mini" session={session} readable />);
    expect(await screen.findByText('post the reel')).toBeInTheDocument();
    expect(screen.getByText('ship friday')).toBeInTheDocument();
    expect(detail).toHaveBeenCalledWith('mini', 'Beta');
  });
  it('says so when that computer doesn’t answer, and asks nothing it can’t read', async () => {
    detail.mockRejectedValue(new Error('offline'));
    const { unmount } = render(<RemotePromptPeek computerId="mini" computerName="Mini" session={session} readable />);
    expect(await screen.findByText('Mini didn’t answer.')).toBeInTheDocument();
    unmount();
    detail.mockClear();
    render(<RemotePromptPeek computerId="mini" computerName="Mini" session={session} readable={false} />);
    expect(detail).not.toHaveBeenCalled();
  });
});
