// SessionsScreen.view.test.tsx — the phone list as the desktop rail draws it (Dec 25 2026): two-line rows, quiet
// sessions as chips, the green call mark, and the View sheet (group, rooms and projects shown, looks, Arrange).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session } from '@/types';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('./CliLoginBanner', () => ({ default: () => null }));
vi.mock('@/lib/sessionRefresh', () => ({ refreshSessionList: vi.fn(async () => true) }));
vi.mock('@/lib/alarmEngine', () => ({ muteSession: vi.fn(), unmuteSession: vi.fn(), alertSession: vi.fn(), unalertSession: vi.fn() }));
vi.mock('@/hooks/useKnownProjects', () => ({ useKnownProjects: () => [], useRankedProjects: () => [] }));
const called = vi.hoisted(() => ({ ids: new Set<string>() as ReadonlySet<string> }));
vi.mock('@/hooks/useCalledSessions', () => ({ useCalledSessions: () => called.ids }));

import SessionsScreen from './SessionsScreen';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { usePhoneNavStore, defaultStacks } from '@/stores/phoneNavStore';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';
import { useAgendaStore } from '@/stores/agendaStore';
import { useQueueStore, type QueueItem } from '@/stores/queueStore';
import { useUiStore } from '@/stores/uiStore';
import { usePhoneListViewStore } from '@/stores/phoneListViewStore';
import { useRecentPutDownStore } from '@/stores/recentPutDownStore';
import { markSessionRead, resetSessionReadsForTest } from '@/lib/chat/sessionReads';

const NOW = Date.now();
const make = (id: string, title: string, status: string, extra: Partial<Session> = {}) => ({
  sessionId: id, title, status, projectName: 'web', projectPath: '/w/web', cliSource: 'claude', lastActivityAt: NOW - 7_200_000,
  startedAt: NOW - 9_000_000, terminalId: `term-${id}`, source: 'ssh', events: [], promptHistory: [], toolLog: [], responseLog: [], ...extra,
}) as unknown as Session;
const fixtures = () => new Map([
  ['s1', make('s1', 'Approve me', 'approval', { pendingTool: 'Bash', pendingToolDetail: 'npm test' })],
  ['s2', make('s2', 'Working one', 'working', { projectName: 'api', projectPath: '/w/api' })],
  ['s3', make('s3', 'Quiet one', 'idle')],
  ['s4', make('s4', 'Seen one', 'waiting', { projectName: 'api', projectPath: '/w/api' })],
  ['s5', make('s5', 'Loose one', 'idle')],
]);
const room = (id: string, name: string, sessionIds: string[], listOrder: number, over: Partial<Room> = {}) =>
  ({ id, name, sessionIds, collapsed: false, createdAt: 0, roomIndex: listOrder, listOrder, ...over }) as unknown as Room;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200 })));
  localStorage.clear();
  localStorage.setItem('aasc.phoneSessionsGroup', 'room');
  resetSessionReadsForTest();
  called.ids = new Set();
  const all = fixtures();
  useSessionStore.setState({ sessions: all, selectedSessionId: null });
  markSessionRead('s4', NOW);
  useWsStore.setState({ snapshotReceived: true, connected: true, hiddenCount: 0 });
  useRoomStore.setState({ rooms: [room('r1', 'Mobile', ['s1', 's3'], 0), room('r2', 'Backend', ['s2', 's4'], 1)] });
  usePhoneNavStore.setState({ tab: 'sessions', stacks: defaultStacks(), split: false });
  useAgendaStore.setState({ loaded: true, loading: false });
  useCentralFeatureStore.setState({ on: true });
  useQueueStore.setState({ queues: new Map() });
  useRecentPutDownStore.getState().putBackAll();
  usePhoneListViewStore.setState({ twoLine: true, quietChips: true, arranging: false });
  useUiStore.setState({ selectedRoomIds: new Set(), selectedProjectKeys: new Set(), recentRoomCollapsed: false, pinnedRoomCollapsed: false, centralRoomCollapsed: false, collapsedProjects: new Set() });
});
afterEach(() => vi.unstubAllGlobals());

const group = (id: string) => within(screen.getByTestId(`room-group-${id}`));
const rows = (id: string) => group(id).queryAllByTestId(/^session-row-/).map((r) => r.dataset.testid!.slice(12));
const chips = (id: string) => group(id).queryAllByTestId(/^session-chip-/).map((r) => r.dataset.testid!.slice(13));
const patch = (id: string, over: Partial<Session>) => act(() => {
  const sessions = new Map(useSessionStore.getState().sessions);
  sessions.set(id, { ...sessions.get(id)!, ...over });
  useSessionStore.setState({ sessions });
});
const openView = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: /^View: / }));
  return within(await screen.findByRole('dialog', { name: 'View' }));
};

describe('two-line rows', () => {
  it('shows the line and, where the room is not said above, the room; never the project', () => {
    render(<SessionsScreen />);
    const inRoom = group('r1').getByTestId('session-row-s1');
    expect(inRoom.textContent).toContain('Wants to run: npm test');
    expect(inRoom.textContent).not.toContain('Mobile');
    expect(group('recent').getByTestId('session-row-s1').textContent).toContain('Mobile');
    expect(inRoom.textContent).not.toContain('web');
    expect(inRoom.getAttribute('aria-label')).toContain('web'); // still spoken
    expect(inRoom).toHaveAttribute('data-two-line');
  });

  it('brings the three-line look back when switched off', () => {
    usePhoneListViewStore.setState({ twoLine: false });
    render(<SessionsScreen />);
    const row = group('r1').getByTestId('session-row-s1');
    expect(row).not.toHaveAttribute('data-two-line');
    expect(row.textContent).toContain('web');
  });

  it('marks a session in a call, in words too', () => {
    called.ids = new Set(['s3']);
    render(<SessionsScreen />);
    expect(rows('r1')).toEqual(['s1', 's3']); // a call keeps a quiet session a row
    expect(group('r1').getByTestId('session-call-s3')).toBeTruthy();
    expect(group('r1').getByTestId('session-row-s3').getAttribute('aria-label')).toContain('on a call');
    expect(screen.queryByTestId('session-call-s1')).toBeNull();
  });
});

describe('quiet sessions as chips', () => {
  it('puts idle and seen sessions at the end of their group; the rest stay rows', () => {
    render(<SessionsScreen />);
    expect([rows('r1'), chips('r1')]).toEqual([['s1'], ['s3']]);
    expect([rows('r2'), chips('r2')]).toEqual([['s2'], ['s4']]);
    expect([rows('none'), chips('none')]).toEqual([[], ['s5']]);
    expect(group('r1').getByTestId('session-chip-s3').textContent).toBe('Quiet one2h');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toContain('Mobile · 2');
  });

  it('opens on a tap and holds the row’s own menu', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    fireEvent.contextMenu(screen.getByTestId('session-chip-s3'));
    expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.click(screen.getByTestId('session-chip-s3'));
    expect(usePhoneNavStore.getState().stacks.sessions.at(-1)).toBe('/sessions/s3/chat');
  });

  it('is a row again with a queued prompt, an unseen finish or a Proceed', () => {
    render(<SessionsScreen />);
    act(() => useQueueStore.setState({ queues: new Map([['s3', [{ id: 1, sessionId: 's3', text: 'x', position: 0, createdAt: NOW } as QueueItem]]]) }));
    expect(rows('r1')).toContain('s3');
    patch('s4', { lastActivityAt: NOW + 5_000 });
    expect(rows('r2')).toContain('s4');
    patch('s5', { pendingProceedAt: NOW });
    expect(rows('none')).toEqual(['s5']);
  });

  it('keeps the session open beside the list (iPad) a row', () => {
    usePhoneNavStore.setState({ split: true, stacks: { ...defaultStacks(), sessions: ['/sessions', '/sessions/s3/chat'] } });
    render(<SessionsScreen />);
    expect(rows('r1')).toEqual(['s1', 's3']);
  });

  it('makes none in Recent activity, while searching, or when switched off', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<SessionsScreen />);
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.type(screen.getByRole('searchbox'), 'quiet');
    expect(screen.queryByTestId('session-chip-s3')).toBeNull();
    expect(screen.getByTestId('session-row-s3')).toBeTruthy();
    unmount();
    localStorage.setItem('aasc.phoneSessionsGroup', 'activity');
    const second = render(<SessionsScreen />);
    expect(screen.queryAllByTestId(/^session-chip-/)).toEqual([]);
    second.unmount();
    localStorage.setItem('aasc.phoneSessionsGroup', 'room');
    usePhoneListViewStore.setState({ quietChips: false });
    render(<SessionsScreen />);
    expect(screen.queryAllByTestId(/^session-chip-/)).toEqual([]);
  });
});

describe('Pinned is one list', () => {
  it('lists pinned sessions with no room rows inside', () => {
    patch('s1', { pinned: true });
    patch('s2', { pinned: true });
    render(<SessionsScreen />);
    expect(rows('pinned').sort()).toEqual(['s1', 's2']);
    expect(group('pinned').queryByRole('button', { name: /in Pinned, \d/ })).toBeNull();
  });
});

describe('the View sheet', () => {
  it('changes the grouping and keeps it on this phone', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    expect(screen.getByRole('button', { name: 'View: by room' })).toBeTruthy();
    const sheet = await openView(user);
    expect(sheet.getByRole('button', { name: 'Room' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(sheet.getByRole('button', { name: 'Status' }));
    expect(localStorage.getItem('aasc.phoneSessionsGroup')).toBe('status');
    expect(screen.getByRole('region', { name: 'Needs you' })).toBeTruthy();
  });

  it('shows only the chosen rooms, says so, and Show all brings the rest back', async () => {
    const user = userEvent.setup();
    useRoomStore.setState({ rooms: [...useRoomStore.getState().rooms, room('r3', 'Spare', [], 2)] });
    render(<SessionsScreen />);
    expect(screen.getByTestId('room-group-r3')).toBeTruthy();
    const sheet = await openView(user);
    await user.click(sheet.getByRole('button', { name: 'Mobile, 2 sessions' }));
    expect(screen.queryByTestId('room-group-r2')).toBeNull();
    expect(screen.queryByTestId('room-group-r3')).toBeNull(); // empty rooms go too
    expect(screen.getByText('Showing Mobile only')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View: by room, filtered' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByTestId('room-group-r2')).toBeTruthy();
    expect(useUiStore.getState().selectedRoomIds.size).toBe(0);
  });

  it('narrows by project too, and the search follows it', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    const sheet = await openView(user);
    await user.click(sheet.getByRole('button', { name: 'api, 2 sessions' }));
    expect(screen.queryByTestId('room-group-r1')).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await user.type(screen.getByRole('searchbox'), 'Approve');
    expect(screen.queryByTestId('session-row-s1')).toBeNull();
  });

  it('offers to put back only sessions of the rooms shown', () => {
    act(() => useRecentPutDownStore.getState().putDownSession('s2'));
    render(<SessionsScreen />);
    const chip = () => group('recent').queryByRole('button', { name: /put down from Active now/ });
    expect(chip()).toBeTruthy();
    act(() => useUiStore.setState({ selectedRoomIds: new Set(['r1']) }));
    expect(chip()).toBeNull();
  });

  it('offers Show all when the filter leaves nothing', async () => {
    const user = userEvent.setup();
    useUiStore.setState({ selectedRoomIds: new Set(['r2']), selectedProjectKeys: new Set(['localhost|/w/web']) });
    render(<SessionsScreen />);
    expect(screen.getByText('Nothing in the rooms and projects shown')).toBeTruthy();
    await user.click(screen.getAllByRole('button', { name: 'Show all' })[0]);
    expect(screen.getByTestId('room-group-r1')).toBeTruthy();
  });

  it('ignores a chosen room that was deleted', () => {
    useUiStore.setState({ selectedRoomIds: new Set(['gone']) });
    render(<SessionsScreen />);
    expect(screen.queryByText(/^Showing /)).toBeNull();
    expect(screen.getByTestId('room-group-r1')).toBeTruthy();
  });

  it('switches both looks', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    const sheet = await openView(user);
    await user.click(sheet.getByRole('switch', { name: 'Two-line rows' }));
    await user.click(sheet.getByRole('switch', { name: 'Quiet sessions as chips' }));
    expect(usePhoneListViewStore.getState()).toMatchObject({ twoLine: false, quietChips: false });
    expect(screen.getByTestId('session-row-s5')).toBeTruthy();
  });

  it('shows the sessions’ handles only while arranging, with every session a row', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    expect(screen.queryAllByTestId(/^session-grip-/)).toEqual([]);
    expect(screen.getByTestId('room-grip-r1')).toBeTruthy(); // the rooms' own stay
    const sheet = await openView(user);
    await user.click(sheet.getByRole('button', { name: 'Arrange sessions' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'View' })).toBeNull());
    expect(screen.getByTestId('session-grip-s3')).toBeTruthy();
    expect(screen.queryAllByTestId(/^session-chip-/)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryAllByTestId(/^session-grip-/)).toEqual([]);
  });

  it('says why sessions can’t be arranged in another grouping', async () => {
    const user = userEvent.setup();
    localStorage.setItem('aasc.phoneSessionsGroup', 'status');
    render(<SessionsScreen />);
    const sheet = await openView(user);
    expect(sheet.getByRole('button', { name: /^Arrange sessions/ })).toHaveAttribute('aria-disabled', 'true');
    expect(sheet.getByText('Group by Room first.')).toBeTruthy();
  });
});
