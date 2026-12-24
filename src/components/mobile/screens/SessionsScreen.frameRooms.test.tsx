// SessionsScreen.frameRooms.test.tsx — Pinned by room, and Active now, on the phone (Dec 19 2026, plan D7): each copy sits
// after its parent's with no ≡, folds away with it, and the room menu offers New sub-room / Put inside / Move out.
// The header (mocks, fixtures) is SessionsScreen.subRooms.test.tsx's; fetch is stubbed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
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

import SessionsScreen from './SessionsScreen';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useLabelStore } from '@/stores/labelStore';
import { usePhoneNavStore, defaultStacks } from '@/stores/phoneNavStore';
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
import { useUiStore } from '@/stores/uiStore';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  localStorage.clear();
  localStorage.setItem('aasc.phoneSessionsGroup', 'room');
  resetSessionReadsForTest();
  const all = fixtures();
  all.set('s1', { ...all.get('s1')!, pinned: true } as Session);
  all.set('s2', { ...all.get('s2')!, pinned: true } as Session);
  useSessionStore.setState({ sessions: all, selectedSessionId: null });
  useWsStore.setState({ snapshotReceived: true, connected: true, hiddenCount: 0 });
  useRoomStore.setState({ rooms: [room('r1', 'Mobile', ['s1', 's3'], 0), room('r2', 'Backend', ['s2'], 1)] });
  useLabelStore.setState({ labels: {} });
  usePhoneNavStore.setState({ tab: 'sessions', stacks: defaultStacks() });
  useAgendaStore.setState({ loaded: true, loading: false });
  useUiStore.setState({ frameGroupFolds: new Set(), recentRoomOrder: 'active', pinnedRoomCollapsed: false, recentRoomCollapsed: false });
});

afterEach(() => vi.unstubAllGlobals());

describe('Pinned by room, and Active now, on the phone (plan D7)', () => {
  it('lists Pinned’s copies under their room rows, in room order', () => {
    render(<SessionsScreen />);
    const pinned = screen.getByTestId('room-group-pinned');
    const rows = within(pinned).getAllByRole('button', { name: /in Pinned/ }).map((b) => b.getAttribute('aria-label'));
    expect(rows).toEqual(['Fold Mobile in Pinned, 1', 'Fold Backend in Pinned, 1']);
    expect(within(pinned).getByText('Approve me')).toBeInTheDocument();
  });

  it('folds one room row on this device, with its count, and opens it again', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    const pinned = screen.getByTestId('room-group-pinned');
    await user.click(within(pinned).getByRole('button', { name: 'Fold Mobile in Pinned, 1' }));
    expect(useUiStore.getState().frameGroupFolds.has('pinned:r1')).toBe(true);
    expect(within(pinned).queryByText('Approve me')).toBeNull();
    expect(within(pinned).getByText('Working one')).toBeInTheDocument();
    await user.click(within(pinned).getByRole('button', { name: 'Show Mobile in Pinned, 1' }));
    expect(within(pinned).getByText('Approve me')).toBeInTheDocument();
  });

  it('lists Active now flat, and switches it between last work and newest created', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    expect(within(screen.getByTestId('room-group-recent')).queryByRole('button', { name: /^(Fold|Show) / })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Active now: last work first. Sort by newest created' }));
    expect(useUiStore.getState().recentRoomOrder).toBe('created');
    expect(screen.getByRole('button', { name: 'Active now: newest created first. Sort by last work' })).toHaveTextContent('Created');
  });
});
