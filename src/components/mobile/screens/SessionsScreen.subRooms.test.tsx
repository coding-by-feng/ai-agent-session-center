// SessionsScreen.subRooms.test.tsx — sub-rooms on the phone's Sessions list (Dec 14 2026): a sub-room's group is drawn
// after its parent's with no ≡, folds away with it, and the room menu offers New sub-room / Put inside / Move out.
// The header (mocks, fixtures) is SessionsScreen.test.tsx's; nothing reaches a process or the Mac: fetch is stubbed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session } from '@/types';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/sessionActions', () => ({
  requestSessionKill: vi.fn(async () => ({ ok: true, message: 'PID 1 terminated' })),
  requestSessionResume: vi.fn(async () => ({ ok: true, message: 'Resuming' })),
}));
vi.mock('@/lib/restartSession', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/restartSession')>()),
  requestSessionRestart: vi.fn(async () => ({ ok: true, terminalId: 'term-2' })),
}));
vi.mock('@/lib/terminalTransport', () => ({ closeManagedTerminal: vi.fn(async () => undefined) }));
vi.mock('@/lib/launchSession', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/launchSession')>()),
  launchSession: vi.fn(async () => ({ ok: true, terminalId: 'term-new', deduplicated: false })),
}));
vi.mock('@/lib/sessionRefresh', () => ({ refreshSessionList: vi.fn(async () => true) }));
// The login banner reads /api/cli-auth on mount; its own test covers it (CliLoginBanner.test.tsx).
vi.mock('./CliLoginBanner', () => ({ default: () => null }));
vi.mock('@/lib/alarmEngine', () => ({ muteSession: vi.fn(), unmuteSession: vi.fn(), alertSession: vi.fn(), unalertSession: vi.fn() }));
vi.mock('@/hooks/useKnownProjects', () => ({
  useKnownProjects: () => ['/w/agent-manager', '/w/site'],
  useRankedProjects: () => ['/w/agent-manager', '/w/site'],
}));

vi.mock('@/hooks/useCalledSessions', () => ({ useCalledSessions: () => new Set() }));
import SessionsScreen from './SessionsScreen';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useLabelStore } from '@/stores/labelStore';
import { usePhoneNavStore, defaultStacks } from '@/stores/phoneNavStore';
import { requestSessionKill } from '@/lib/sessionActions';
import { showToast } from '@/components/ui/ToastContainer';
import { launchSession } from '@/lib/launchSession';
import { resetSessionReadsForTest } from '@/lib/chat/sessionReads';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';
import { useAgendaStore } from '@/stores/agendaStore';

// The feature switch's answer is known up front, so no test sees its one GET /api/config among the calls it counts.
beforeEach(() => useCentralFeatureStore.setState({ on: true }));

const NOW = Date.now();

function session(id: string, title: string, status: string, extra: Partial<Session> = {}): Session {
  return {
    sessionId: id, title, status, projectName: 'agent-manager', projectPath: '/w/agent-manager', cliSource: 'claude',
    model: 'claude-opus-5-5', lastActivityAt: NOW - 60_000, startedAt: NOW - 3_600_000, terminalId: `term-${id}`, source: 'ssh',
    events: [], promptHistory: [], toolLog: [], responseLog: [],
    ...extra,
  } as unknown as Session;
}

const fixtures = () => new Map([
  ['s1', session('s1', 'Approve me', 'approval', { pendingTool: 'Bash', pendingToolDetail: 'npm test', remark: 'polish pass' })],
  ['s2', session('s2', 'Working one', 'working', { toolLog: [{ tool: 'Bash', input: 'npm run build', timestamp: NOW }] as never })],
  ['s3', session('s3', 'Done one', 'waiting', { responseLog: [{ text: 'All tests pass.', timestamp: NOW }] as never, projectName: 'site', projectPath: '/w/site' })],
  ['s4', session('s4', 'Idle one', 'idle')],
  ['s5', session('s5', 'Gone one', 'ended')],
]);

const room = (id: string, name: string, sessionIds: string[], listOrder: number) =>
  ({ id, name, sessionIds, collapsed: false, createdAt: 0, roomIndex: listOrder, listOrder }) as unknown as Room;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  localStorage.clear();
  // Most tests read the status sections: an explicit choice, as a phone that picked Status has.
  localStorage.setItem('aasc.phoneSessionsGroup', 'status');
  resetSessionReadsForTest();
  useSessionStore.setState({ sessions: fixtures(), selectedSessionId: null });
  useWsStore.setState({ snapshotReceived: true, connected: true, hiddenCount: 0 });
  useRoomStore.setState({ rooms: [room('r1', 'Mobile', ['s1', 's3'], 0), room('r2', 'Backend', ['s2'], 1)] });
  useLabelStore.setState({ labels: { s4: 'IMPORTANT' } });
  usePhoneNavStore.setState({ tab: 'sessions', stacks: defaultStacks() });
  // Tasks already read, so the Agenda button's one read (SessionsScreen.agenda.test.tsx) is not among the calls counted here.
  useAgendaStore.setState({ loaded: true, loading: false });
  vi.mocked(requestSessionKill).mockClear();
  vi.mocked(showToast).mockClear();
  vi.mocked(launchSession).mockClear();
});

afterEach(() => vi.unstubAllGlobals());

const sub = (id: string, name: string, sessionIds: string[], parentId: string, listOrder: number) =>
  ({ ...room(id, name, sessionIds, listOrder), parentId, roomIndex: undefined }) as unknown as Room;

describe('sub-rooms on the phone (Dec 14 2026)', () => {
  const fetchMock = vi.fn();
  const opBodies = () =>
    fetchMock.mock.calls.filter(([u]) => String(u) === '/api/rooms/ops').map(([, init]) => JSON.parse(String((init as RequestInit).body)));

  beforeEach(() => {
    localStorage.setItem('aasc.phoneSessionsGroup', 'room');
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => (String(url) === '/api/rooms/ops'
      ? new Response(JSON.stringify({ ok: true, opId: 'op-1' }), { status: 202 })
      : new Response(JSON.stringify({ ok: true, terminalId: null }), { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);
    useRoomStore.setState({ rooms: [room('r1', 'Mobile', ['s1'], 0), room('r2', 'Backend', ['s2'], 1), sub('r1a', 'Mobile API', ['s3'], 'r1', 0)] });
  });

  it('draws the sub-room right after its parent, set in, with no ≡ of its own', () => {
    render(<SessionsScreen />);
    const groups = screen.getAllByTestId(/^room-group-r\d/).map((g) => g.getAttribute('data-testid'));
    expect(groups).toEqual(['room-group-r1', 'room-group-r1a', 'room-group-r2']);
    const subGroup = screen.getByTestId('room-group-r1a');
    expect(subGroup.className).toMatch(/subRoomGroup/);
    expect(within(subGroup).queryByTestId('room-grip-r1a')).toBeNull();
    expect(within(screen.getByTestId('room-group-r1')).getByTestId('room-grip-r1')).toBeTruthy();
  });

  it('folds the sub-room away with its parent', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    await user.click(within(screen.getByTestId('room-group-r1')).getByRole('button', { name: /Mobile/, expanded: true }));
    expect(screen.queryByTestId('room-group-r1a')).toBeNull();
  });

  it('a top-level room’s menu makes a sub-room in it, through the Mac', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    await user.click(screen.getByRole('button', { name: 'Actions for the room Backend' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Room “Backend”' })).getByRole('button', { name: /New sub-room/ }));
    const sheet = await screen.findByTestId('new-sub-room');
    await user.type(within(sheet).getByRole('textbox', { name: 'Sub-room name' }), 'Jobs');
    await user.click(within(sheet).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(opBodies()).toEqual([{ type: 'create', name: 'Jobs', parentId: 'r2' }]));
  });

  it('a sub-room’s menu has no Move up / down and moves it out of its parent', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    await user.click(screen.getByRole('button', { name: 'Actions for the room Mobile API' }));
    const menu = await screen.findByRole('dialog', { name: 'Room “Mobile API”' });
    expect(within(menu).queryByRole('button', { name: /Move up/ })).toBeNull();
    await user.click(within(menu).getByRole('button', { name: /Move out of “Mobile”/ }));
    await waitFor(() => expect(opBodies()).toEqual([{ type: 'nest', roomId: 'r1a', parentId: null }]));
  });

  it('puts a room with no sub-rooms inside another', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    await user.click(screen.getByRole('button', { name: 'Actions for the room Backend' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Room “Backend”' })).getByRole('button', { name: /Put inside a room/ }));
    const pick = await screen.findByTestId('room-nest-sheet');
    await user.click(within(pick).getByRole('button', { name: 'Mobile' }));
    await waitFor(() => expect(opBodies()).toEqual([{ type: 'nest', roomId: 'r2', parentId: 'r1' }]));
  });
});
