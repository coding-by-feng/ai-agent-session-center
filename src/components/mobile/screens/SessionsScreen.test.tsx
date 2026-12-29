// SessionsScreen.test.tsx — the phone's Sessions tab (AASC-40): the host card,
// sections in order, rows that say what matters now, filters, search, group by
// room (AASC-55: fold, reorder, drag a session into a room, kill a room's shared
// sessions), the long-press menu (kill confirms), mark read, the New session
// sheet, and the empty / connecting states. Kill, launch and refresh are mocked
// at their request helpers, and every fetch (room kill's /kill included) is a
// stub: nothing reaches a process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session } from '@/types';
import { NATIVE_APP_UA_TOKEN } from '@/lib/platform';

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

vi.mock('@/hooks/useAlertConfigSync', () => ({ useAlertConfigSync: () => undefined }));
vi.mock('@/hooks/useCalledSessions', () => ({ useCalledSessions: () => new Set() }));
import SessionsScreen from './SessionsScreen';
import { useFullControlStore } from '@/stores/fullControlStore';
import { usePhoneListViewStore } from '@/stores/phoneListViewStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useLabelStore } from '@/stores/labelStore';
import { usePhoneNavStore, defaultStacks } from '@/stores/phoneNavStore';
import { useUiStore } from '@/stores/uiStore';
import { requestSessionKill } from '@/lib/sessionActions';
import { showToast } from '@/components/ui/ToastContainer';
import { SESSION_DRAG_HOLD_MS } from './useSessionRoomDrag';
import { HOLD_MS as ROOM_HOLD_MS } from '@/hooks/useRoomDragReorder';
import { launchSession } from '@/lib/launchSession';
import { refreshSessionList } from '@/lib/sessionRefresh';
import { getSessionReads, resetSessionReadsForTest } from '@/lib/chat/sessionReads';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';
import { useRecentPutDownStore } from '@/stores/recentPutDownStore';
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
  // Every session a row here: quiet chips and the View sheet have their own tests (SessionsScreen.view.test.tsx).
  usePhoneListViewStore.setState({ look: 'card', arranging: false });
  // No Full control: an empty Central group has its own tests (SessionsScreen.view.test.tsx).
  useFullControlStore.setState({ view: 'off' });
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

const region = (name: string) => screen.getByRole('region', { name });
const names = (el: HTMLElement) => within(el).getAllByTestId(/^session-row-/).map((r) => r.getAttribute('data-testid')!.replace('session-row-', ''));

describe('SessionsScreen', () => {
  // Nov 28 2026: the host line under the bar and the ⋯ menu's computers item became one button, top left.
  it('puts the computer button top left: a phone browser hears and is shown the old host line', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    expect(screen.queryByRole('region', { name: 'Your Mac' })).toBeNull();
    const bar = within(screen.getByRole('banner'));
    const computer = bar.getByRole('button', { name: /^Your Mac: Online · .+ · .+$/ });
    expect(bar.getAllByRole('button')[0]).toBe(computer); // first in the bar: the left slot
    expect(computer.getAttribute('data-online')).toBe('');
    await user.click(computer);
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/^Online · .+ · .+$/), 'info'); // no switcher here: it says the line
    expect(screen.getByRole('button', { name: 'New session' })).toBeTruthy();
  });

  it('opens the app’s list of computers from the top-left button, in the phone app', async () => {
    const user = userEvent.setup();
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 AASC-Mobile/1 (ios)');
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, hostname: window.location.hostname, assign });
    try {
      render(<SessionsScreen />);
      const button = within(screen.getByRole('banner')).getByRole('button', { name: /^Switch computer: Online · .+ · .+$/ });
      await user.click(button);
      expect(assign).toHaveBeenCalledWith('capacitor://localhost/?tap=1&switch=1');
    } finally {
      ua.mockRestore();
    }
  });

  // Dec 29 2026: Call AASC is its own button, as on the Mac; who answers and Refresh are in the ⋯.
  it('offers Call AASC as its own button in the title bar, in the app only', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<SessionsScreen />);
    expect(screen.queryByRole('button', { name: 'Call AASC' })).toBeNull(); // a phone browser has no shell
    expect(screen.queryByRole('menuitem', { name: 'Call AASC' })).toBeNull();
    unmount();

    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(`Mozilla/5.0 (iPhone) ${NATIVE_APP_UA_TOKEN}`);
    try {
      render(<SessionsScreen />);
      const bar = within(screen.getByRole('banner'));
      expect(bar.getAllByRole('button').slice(1).map((b) => b.getAttribute('aria-label')))
        .toEqual(['Agenda', 'Call AASC', 'More actions', 'New session']); // [0] is the computer button
      await user.click(bar.getByRole('button', { name: 'More actions' }));
      const menu = screen.getByRole('menu', { name: 'Session actions' });
      expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent))
        // grouped by status here: no Rooms row; computers moved top left (Nov 28 2026); who answers (Dec 19 2026, plan D15)
        .toEqual(['Who answers calls', 'Refresh']);
    } finally {
      ua.mockRestore();
    }
  });

  // Dec 26 2026: with several Globals running, a call asks which one; with one, or no answer from the Mac, it just calls.
  it.each([
    ['two running', 200, [true, true], true],
    ['one running', 200, [true, false], false],
    ['a Mac that can’t say', 404, [], false],
  ])('Call AASC with %s', async (_name, status, running, asks) => {
    const user = userEvent.setup();
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(`Mozilla/5.0 (iPhone) ${NATIVE_APP_UA_TOKEN}`);
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, pathname: '/', search: '', assign });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/voice/centrals')
      ? new Response(JSON.stringify({ success: true, data: { centrals: (running as boolean[]).map((r, i) => ({ centralId: `g${i}`, title: `Name ${i}`, running: r })), chosen: 'g0' } }), { status: status as number })
      : new Response('{}'))));
    try {
      render(<SessionsScreen />);
      await user.click(within(screen.getByRole('banner')).getByRole('button', { name: 'Call AASC' }));
      if (asks) {
        expect(await screen.findByText('Call which Global?')).toBeInTheDocument();
        expect(assign).not.toHaveBeenCalled();
        await user.click(screen.getByText('Name 1'));
      }
      await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
      expect(assign).toHaveBeenCalledWith(expect.stringContaining('?call=1'));
      expect(screen.queryByText('Call which Global?')).toBeNull();
    } finally {
      ua.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('puts the title in the bar: no separate large title row', () => {
    render(<SessionsScreen />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sessions');
    expect(document.querySelector('[class*="largeTitle"]')).toBeNull();
  });

  it('lists Needs you, Working, Finished and Idle in that order, ended sessions left for History', () => {
    render(<SessionsScreen />);
    expect(names(region('Needs you'))).toEqual(['s1']);
    expect(names(region('Working'))).toEqual(['s2']);
    expect(names(region('Finished'))).toEqual(['s3']);
    expect(names(region('Idle'))).toEqual(['s4']);
    expect(screen.queryByTestId('session-row-s5')).toBeNull();
  });

  // Dec 29 2026: the Mac's card: status in words (the question while it waits), number, agent mark, room, time, pin.
  it('says each card as the Mac does, and no label (labels stay on the device that set them)', () => {
    useSessionStore.setState({ sessions: new Map([...fixtures()].map(([id, s]) => [id, id === 's3' ? { ...s, pinned: true } as Session : s])) });
    render(<SessionsScreen />);
    const ask = screen.getByTestId('session-row-s1');
    expect(ask.textContent).toContain('Wants to run: npm test');
    expect(ask.textContent).not.toContain('Mobile'); // its question takes the room's place
    expect(ask.getAttribute('aria-label')).toContain('room Mobile');
    expect(ask.getAttribute('aria-label')).toMatch(/Approve me, number \d, Claude Code, Waiting for approval, Wants to run: npm test/);
    expect(screen.getByTestId('session-row-s2').textContent).toMatch(/Working one.*Working/);
    const done = screen.getByTestId('session-row-s3');
    expect(done.textContent).toContain('Ready for review');
    expect(done.textContent).toContain('Mobile');
    expect(done.textContent).not.toContain('All tests pass.');
    expect(done.textContent).toContain(new Date(NOW - 60_000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
    expect(screen.getByTestId('session-pin-s3')).toBeTruthy();
    expect(screen.queryByTestId('session-pin-s1')).toBeNull();
    expect(screen.getByTestId('session-number-s3').textContent).toBe('1'); // pinned first, as the Mac numbers them
    expect(screen.getByTestId('session-row-s4').textContent).not.toContain('IMPORTANT');
  });

  it('shows no numbers, and finds none, while some sessions are not shared with this phone', async () => {
    useWsStore.setState({ hiddenCount: 2 });
    render(<SessionsScreen />);
    expect(screen.queryAllByTestId(/^session-number-/)).toEqual([]);
    await userEvent.setup().type(screen.getByRole('searchbox'), '#1');
    expect(screen.queryAllByTestId(/^session-row-/)).toEqual([]);
  });

  it('finds a session by its number, and says how many match', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    const number = screen.getByTestId('session-number-s2').textContent;
    await user.type(screen.getByRole('searchbox'), `#${number}`);
    expect(screen.getAllByTestId(/^session-row-/).map((r) => r.dataset.testid)).toEqual(['session-row-s2']);
    expect(screen.getByText('1 found')).toBeTruthy();
  });

  it('switches Card and List in one tap', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    await user.click(screen.getByRole('button', { name: 'Show as a list' }));
    expect(screen.getByTestId('session-row-s1')).toHaveAttribute('data-look', 'list');
    await user.click(screen.getByRole('button', { name: 'Show as cards' }));
    expect(screen.getByTestId('session-row-s1')).toHaveAttribute('data-look', 'card');
  });

  it('filters to the sessions that need you or are working', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    await user.click(screen.getByRole('button', { name: 'Needs you 1' }));
    expect(screen.getAllByTestId(/^session-row-/).map((r) => r.dataset.testid)).toEqual(['session-row-s1']);
    await user.click(screen.getByRole('button', { name: 'Working 1' }));
    expect(screen.getAllByTestId(/^session-row-/).map((r) => r.dataset.testid)).toEqual(['session-row-s2']);
    await user.click(screen.getByRole('button', { name: 'All 4' }));
    expect(screen.getAllByTestId(/^session-row-/)).toHaveLength(4);
  });

  it('searches by name, project and remark (not by label, which the phone no longer shows)', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    const box = screen.getByRole('searchbox', { name: 'Search sessions' });
    await user.type(box, 'polish');
    expect(screen.getAllByTestId(/^session-row-/).map((r) => r.dataset.testid)).toEqual(['session-row-s1']);
    await user.clear(box);
    await user.type(box, 'important');
    expect(screen.queryAllByTestId(/^session-row-/)).toEqual([]);
    await user.clear(box);
    await user.type(box, 'nothing like this');
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
  });

  it('opens a session on its chat and marks it read here', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    await user.click(screen.getByTestId('session-row-s3'));
    expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/s3/chat']);
    // Stamped on the Mac's clock: the session's own last activity.
    expect(getSessionReads().s3).toBe(NOW - 60_000);
  });

  it('offers Call this session in a row menu in the app only (Dec 2 2026)', async () => {
    const { unmount } = render(<SessionsScreen />);
    fireEvent.contextMenu(screen.getByTestId('session-row-s3'));
    await screen.findByRole('menuitem', { name: 'Mark read' });
    expect(screen.queryByRole('menuitem', { name: /Call this session/ })).toBeNull();
    unmount();
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 AASC-Mobile/1 (ios)');
    try {
      render(<SessionsScreen />);
      fireEvent.contextMenu(screen.getByTestId('session-row-s3'));
      expect(await screen.findByRole('menuitem', { name: /Call this session/ })).toBeTruthy();
    } finally {
      ua.mockRestore();
    }
  });

  it('marks a finished turn read from the row menu, which moves it to Idle', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    fireEvent.contextMenu(screen.getByTestId('session-row-s3'));
    await user.click(await screen.findByRole('menuitem', { name: 'Mark read' }));
    expect(screen.queryByRole('region', { name: 'Finished' })).toBeNull();
    expect(names(region('Idle'))).toContain('s3');
  });

  it('offers rename, remark, room, fork, clone, restart and kill on a long press, and no label; kill confirms', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    fireEvent.contextMenu(screen.getByTestId('session-row-s2'));
    const menu = await screen.findByRole('menu', { name: 'Actions for Working one' });
    const items = within(menu).getAllByRole('menuitem').map((i) => i.textContent);
    for (const label of ['Rename', 'Remark…', 'Move to room…', 'Fork', 'Clone', 'Restart…', 'Kill…']) {
      expect(items.some((t) => t?.startsWith(label))).toBe(true);
    }
    expect(items.some((t) => t?.startsWith('Label'))).toBe(false);
    expect(items.some((t) => t?.startsWith('Pin'))).toBe(true);
    await user.click(within(menu).getByRole('menuitem', { name: /Kill/ }));
    expect(requestSessionKill).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('dialog', { name: 'Kill this session?' });
    await user.click(within(confirm).getByRole('button', { name: 'Kill session' }));
    await waitFor(() => expect(requestSessionKill).toHaveBeenCalledWith('s2', 'term-s2'));
  });

  describe('Pin from the row menu (Nov 2 2026)', () => {
    it('pins on the Mac at once and says so', async () => {
      const user = userEvent.setup();
      const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      render(<SessionsScreen />);
      fireEvent.contextMenu(screen.getByTestId('session-row-s2'));
      await user.click(await screen.findByRole('menuitem', { name: 'Pin' }));
      expect(useSessionStore.getState().sessions.get('s2')?.pinned).toBe(true);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s2/pinned', expect.objectContaining({
        method: 'PUT', body: JSON.stringify({ pinned: true }),
      })));
      await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/^Pinned/), 'info'));
    });

    it('offers Unpin on a pinned session', async () => {
      const sessions = fixtures();
      sessions.set('s3', { ...sessions.get('s3')!, pinned: true });
      useSessionStore.setState({ sessions });
      const user = userEvent.setup();
      render(<SessionsScreen />);
      fireEvent.contextMenu(screen.getByTestId('session-row-s3'));
      await user.click(await screen.findByRole('menuitem', { name: 'Unpin' }));
      expect(useSessionStore.getState().sessions.get('s3')?.pinned).toBe(false);
      await waitFor(() => expect(showToast).toHaveBeenCalledWith('Unpinned', 'info'));
    });

    it('puts the pin back and says why when the Mac refuses', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
      const user = userEvent.setup();
      render(<SessionsScreen />);
      fireEvent.contextMenu(screen.getByTestId('session-row-s2'));
      await user.click(await screen.findByRole('menuitem', { name: 'Pin' }));
      await waitFor(() => expect(showToast).toHaveBeenCalledWith('Not pinned. This session isn’t shared with this phone.', 'error'));
      expect(useSessionStore.getState().sessions.get('s2')?.pinned).toBe(false);
    });
  });

  describe('Move up / down in Pinned from the row menu (Nov 18 2026)', () => {
    const pinnedFixtures = () => {
      const sessions = fixtures();
      sessions.set('s2', { ...sessions.get('s2')!, pinned: true, pinOrder: 1 });
      sessions.set('s3', { ...sessions.get('s3')!, pinned: true, pinOrder: 2 });
      sessions.set('s4', { ...sessions.get('s4')!, pinned: true, pinOrder: 3 });
      return sessions;
    };

    it('offers only the steps that are possible', async () => {
      useSessionStore.setState({ sessions: pinnedFixtures() });
      render(<SessionsScreen />);
      fireEvent.contextMenu(screen.getByTestId('session-row-s2'));
      expect(await screen.findByRole('menuitem', { name: 'Move down in Pinned' })).toBeTruthy();
      expect(screen.queryByRole('menuitem', { name: 'Move up in Pinned' })).toBeNull();
    });

    it('moves the card one place and sends the new order to the Mac', async () => {
      const user = userEvent.setup();
      const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      useSessionStore.setState({ sessions: pinnedFixtures() });
      render(<SessionsScreen />);
      fireEvent.contextMenu(screen.getByTestId('session-row-s3'));
      await user.click(await screen.findByRole('menuitem', { name: 'Move up in Pinned' }));
      expect(useSessionStore.getState().sessions.get('s3')?.pinOrder).toBe(1);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/pinned-order', expect.objectContaining({
        method: 'PUT', body: JSON.stringify({ sessionIds: ['s3', 's2', 's4'] }),
      })));
    });

    it('a session that is not pinned gets neither', async () => {
      render(<SessionsScreen />);
      fireEvent.contextMenu(screen.getByTestId('session-row-s2'));
      await screen.findByRole('menuitem', { name: 'Pin' });
      expect(screen.queryByRole('menuitem', { name: /in Pinned$/ })).toBeNull();
    });
  });

  it('renames from the long-press menu, never saving an untouched name', async () => {
    const user = userEvent.setup();
    const setTitle = vi.spyOn(useSessionStore.getState(), 'setSessionTitle');
    render(<SessionsScreen />);
    fireEvent.contextMenu(screen.getByTestId('session-row-s4'));
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const sheet = await screen.findByRole('dialog', { name: 'Rename' });
    const save = within(sheet).getByRole('button', { name: 'Save' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    const input = within(sheet).getByRole('textbox', { name: 'Session name' });
    await user.clear(input);
    await user.type(input, 'Better name{Enter}');
    expect(setTitle).toHaveBeenCalledWith('s4', 'Better name');
  });

  describe('the grouping a phone starts on (Oct 20 2026: rooms first, like the desktop strip)', () => {
    beforeEach(() => localStorage.removeItem('aasc.phoneSessionsGroup'));
    const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

    it('opens grouped by room, with room management, when the Mac has rooms', () => {
      render(<SessionsScreen />);
      expect(screen.getByRole('button', { name: 'View: by room' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'More actions' })).toBeTruthy();
      // Active now first, as the desktop rail's frame (s1 and s2 have a turn running).
      expect(headings()).toEqual(['Active now · 2', 'Mobile · 2', 'Backend · 1', 'No room · 1']);
      // Not a choice this phone made: nothing is saved until it picks one.
      expect(localStorage.getItem('aasc.phoneSessionsGroup')).toBeNull();
    });

    // Nov 19 2026: in the title bar, no longer its own row under the chips. Nov 24 2026: behind the ⋯.
    it('offers room management in the title bar\'s ⋯ menu', async () => {
      const user = userEvent.setup();
      render(<SessionsScreen />);
      const bar = within(screen.getByRole('banner'));
      expect(bar.getAllByRole('button').slice(1).map((b) => b.getAttribute('aria-label')))
        .toEqual(['Agenda', 'More actions', 'New session']); // [0] is the computer button
      await user.click(bar.getByRole('button', { name: 'More actions' }));
      expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['New or manage rooms', 'Refresh']);
    });

    it('opens the Rooms sheet from the ⋯ menu', async () => {
      const user = userEvent.setup();
      render(<SessionsScreen />);
      await user.click(within(screen.getByRole('banner')).getByRole('button', { name: 'More actions' }));
      await user.click(screen.getByRole('menuitem', { name: 'New or manage rooms' }));
      expect(await screen.findByRole('dialog', { name: /rooms/i })).toBeTruthy();
    });

    it('keeps the search box in view; its ✕ clears the text and keeps the box focused', async () => {
      const user = userEvent.setup();
      render(<SessionsScreen />);
      const box = screen.getByRole('searchbox', { name: 'Search sessions' });
      expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
      await user.type(box, 'zzz');
      await user.click(screen.getByRole('button', { name: 'Clear search' }));
      expect(box).toHaveValue('');
      expect(box).toHaveFocus();
    });

    it('opens by status when the Mac has no rooms', () => {
      useRoomStore.setState({ rooms: [] });
      render(<SessionsScreen />);
      expect(screen.getByRole('button', { name: 'View: by status' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /New or manage rooms/ })).toBeNull();
      expect(within(screen.getByRole('banner')).getAllByRole('button').slice(1).map((b) => b.getAttribute('aria-label')))
        .toEqual(['Agenda', 'More actions', 'New session']); // [0] is the computer button
    });

    it('keeps the grouping this phone chose', async () => {
      const user = userEvent.setup();
      const { unmount } = render(<SessionsScreen />);
      await user.click(screen.getByRole('button', { name: 'View: by room' }));
      await user.click(within(await screen.findByRole('dialog', { name: 'View' })).getByRole('button', { name: /^Status/ }));
      expect(localStorage.getItem('aasc.phoneSessionsGroup')).toBe('status');
      unmount();
      render(<SessionsScreen />);
      expect(screen.getByRole('button', { name: 'View: by status' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /New or manage rooms/ })).toBeNull();
      expect(within(screen.getByRole('banner')).getAllByRole('button').slice(1).map((b) => b.getAttribute('aria-label')))
        .toEqual(['Agenda', 'More actions', 'New session']); // [0] is the computer button
    });
  });

  it('groups by room in the Mac\'s order, an empty room too', async () => {
    const user = userEvent.setup();
    useRoomStore.setState({ rooms: [...useRoomStore.getState().rooms, room('r3', 'Spare', [], 2)] });
    render(<SessionsScreen />);
    await user.click(screen.getByRole('button', { name: 'View: by status' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'View' })).getByRole('button', { name: /^Room/ }));
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent).filter((t) => t !== 'View')).toEqual(['Active now · 2', 'Mobile · 2', 'Backend · 1', 'Spare · 0', 'No room · 1']);
    expect(screen.getByText('No sessions. Hold a session and choose Move to room.')).toBeTruthy();
  });

  describe('grouped by room (AASC-55)', () => {
    const fetchMock = vi.fn();
    const calls = (url: string) => fetchMock.mock.calls.filter(([u]) => String(u) === url);
    const opBodies = () => calls('/api/rooms/ops').map(([, init]) => JSON.parse(String((init as RequestInit).body)));
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 300, width: 300, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

    beforeEach(() => {
      localStorage.setItem('aasc.phoneSessionsGroup', 'room');
      usePhoneListViewStore.setState({ arranging: true }); // the sessions' ≡ show only while arranging
      fetchMock.mockReset();
      fetchMock.mockImplementation(async (url: string) => (String(url) === '/api/rooms/ops'
        ? new Response(JSON.stringify({ ok: true, opId: 'op-1' }), { status: 202 })
        : new Response(JSON.stringify({ ok: true, terminalId: null }), { status: 200 })));
      vi.stubGlobal('fetch', fetchMock);
    });

    it('kills only the room\'s sessions shared with this phone, after a confirm, and says the rest were left running', async () => {
      const user = userEvent.setup();
      const sessions = fixtures();
      sessions.set('s1', { ...sessions.get('s1')!, remoteVisible: true });
      sessions.set('s3', { ...sessions.get('s3')!, remoteVisible: false }); // a stale copy: never shared
      useSessionStore.setState({ sessions });
      render(<SessionsScreen />);
      await user.click(screen.getByRole('button', { name: 'Actions for the room Mobile' }));
      await user.click(within(await screen.findByRole('dialog', { name: 'Room “Mobile”' })).getByRole('button', { name: /Kill all sessions/ }));
      const confirm = await screen.findByRole('dialog', { name: 'Kill all sessions in “Mobile”?' });
      expect(confirm.textContent).toContain('Approve me');
      expect(confirm.textContent).not.toContain('Done one');
      expect(confirm.textContent).toContain('never touched');
      await user.click(within(confirm).getByRole('button', { name: 'Kill 1' }));
      await waitFor(() => expect(showToast).toHaveBeenCalledWith(
        'Killed 1 in “Mobile”. Sessions not shared with this phone were left running.', 'success'));
      const killed = fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.endsWith('/kill'));
      expect(killed).toEqual(['/api/sessions/s1/kill']);
    });

    // Found on a real iPhone (Oct 2026): with no session shared, rooms couldn't be made, renamed
    // or deleted from the phone at all (a test room was left on the Mac).
    it('still offers New or manage rooms when no session is shared with this phone', async () => {
      const user = userEvent.setup();
      useSessionStore.setState({ sessions: new Map() });
      render(<SessionsScreen />);
      await user.click(screen.getByRole('button', { name: 'More actions' }));
      expect(screen.getByRole('menuitem', { name: 'New or manage rooms' })).toBeTruthy();
    });

    it('offers no room kill when none of its live sessions is shared with this phone', async () => {
      const user = userEvent.setup();
      render(<SessionsScreen />); // the fixtures carry no remoteVisible
      await user.click(screen.getByRole('button', { name: 'Actions for the room Mobile' }));
      const menu = await screen.findByRole('dialog', { name: 'Room “Mobile”' });
      expect(within(menu).getByText('No live sessions shared with this phone in this room.')).toBeTruthy();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    describe('Active now, the desktop rail\'s built-in frame (Oct 20 2026)', () => {
      beforeEach(() => useUiStore.setState({ recentRoomCollapsed: false }));

      it('comes first: the sessions working or waiting for you, each also in its own room', () => {
        render(<SessionsScreen />);
        expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Active now · 2', 'Mobile · 2', 'Backend · 1', 'No room · 1']);
        expect(names(screen.getByTestId('room-group-recent'))).toEqual(['s1', 's2']);
        expect(names(screen.getByTestId('room-group-r1'))).toEqual(['s1', 's3']);
        expect(names(screen.getByTestId('room-group-r2'))).toEqual(['s2']);
      });

      it('is not a room: no ≡ to reorder, no ⋯ menu, no drag grips, and each row says its room (a waiting one, its question)', () => {
        render(<SessionsScreen />);
        const recent = screen.getByTestId('room-group-recent');
        expect(within(recent).queryByRole('button', { name: /^Actions for the room/ })).toBeNull();
        expect(within(recent).queryByTestId(/^room-grip-/)).toBeNull();
        expect(within(recent).queryByTestId(/^session-grip-/)).toBeNull();
        expect(within(within(recent).getByTestId('session-row-s2')).getByText('Backend')).toBeTruthy();
        expect(within(recent).getByTestId('session-row-s1').textContent).toContain('Wants to run: npm test');
        expect(within(screen.getByTestId('room-group-r1')).getByTestId('session-grip-s1')).toBeTruthy();
      });

      it('folds with the desktop\'s own flag, on this device', async () => {
        const user = userEvent.setup();
        render(<SessionsScreen />);
        await user.click(screen.getByRole('button', { name: /^Active now, 2 sessions/ }));
        expect(useUiStore.getState().recentRoomCollapsed).toBe(true);
        expect(within(screen.getByTestId('room-group-recent')).queryByTestId('session-row-s1')).toBeNull();
        expect(screen.getByRole('button', { name: /^Active now, 2 sessions.*folded/ }).getAttribute('aria-expanded')).toBe('false');
        expect(within(screen.getByTestId('room-group-r1')).getByTestId('session-row-s1')).toBeTruthy();
      });

      it('is only in the By room view', () => {
        localStorage.setItem('aasc.phoneSessionsGroup', 'status');
        render(<SessionsScreen />);
        expect(screen.queryByTestId('room-group-recent')).toBeNull();
        expect(screen.queryByRole('heading', { name: /^Active now/ })).toBeNull();
      });

      // The desktop card's Alert ring, on the phone (Nov 24 2026): Alert on and it needs you or finished unseen.
      it('glows on a session that needs you (orange) or finished (green), not on a Quiet one, and says Alert on', () => {
        const sessions = fixtures();
        sessions.set('s1', { ...sessions.get('s1')!, alerted: true } as Session); // approval
        sessions.set('s2', { ...sessions.get('s2')!, alerted: true } as Session); // working: nothing to ring for
        act(() => useSessionStore.setState({ sessions }));
        render(<SessionsScreen />);
        const avatarOf = (id: string) => screen.getAllByTestId(`session-row-${id}`)[0].querySelector('[data-alerting]');
        expect(avatarOf('s1')).not.toBeNull();
        expect(screen.getAllByTestId('session-row-s1')[0].getAttribute('aria-label')).toMatch(/, alert,/);
        expect(avatarOf('s2')).toBeNull();
        expect(avatarOf('s1')!.getAttribute('data-alert-tone')).toBe('needs');
        expect(avatarOf('s3')!.getAttribute('data-alert-tone')).toBe('finished'); // Normal glows too (Dec 29 2026)
        const quiet = new Map(sessions);
        quiet.set('s3', { ...quiet.get('s3')!, alertLevel: 'quiet' } as Session);
        act(() => useSessionStore.setState({ sessions: quiet }));
        expect(avatarOf('s3')).toBeNull();
      });

      // The desktop rail's Put down / Put back, on the phone (Nov 24 2026).
      describe('Put down', () => {
        beforeEach(() => act(() => { useRecentPutDownStore.getState().putBackAll(); }));
        afterEach(() => act(() => { useRecentPutDownStore.getState().putBackAll(); }));

        const menuOf = async (scope: HTMLElement, id: string) => {
          fireEvent.contextMenu(within(scope).getByTestId(`session-row-${id}`));
          return screen.findByRole('menu');
        };

        it('is offered on Active now\'s copy only, and hides it there while it stays in its room', { timeout: 30_000 }, async () => {
          const user = userEvent.setup();
          render(<SessionsScreen />);
          const roomMenu = await menuOf(screen.getByTestId('room-group-r1'), 's1');
          expect(within(roomMenu).queryByRole('menuitem', { name: /Put down/ })).toBeNull();
          await user.keyboard('{Escape}');

          const recentMenu = await menuOf(screen.getByTestId('room-group-recent'), 's1');
          await user.click(within(recentMenu).getByRole('menuitem', { name: /Put down for today/ }));
          expect(names(screen.getByTestId('room-group-recent'))).toEqual(['s2']);
          expect(names(screen.getByTestId('room-group-r1'))).toEqual(['s1', 's3']);
        });

        it('swipes to Put down in Mute\'s place on Active now rows; Mute stays on room rows', () => {
          render(<SessionsScreen />);
          const recentRow = within(screen.getByTestId('room-group-recent')).getByTestId('session-row-s2').closest('li')!;
          const roomRow = within(screen.getByTestId('room-group-r2')).getByTestId('session-row-s2').closest('li')!;
          const swipeLabels = (row: HTMLElement) => [...row.querySelectorAll('button')].map((b) => b.textContent?.trim()).filter(Boolean);
          expect(swipeLabels(recentRow)).toEqual(expect.arrayContaining(['Put down']));
          expect(swipeLabels(recentRow)).not.toEqual(expect.arrayContaining(['Mute']));
          expect(swipeLabels(roomRow)).toEqual(expect.arrayContaining(['Mute']));
        });

        it('keeps Active now with its Put back chip while all are put down, and puts each back from the sheet', { timeout: 30_000 }, async () => {
          const user = userEvent.setup();
          act(() => {
            useRecentPutDownStore.getState().putDownSession('s1');
            useRecentPutDownStore.getState().putDownSession('s2');
          });
          render(<SessionsScreen />);
          const recent = screen.getByTestId('room-group-recent');
          expect(within(recent).queryAllByTestId(/^session-row-/)).toHaveLength(0);
          expect(within(recent).getByText('All put down for today.')).toBeTruthy();

          await user.click(within(recent).getByRole('button', { name: '2 put down from Active now today' }));
          const sheet = await screen.findByRole('dialog', { name: 'Put back in Active now' });
          await user.click(within(sheet).getByRole('button', { name: 'Put Approve me back in Active now' }));
          expect(names(screen.getByTestId('room-group-recent'))).toEqual(['s1']);

          await user.click(within(screen.getByTestId('room-group-recent')).getByRole('button', { name: '1 put down from Active now today' }));
          await user.click(within(await screen.findByRole('dialog', { name: 'Put back in Active now' })).getByRole('button', { name: 'Put Working one back in Active now' }));
          expect(names(screen.getByTestId('room-group-recent'))).toEqual(['s1', 's2']);
          expect(within(screen.getByTestId('room-group-recent')).queryByRole('button', { name: /put down from Active now today/ })).toBeNull();
        });
      });
    });

    describe('Pinned, the desktop rail\'s built-in frame (Oct 22 2026)', () => {
      const pinS3 = () => {
        const sessions = fixtures();
        sessions.set('s3', { ...sessions.get('s3')!, pinned: true });
        useSessionStore.setState({ sessions });
      };
      beforeEach(() => useUiStore.setState({ pinnedRoomCollapsed: false, recentRoomCollapsed: false }));

      it('comes before Active now with the pinned sessions, each also in its own room', () => {
        pinS3();
        render(<SessionsScreen />);
        expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Pinned · 1', 'Active now · 2', 'Mobile · 2', 'Backend · 1', 'No room · 1']);
        expect(names(screen.getByTestId('room-group-pinned'))).toEqual(['s3']);
        expect(names(screen.getByTestId('room-group-r1'))).toContain('s3');
      });

      it('is not a room: no ⋯, no grips, each row says its room; folds with the desktop\'s flag on this device', async () => {
        pinS3();
        const user = userEvent.setup();
        render(<SessionsScreen />);
        const pinned = screen.getByTestId('room-group-pinned');
        expect(within(pinned).queryByRole('button', { name: /^Actions for the room/ })).toBeNull();
        expect(within(pinned).queryByTestId(/^session-grip-/)).toBeNull();
        expect(within(within(pinned).getByTestId('session-row-s3')).getByText('Mobile')).toBeTruthy();
        await user.click(screen.getByRole('button', { name: /^Pinned, 1 session pinned, also in their rooms, open/ }));
        expect(useUiStore.getState().pinnedRoomCollapsed).toBe(true);
        expect(within(screen.getByTestId('room-group-pinned')).queryByTestId('session-row-s3')).toBeNull();
        expect(within(screen.getByTestId('room-group-r1')).getByTestId('session-row-s3')).toBeTruthy();
      });

      it('is left out with nothing pinned', () => {
        render(<SessionsScreen />);
        expect(screen.queryByTestId('room-group-pinned')).toBeNull();
      });
    });

    describe('Central, the desktop rail\'s built-in frame (Oct 27 2026)', () => {
      const centralS3 = () => {
        const sessions = fixtures();
        sessions.set('s3', { ...sessions.get('s3')!, pinned: true, central: { centralId: 'c1', kind: 'global', scopeRef: null } });
        useSessionStore.setState({ sessions });
      };
      beforeEach(() => useUiStore.setState({ centralRoomCollapsed: false, pinnedRoomCollapsed: false, recentRoomCollapsed: false }));

      it('comes first, before Pinned, with the central sessions, each also in its own room', () => {
        centralS3();
        render(<SessionsScreen />);
        expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Central · 1', 'Pinned · 1', 'Active now · 2', 'Mobile · 2', 'Backend · 1', 'No room · 1']);
        expect(names(screen.getByTestId('room-group-central'))).toEqual(['s3']);
        expect(names(screen.getByTestId('room-group-r1'))).toContain('s3');
      });

      it('is not a room: no ⋯, no grips; folds with the desktop\'s flag on this device', async () => {
        centralS3();
        const user = userEvent.setup();
        render(<SessionsScreen />);
        const central = screen.getByTestId('room-group-central');
        expect(within(central).queryByRole('button', { name: /^Actions for the room/ })).toBeNull();
        expect(within(central).queryByTestId(/^session-grip-/)).toBeNull();
        await user.click(screen.getByRole('button', { name: /^Central, 1 session central, also in their rooms, open/ }));
        expect(useUiStore.getState().centralRoomCollapsed).toBe(true);
        expect(within(screen.getByTestId('room-group-central')).queryByTestId('session-row-s3')).toBeNull();
        expect(within(screen.getByTestId('room-group-r1')).getByTestId('session-row-s3')).toBeTruthy();
      });

      it('is left out with no central session', () => {
        render(<SessionsScreen />);
        expect(screen.queryByTestId('room-group-central')).toBeNull();
      });
    });

    it('folds a room on this phone only, and keeps it folded after a reload', async () => {
      const user = userEvent.setup();
      const { unmount } = render(<SessionsScreen />);
      const toggle = screen.getByRole('button', { name: /^Mobile, 2 sessions, open/ });
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      await user.click(toggle);
      expect(screen.getByRole('button', { name: /^Mobile, 2 sessions, folded/ }).getAttribute('aria-expanded')).toBe('false');
      // The room folds; s1 is still listed in Active now, which is not this room.
      const inMobile = () => within(screen.getByTestId('room-group-r1'));
      expect(inMobile().queryByTestId('session-row-s1')).toBeNull();
      expect(within(screen.getByTestId('room-group-recent')).getByTestId('session-row-s1')).toBeTruthy();
      expect(useRoomStore.getState().rooms.find((r) => r.id === 'r1')?.collapsed).toBe(false); // the Mac's flag untouched
      unmount();
      render(<SessionsScreen />);
      expect(inMobile().queryByTestId('session-row-s1')).toBeNull();
      expect(within(screen.getByTestId('room-group-r2')).getByTestId('session-row-s2')).toBeTruthy();
    });

    it('moves a room down from its menu: one reorder op to the Mac, never a roomIndex', async () => {
      const user = userEvent.setup();
      render(<SessionsScreen />);
      await user.click(screen.getByRole('button', { name: 'Actions for the room Mobile' }));
      const menu = await screen.findByRole('dialog', { name: 'Room “Mobile”' });
      expect(within(menu).getByText('It is first already.')).toBeTruthy();
      await user.click(within(menu).getByRole('button', { name: 'Move down' }));
      await waitFor(() => expect(opBodies()).toEqual([{ type: 'reorder', roomIds: ['r2', 'r1'] }]));
      // The accepted reorder shows here at once; the colour slots stay as they were.
      await waitFor(() => expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Active now · 2', 'Backend · 1', 'Mobile · 2', 'No room · 1']));
      expect(useRoomStore.getState().rooms.map((r) => r.roomIndex)).toEqual([0, 1]);
    });

    it('renames, recolours and deletes a room from its menu by asking the Mac', async () => {
      const user = userEvent.setup();
      render(<SessionsScreen />);
      const openMenu = async () => {
        await user.click(screen.getByRole('button', { name: 'Actions for the room Backend' }));
        return screen.findByRole('dialog', { name: 'Room “Backend”' });
      };
      await user.click(within(await openMenu()).getByRole('button', { name: 'Colour…' }));
      await user.click(within(await screen.findByTestId('room-edit')).getByRole('button', { name: 'Blue' }));
      await user.click(within(await openMenu()).getByRole('button', { name: 'Rename…' }));
      const name = within(await screen.findByTestId('room-edit')).getByRole('textbox', { name: 'New name for Backend' });
      await user.clear(name);
      await user.type(name, 'Server{Enter}');
      await user.click(within(await openMenu()).getByRole('button', { name: 'Delete room…' }));
      await user.click(within(await screen.findByRole('dialog', { name: 'Delete room "Backend"?' })).getByRole('button', { name: 'Delete room' }));
      await waitFor(() => expect(opBodies()).toEqual([
        { type: 'color', roomId: 'r2', color: expect.any(String) },
        { type: 'rename', roomId: 'r2', name: 'Server' },
        { type: 'delete', roomId: 'r2' },
      ]));
    });

    // Dec 15 2026: the desktop room frame's alert level, as a room op the Mac applies.
    it('sets a room’s alert level from its menu by asking the Mac', async () => {
      const user = userEvent.setup();
      render(<SessionsScreen />);
      await user.click(screen.getByRole('button', { name: 'Actions for the room Backend' }));
      const menu = await screen.findByRole('dialog', { name: 'Room “Backend”' });
      expect(within(menu).getByRole('button', { name: /Alert level…/ }).textContent).toContain('Default');
      await user.click(within(menu).getByRole('button', { name: /Alert level…/ }));
      await user.click(within(await screen.findByTestId('room-alert-level-sheet')).getByRole('button', { name: /^Urgent/ }));
      await waitFor(() => expect(opBodies()).toEqual([{ type: 'alert-level', roomId: 'r2', level: 'urgent' }]));
    });

    it('opens Move to room from a session\'s grip tap', async () => {
      const user = userEvent.setup();
      render(<SessionsScreen />);
      await user.click(screen.getByTestId('session-grip-s1'));
      expect(await screen.findByTestId('move-to-room')).toBeTruthy();
    });

    it('drags a session into another room from its grip (hold, move, let go)', async () => {
      vi.useFakeTimers();
      try {
        render(<SessionsScreen />);
        vi.spyOn(screen.getByTestId('room-group-r1'), 'getBoundingClientRect').mockReturnValue(rect(0, 200));
        vi.spyOn(screen.getByTestId('room-group-r2'), 'getBoundingClientRect').mockReturnValue(rect(216, 400));
        vi.spyOn(screen.getByTestId('room-group-none'), 'getBoundingClientRect').mockReturnValue(rect(416, 600));
        const grip = screen.getByTestId('session-grip-s1');
        fireEvent.pointerDown(grip, { pointerId: 1, clientX: 20, clientY: 60, pointerType: 'touch' });
        act(() => { vi.advanceTimersByTime(SESSION_DRAG_HOLD_MS + 10); });
        fireEvent.pointerMove(grip, { pointerId: 1, clientX: 20, clientY: 300 });
        expect(screen.getByTestId('room-group-r2').hasAttribute('data-drop-target')).toBe(true);
        fireEvent.pointerUp(grip, { pointerId: 1, clientX: 20, clientY: 300 });
        await act(async () => { await vi.advanceTimersByTimeAsync(20); });
        expect(opBodies()).toEqual([{ type: 'move', sessionId: 's1', roomId: 'r2' }]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a grip that moves before the hold is a scroll: nothing is dragged or sent', () => {
      vi.useFakeTimers();
      try {
        render(<SessionsScreen />);
        const grip = screen.getByTestId('session-grip-s1');
        fireEvent.pointerDown(grip, { pointerId: 1, clientX: 20, clientY: 60, pointerType: 'touch' });
        fireEvent.pointerMove(grip, { pointerId: 1, clientX: 20, clientY: 120 });
        act(() => { vi.advanceTimersByTime(SESSION_DRAG_HOLD_MS + 10); });
        fireEvent.pointerUp(grip, { pointerId: 1, clientX: 20, clientY: 120 });
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('a finger carried down from either grip never pulls the list to refresh', () => {
      render(<SessionsScreen />);
      vi.mocked(refreshSessionList).mockClear();
      for (const grip of [screen.getByTestId('session-grip-s1'), screen.getByTestId('room-grip-r1')]) {
        fireEvent.touchStart(grip, { touches: [{ clientX: 20, clientY: 60 }] });
        fireEvent.touchMove(grip, { touches: [{ clientX: 20, clientY: 460 }] });
        fireEvent.touchEnd(grip, { touches: [] });
      }
      expect(screen.getByTestId('phone-sessions').querySelector('[data-pull="idle"]')).toBeTruthy();
      expect(refreshSessionList).not.toHaveBeenCalled();
    });

    it('a held session whose row re-renders mid-drag (the Mac moved it) still lets go', () => {
      vi.useFakeTimers();
      try {
        render(<SessionsScreen />);
        const grip = screen.getByTestId('session-grip-s1');
        fireEvent.pointerDown(grip, { pointerId: 7, clientX: 20, clientY: 60, pointerType: 'touch' });
        act(() => { vi.advanceTimersByTime(SESSION_DRAG_HOLD_MS + 10); });
        expect(document.querySelector('[data-session-drag]')).toBeTruthy();
        // A rooms_update moves s1 into Backend: its row (and grip) is now another element.
        act(() => { useRoomStore.setState({ rooms: [room('r1', 'Mobile', ['s3'], 0), room('r2', 'Backend', ['s2', 's1'], 1)] }); });
        fireEvent.pointerUp(window, { pointerId: 7, clientX: 20, clientY: 60 });
        expect(document.querySelector('[data-session-drag]')).toBeNull();
        expect(document.querySelector('li[data-dragging]')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it('drags a room below another from its ≡ (hold first on touch): a reorder op', async () => {
      vi.useFakeTimers();
      try {
        render(<SessionsScreen />);
        vi.spyOn(screen.getByTestId('room-group-r1'), 'getBoundingClientRect').mockReturnValue(rect(0, 200));
        vi.spyOn(screen.getByTestId('room-group-r2'), 'getBoundingClientRect').mockReturnValue(rect(216, 400));
        fireEvent.pointerDown(screen.getByTestId('room-grip-r1'), { pointerId: 1, button: 0, clientX: 10, clientY: 20, pointerType: 'touch' });
        act(() => { vi.advanceTimersByTime(ROOM_HOLD_MS + 10); });
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 420 });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 420 });
        await act(async () => { await vi.advanceTimersByTimeAsync(20); });
        expect(opBodies()).toEqual([{ type: 'reorder', roomIds: ['r2', 'r1'] }]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('grouped by project (Nov 4 2026): fold and drag, like rooms', () => {
    const APP = 'localhost|/w/agent-manager';
    const SITE = 'localhost|/w/site';
    const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 300, width: 300, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const titles = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    const place = (key: string, top: number, bottom: number) =>
      vi.spyOn(screen.getByTestId(`project-group-${key}`), 'getBoundingClientRect').mockReturnValue(rect(top, bottom));
    /** Hold a project's ≡ (touch: hold first), carry it to `toY`, let go. Needs fake timers. */
    const carry = async (key: string, toY: number) => {
      fireEvent.pointerDown(screen.getByTestId(`project-grip-${key}`), { pointerId: 1, button: 0, clientX: 10, clientY: 20, pointerType: 'touch' });
      act(() => { vi.advanceTimersByTime(ROOM_HOLD_MS + 10); });
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: toY });
      fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: toY });
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    };

    beforeEach(() => {
      localStorage.setItem('aasc.phoneSessionsGroup', 'project');
      useUiStore.setState({ collapsedProjects: new Set() });
    });

    it('folds a project from its name, and it stays folded after a reload', async () => {
      const user = userEvent.setup();
      const { unmount } = render(<SessionsScreen />);
      const toggle = screen.getByRole('button', { name: 'site, 1 session, open' });
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByTestId('session-row-s3')).toBeTruthy();
      await user.click(toggle);
      expect(screen.getByRole('button', { name: 'site, 1 session, folded' }).getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByTestId('session-row-s3')).toBeNull();
      // Only that project folds.
      expect(screen.getByTestId('session-row-s1')).toBeTruthy();
      unmount();
      render(<SessionsScreen />);
      expect(screen.queryByTestId('session-row-s3')).toBeNull();
      await user.click(screen.getByRole('button', { name: 'site, 1 session, folded' }));
      expect(screen.getByTestId('session-row-s3')).toBeTruthy();
    });

    it('keeps its ＋ while folded', async () => {
      const user = userEvent.setup();
      render(<SessionsScreen />);
      await user.click(screen.getByRole('button', { name: 'site, 1 session, open' }));
      expect(screen.getByRole('button', { name: 'New session in site' })).toBeTruthy();
    });

    it('offers no ＋ for a project on another machine, but still folds and drags it', () => {
      useSessionStore.setState({ sessions: new Map([
        ['r1', session('r1', 'On the box', 'idle', { projectPath: '/srv/api', sshHost: 'build-box' })],
      ]) });
      render(<SessionsScreen />);
      expect(screen.queryByRole('button', { name: /^New session in / })).toBeNull();
      expect(screen.getByRole('button', { name: /^api@build-box, 1 session, open/ })).toBeTruthy();
      expect(screen.getByTestId('project-grip-build-box|/srv/api')).toBeTruthy();
    });

    it('drags a project below another; the order stays on this phone, after a reload too', async () => {
      vi.useFakeTimers();
      try {
        const { unmount } = render(<SessionsScreen />);
        expect(titles()).toEqual(['agent-manager · 3', 'site · 1']);
        place(APP, 0, 200);
        place(SITE, 216, 400);
        await carry(APP, 420);
        expect(titles()).toEqual(['site · 1', 'agent-manager · 3']);
        const fetchMock = vi.mocked(fetch);
        expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/rooms/ops'))).toEqual([]);
        unmount();
        render(<SessionsScreen />);
        expect(titles()).toEqual(['site · 1', 'agent-manager · 3']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a drop under a filter keeps the hidden project’s slot', async () => {
      useSessionStore.setState({ sessions: new Map([
        ['a', session('a', 'A one', 'working', { projectPath: '/w/alpha' })],
        ['b', session('b', 'B one', 'idle', { projectPath: '/w/beta' })],
        ['c', session('c', 'C one', 'working', { projectPath: '/w/gamma' })],
      ]) });
      vi.useFakeTimers();
      try {
        render(<SessionsScreen />);
        fireEvent.click(screen.getByRole('button', { name: /^Working/ }));
        expect(titles()).toEqual(['alpha · 1', 'gamma · 1']);
        place('localhost|/w/alpha', 0, 100);
        place('localhost|/w/gamma', 116, 216);
        await carry('localhost|/w/alpha', 420);
        expect(titles()).toEqual(['gamma · 1', 'alpha · 1']);
        fireEvent.click(screen.getByRole('button', { name: /^All/ }));
        expect(titles()).toEqual(['gamma · 1', 'beta · 1', 'alpha · 1']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a grip that moves before the hold is a scroll: the order stays', async () => {
      vi.useFakeTimers();
      try {
        render(<SessionsScreen />);
        place(APP, 0, 200);
        place(SITE, 216, 400);
        fireEvent.pointerDown(screen.getByTestId(`project-grip-${APP}`), { pointerId: 1, button: 0, clientX: 10, clientY: 20, pointerType: 'touch' });
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 420 });
        act(() => { vi.advanceTimersByTime(ROOM_HOLD_MS + 10); });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 10, clientY: 420 });
        await act(async () => { await vi.advanceTimersByTimeAsync(20); });
        expect(titles()).toEqual(['agent-manager · 3', 'site · 1']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('gives No project no ≡, and a session no grip: its project is its folder', () => {
      const withLoose = fixtures();
      withLoose.set('s6', session('s6', 'Loose', 'idle', { projectPath: '', projectName: '' }));
      useSessionStore.setState({ sessions: withLoose });
      render(<SessionsScreen />);
      expect(titles()).toEqual(['agent-manager · 3', 'site · 1', 'No project · 1']);
      expect(screen.getAllByTestId(/^project-grip-/)).toHaveLength(2);
      expect(screen.queryByTestId(/^session-grip-/)).toBeNull();
    });
  });

  it('folds a long Idle section and unfolds it', async () => {
    const user = userEvent.setup();
    const many = fixtures();
    for (let i = 0; i < 6; i++) many.set(`i${i}`, session(`i${i}`, `Idle ${i}`, 'idle'));
    useSessionStore.setState({ sessions: many });
    render(<SessionsScreen />);
    expect(within(region('Idle')).queryAllByTestId(/^session-row-/)).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Show 7' }));
    expect(within(region('Idle')).getAllByTestId(/^session-row-/)).toHaveLength(7);
  });

  it('starts Claude in a recent project in one tap, or opens the full form', async () => {
    const user = userEvent.setup();
    render(<SessionsScreen />);
    await user.click(screen.getByRole('button', { name: 'New session' }));
    const sheet = await screen.findByRole('dialog', { name: 'New session' });
    await user.click(within(sheet).getByRole('button', { name: 'New Claude session in agent-manager' }));
    expect(launchSession).toHaveBeenCalledWith({ workingDir: '/w/agent-manager', command: 'claude', forceNew: true, requireExistingDir: true });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull());
    await user.click(screen.getByRole('button', { name: 'New session' }));
    const again = await screen.findByRole('dialog', { name: 'New session' });
    await user.click(within(again).getByRole('button', { name: 'More options…' }));
    expect(useUiStore.getState().activeModal).toBe('new-session');
    act(() => useUiStore.getState().closeModal());
  });

  it('says how to share a session when none is shared with this phone', () => {
    useSessionStore.setState({ sessions: new Map() });
    useWsStore.setState({ hiddenCount: 2 });
    render(<SessionsScreen />);
    expect(screen.getByText('No sessions here yet')).toBeTruthy();
    expect(screen.getByText(/2 sessions run on your Mac but aren’t shared/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start a session' })).toBeTruthy();
  });

  it('says it is connecting before the first snapshot, with a retry', () => {
    useWsStore.setState({ snapshotReceived: false, connected: false });
    render(<SessionsScreen />);
    expect(screen.getByRole('status').textContent).toContain('Connecting to your Mac…');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('keeps the list while reconnecting, and says it is reconnecting', () => {
    useWsStore.setState({ connected: false });
    render(<SessionsScreen />);
    expect(screen.getByTestId('session-row-s1')).toBeTruthy();
    const computer = screen.getByTestId('computer-button');
    expect(computer.getAttribute('aria-label')).toMatch(/^Your Mac: Reconnecting… · /);
    expect(computer.getAttribute('data-online')).toBeNull();
  });

  describe('desktop parity (Oct 20 2026)', () => {
    it('keeps the grouping chip outside the scrolling filters, so it is never cut off', () => {
      render(<SessionsScreen />);
      const filters = screen.getByRole('group', { name: 'Show' });
      expect(within(filters).queryByRole('button', { name: /^View/ })).toBeNull();
      expect(screen.getByRole('button', { name: /^View: by status/ })).toBeTruthy();
    });

    it('groups by recent activity, as the desktop strip’s Recent view: one list, most recently active first', async () => {
      const user = userEvent.setup();
      const many = fixtures();
      many.set('s2', session('s2', 'Working one', 'working', { lastActivityAt: NOW - 1000 }));
      many.set('s4', session('s4', 'Idle one', 'idle', { lastActivityAt: NOW - 500_000 }));
      useSessionStore.setState({ sessions: many });
      render(<SessionsScreen />);
      await user.click(screen.getByRole('button', { name: /^View: by status/ }));
      await user.click(within(await screen.findByTestId('session-view-sheet')).getByRole('button', { name: 'Recent' }));
      expect(names(region('Recent activity'))).toEqual(['s2', 's1', 's3', 's4']);
      expect(localStorage.getItem('aasc.phoneSessionsGroup')).toBe('activity');
    });

    it('starts a session in a project group’s folder from its ＋, as the desktop’s project frames do', async () => {
      const user = userEvent.setup();
      localStorage.setItem('aasc.phoneSessionsGroup', 'project');
      render(<SessionsScreen />);
      await user.click(screen.getByRole('button', { name: 'New session in site' }));
      const sheet = await screen.findByRole('dialog', { name: 'New session' });
      const starts = within(sheet).getAllByRole('button', { name: /^New Claude session in / });
      expect(starts[0].getAttribute('aria-label')).toBe('New Claude session in site');
    });

    it('finds a word in the sessions’ prompts, answers and tools, and opens the session it is in', async () => {
      const user = userEvent.setup();
      render(<SessionsScreen />);
      await user.type(screen.getByRole('searchbox', { name: 'Search sessions' }), 'tests pass');
      const found = screen.getByRole('region', { name: 'In conversations' });
      const hit = within(found).getByRole('button', { name: /Done one/ });
      expect(hit.textContent).toContain('All tests pass.');
      await user.click(hit);
      expect(usePhoneNavStore.getState().stacks.sessions.at(-1)).toBe('/sessions/s3/chat');
    });
  });
});

describe('the desktop peek in the row menu (Nov 27 2026)', () => {
  const withPrompts = () => {
    const sessions = fixtures();
    sessions.set('s2', session('s2', 'Working one', 'working', {
      promptHistory: [{ text: 'fix the queue badge', timestamp: NOW - 120_000 }] as never,
    }));
    useSessionStore.setState({ sessions });
  };

  it('starts with Recent prompts… and Summarize; Recent prompts opens the sheet for that session', async () => {
    withPrompts();
    const user = userEvent.setup();
    render(<SessionsScreen />);
    fireEvent.contextMenu(screen.getByTestId('session-row-s2'));
    const menu = await screen.findByRole('menu', { name: 'Actions for Working one' });
    const items = within(menu).getAllByRole('menuitem').map((i) => i.textContent ?? '');
    expect(items[0]).toMatch(/^Recent prompts…/);
    expect(items[1]).toMatch(/^Summarize/);
    await user.click(within(menu).getByRole('menuitem', { name: /Recent prompts/ }));
    const sheet = await screen.findByTestId('recent-prompts-sheet');
    expect(within(sheet).getByText('fix the queue badge')).toBeTruthy();
  });

  it('Summarize asks the Mac and opens the sheet where the summary arrives', async () => {
    withPrompts();
    const fetchMock = vi.fn(async () => new Response('{"ok":true,"state":"running"}', { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<SessionsScreen />);
    fireEvent.contextMenu(screen.getByTestId('session-row-s2'));
    await user.click(await screen.findByRole('menuitem', { name: /^Summarize/ }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s2/recap', { method: 'POST' }));
    expect(await screen.findByTestId('recent-prompts-sheet')).toBeTruthy();
  });

  it('names Summarize for the summary there is, and holds it off with nothing typed', async () => {
    const sessions = fixtures();
    sessions.set('s2', session('s2', 'Working one', 'working', {
      promptHistory: [{ text: 'fix it', timestamp: NOW - 120_000 }] as never,
      recap: { state: 'done', text: '• fixed', at: NOW - 60_000, promptAt: NOW - 120_000 },
    }));
    useSessionStore.setState({ sessions });
    render(<SessionsScreen />);
    fireEvent.contextMenu(screen.getByTestId('session-row-s2'));
    expect(await screen.findByRole('menuitem', { name: /^Resummarize/ })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.contextMenu(screen.getByTestId('session-row-s4'));
    const summarize = await screen.findByRole('menuitem', { name: /^Summarize/ });
    expect(summarize).toHaveAttribute('aria-disabled', 'true');
  });
});
