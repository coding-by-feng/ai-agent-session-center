// SessionsScreen.view.test.tsx — the phone list as the desktop rail draws it (Dec 25 2026): Card and
// List (Dec 27 2026), the green call mark, and the View sheet (group, rooms and projects shown, looks, Arrange).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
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
import { useQueueStore } from '@/stores/queueStore';
import { useUiStore } from '@/stores/uiStore';
import { useFullControlStore } from '@/stores/fullControlStore';
import { usePhoneListViewStore } from '@/stores/phoneListViewStore';
import { useRecentPutDownStore } from '@/stores/recentPutDownStore';
import { useCardEffectStore } from '@/stores/cardEffectStore';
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
  usePhoneListViewStore.setState({ look: 'card', arranging: false });
  useUiStore.setState({ selectedRoomIds: new Set(), selectedProjectKeys: new Set(), recentRoomCollapsed: false, pinnedRoomCollapsed: false, centralRoomCollapsed: false, collapsedProjects: new Set() });
});
afterEach(() => vi.unstubAllGlobals());

const group = (id: string) => within(screen.getByTestId(`room-group-${id}`));
const rows = (id: string) => group(id).queryAllByTestId(/^session-row-/).map((r) => r.dataset.testid!.slice(12));
const patch = (id: string, over: Partial<Session>) => act(() => {
  const sessions = new Map(useSessionStore.getState().sessions);
  sessions.set(id, { ...sessions.get(id)!, ...over });
  useSessionStore.setState({ sessions });
});
const openView = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: /^View: / }));
  return within(await screen.findByRole('dialog', { name: 'View' }));
};

describe('Stop flashing (Dec 30 2026)', () => {
  it('quiets every ringing row in one press; the approval stays an approval and rings at its next one', async () => {
    const user = userEvent.setup();
    useCardEffectStore.setState({ on: true, stopped: new Map() });
    patch('s4', { lastActivityAt: NOW + 5 });
    render(<SessionsScreen />);
    const ringing = () => document.querySelectorAll('[data-alerting]').length;
    expect(ringing()).toBeGreaterThan(1);
    await user.click(screen.getByRole('button', { name: 'Stop 2 flashing sessions' }));
    expect(ringing()).toBe(0);
    expect(screen.queryByTestId('stop-flashing')).toBeNull();
    expect(group('r1').getByTestId('session-row-s1').textContent).toContain('Wants to run: npm test');
    patch('s1', { status: 'working' });
    patch('s1', { status: 'approval' });
    expect(screen.getByRole('button', { name: 'Stop 1 flashing session' })).toBeTruthy();
  });
});

describe('Card and List', () => {
  it('Card shows the line and, where the room is not said above, the room; never the project', () => {
    render(<SessionsScreen />);
    const inRoom = group('r1').getByTestId('session-row-s1');
    expect(inRoom.textContent).toContain('Wants to run: npm test');
    expect(inRoom.textContent).not.toContain('Mobile');
    expect(group('recent').getByTestId('session-row-s2').textContent).toContain('Backend');
    expect(group('recent').getByTestId('session-row-s1').textContent).not.toContain('Mobile'); // the question takes its place
    expect(inRoom.textContent).not.toContain('web');
    expect(inRoom.getAttribute('aria-label')).toContain('web'); // still spoken
    expect(inRoom).toHaveAttribute('data-look', 'card');
  });

  it('List is the title line alone; what it leaves out is still spoken', () => {
    usePhoneListViewStore.setState({ look: 'list' });
    render(<SessionsScreen />);
    const row = group('r1').getByTestId('session-row-s1');
    expect(row).toHaveAttribute('data-look', 'list');
    expect(row.textContent).not.toContain('Wants to run');
    expect(row.getAttribute('aria-label')).toContain('Wants to run: npm test');
    expect(group('recent').getByTestId('session-row-s1').textContent).not.toContain('Mobile');
  });

  it.each(['card', 'list'] as const)('%s says a fault or a usage limit in words', (look) => {
    usePhoneListViewStore.setState({ look });
    patch('s3', { interruption: { kind: 'network', line: 'fetch failed', detectedAt: NOW } });
    patch('s4', { interruption: { kind: 'usage_limit', line: 'You’ve hit your limit · resets 1:30pm', detectedAt: NOW } });
    render(<SessionsScreen />);
    expect(group('r1').getByTestId('session-row-s3').textContent).toContain('Stopped: ');
    expect(group('r2').getByTestId('session-row-s4').textContent).toContain('Limit reached');
  });

  it.each(['card', 'list'] as const)('%s gives every session a row in its group, quiet ones too', (look) => {
    usePhoneListViewStore.setState({ look });
    render(<SessionsScreen />);
    expect([rows('r1'), rows('r2'), rows('none')]).toEqual([['s1', 's3'], ['s2', 's4'], ['s5']]);
  });

  it('marks a session in a call, in words too', () => {
    called.ids = new Set(['s3']);
    render(<SessionsScreen />);
    expect(rows('r1')).toEqual(['s1', 's3']);
    expect(group('r1').getByTestId('session-call-s3')).toBeTruthy();
    expect(group('r1').getByTestId('session-row-s3').getAttribute('aria-label')).toContain('on a call');
    expect(screen.queryByTestId('session-call-s1')).toBeNull();
  });
});

describe('Pinned, one list or by room', () => {
  beforeEach(() => useUiStore.setState({ pinnedRoomFlat: true, frameGroupFolds: new Set() }));

  it('switches to room rows, which fold there only, and back', async () => {
    const user = userEvent.setup();
    patch('s1', { pinned: true });
    patch('s2', { pinned: true });
    render(<SessionsScreen />);
    const toggle = group('pinned').getByRole('button', { name: 'Pinned: group by room' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(rows('pinned')).toEqual(['s1', 's2']);
    expect(group('pinned').getByTestId('session-row-s1').textContent).not.toContain('Mobile'); // its row above says it
    await user.click(group('pinned').getByRole('button', { name: 'Mobile in Pinned, 1 session, open' }));
    expect(rows('pinned')).toEqual(['s2']);
    expect(rows('r1')).toContain('s1');
    await user.click(toggle);
    expect(rows('pinned')).toEqual(['s2', 's1']); // the flat list's own order: working first, as the Mac numbers them
  });

  it('folds “No room” as a room folds, and a search opens every group', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    await user.click(screen.getByRole('button', { name: /^No room, 1 session, open/ }));
    expect(rows('none')).toEqual([]);
    await user.type(screen.getByRole('searchbox'), 'Loose');
    expect(rows('none')).toEqual(['s5']);
    // Nothing folds during a search, and Pinned, Active now and Central leave it: each match shows once.
    expect(screen.queryByRole('button', { name: /^No room, 1 session/ })).toBeNull();
    expect(screen.queryByTestId('room-group-recent')).toBeNull();
  });

  it('lists pinned sessions with no room rows inside', () => {
    patch('s1', { pinned: true });
    patch('s2', { pinned: true });
    render(<SessionsScreen />);
    expect(rows('pinned').sort()).toEqual(['s1', 's2']);
    expect(group('pinned').queryByRole('button', { name: /in Pinned, \d/ })).toBeNull();
  });
});

describe('Central’s ＋', () => {
  const central = () => patch('s2', { central: { centralId: 'c1', kind: 'global', scopeRef: null } } as Partial<Session>);
  const start = () => group('central').queryByRole('button', { name: 'Start a Global session' });
  afterEach(() => useFullControlStore.setState({ view: 'unknown' }));

  it.each(['off', 'plain', 'old-app'] as const)('is not drawn when Full control is %s', (view) => {
    useFullControlStore.setState({ view });
    central();
    render(<SessionsScreen />);
    expect(start()).toBeNull();
  });

  it('is there with no central yet, on an empty group that says so', () => {
    useFullControlStore.setState({ view: 'locked' });
    render(<SessionsScreen />);
    expect(start()).toBeTruthy();
    expect(group('central').getByText('No central session yet. ＋ starts one.')).toBeTruthy();
  });

  it('asks which agent runs another Global', async () => {
    useFullControlStore.setState({ view: 'free' });
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      return new Response(JSON.stringify({ ok: true, success: true, centrals: [] }), { status: 200 });
    }));
    central();
    render(<SessionsScreen />);
    await userEvent.setup().click(start()!);
    const sheet = await screen.findByRole('dialog', { name: /^Start (another )?Global/ });
    expect(within(sheet).getByText('Claude')).toBeTruthy();
    expect(calls.some((c) => c.startsWith('POST') && c.includes('/start'))).toBe(false); // nothing starts before the choice
  });
});

describe('the View sheet', () => {
  it('explains the status colours, and has no room or project chips', async () => {
    render(<SessionsScreen />);
    const sheet = await openView(userEvent.setup());
    expect(sheet.getByText('Status colours')).toBeTruthy();
    expect(sheet.getByText('Waiting for approval')).toBeTruthy();
    expect(sheet.queryByRole('button', { name: /, \d+ sessions?$/ })).toBeNull();
  });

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
    await user.click(screen.getByRole('button', { name: 'Mobile, 2 sessions' }));
    expect(screen.queryByTestId('room-group-r2')).toBeNull();
    expect(screen.queryByTestId('room-group-r3')).toBeNull(); // empty rooms go too
    expect(screen.getByText('Showing Mobile only')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mobile, 2 sessions' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByTestId('room-group-r2')).toBeTruthy();
    expect(useUiStore.getState().selectedRoomIds.size).toBe(0);
  });

  it('narrows by project too, and the search follows it', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    await user.click(screen.getByRole('button', { name: 'api, 2 sessions' }));
    expect(screen.queryByTestId('room-group-r1')).toBeNull();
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

  it('switches the look, and the list behind follows at once', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    const look = within((await openView(user)).getByRole('group', { name: 'Look' }));
    expect(look.getByRole('button', { name: 'Card' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(look.getByRole('button', { name: 'List' }));
    expect(look.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');
    expect(usePhoneListViewStore.getState().look).toBe('list');
    expect(group('r1').getByTestId('session-row-s1')).toHaveAttribute('data-look', 'list');
  });

  it('shows the sessions’ handles only while arranging', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    expect(screen.queryAllByTestId(/^session-grip-/)).toEqual([]);
    expect(screen.getByTestId('room-grip-r1')).toBeTruthy(); // the rooms' own stay
    const sheet = await openView(user);
    await user.click(sheet.getByRole('button', { name: 'Arrange sessions' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'View' })).toBeNull());
    expect(screen.getByTestId('session-grip-s3')).toBeTruthy();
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
