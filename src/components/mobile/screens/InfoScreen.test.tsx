// InfoScreen.test.tsx — a session's Info on the phone (AASC-46): the facts in
// plain words, notifications as a switch, who drives, Open → its screens, the
// model sheet (typed through the Mac), the actions with kill / restart
// confirms, Resume once ended, and no Pin. Kill, restart and resume are mocked
// at their request helpers: nothing here reaches a real process.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session } from '@/types';

vi.mock('@/lib/deviceIdentity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/deviceIdentity')>()),
  getClientId: () => 'phone',
}));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/sessionActions', () => ({
  requestSessionKill: vi.fn(async () => ({ ok: true, message: 'PID 1 terminated' })),
  requestSessionResume: vi.fn(async () => ({ ok: true, message: 'Resuming' })),
}));
vi.mock('@/lib/restartSession', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/restartSession')>()),
  requestSessionRestart: vi.fn(async () => ({ ok: true, terminalId: 'term-2' })),
}));
vi.mock('@/lib/sessionCopy', () => ({ copySession: vi.fn(async () => 'term-copy') }));
vi.mock('@/lib/alarmEngine', () => ({ muteSession: vi.fn(), unmuteSession: vi.fn(), alertSession: vi.fn(), unalertSession: vi.fn() }));
vi.mock('@/lib/presenceClient', () => ({
  claimControl: vi.fn(async () => ({ ok: true, controller: null })),
  requestControl: vi.fn(async () => ({ ok: true })),
  grantControl: vi.fn(async () => ({ ok: true, controller: null })),
  releaseControl: vi.fn(async () => ({ ok: true, released: true })),
}));

import InfoScreen from './InfoScreen';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { usePresenceStore } from '@/stores/presenceStore';
import { useRoomStore, type Room } from '@/stores/roomStore';
import { useLabelStore } from '@/stores/labelStore';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { usePhoneNavStore, defaultStacks } from '@/stores/phoneNavStore';
import { requestSessionKill, requestSessionResume } from '@/lib/sessionActions';
import { requestSessionRestart } from '@/lib/restartSession';
import { copySession } from '@/lib/sessionCopy';
import { muteSession } from '@/lib/alarmEngine';
import { showToast } from '@/components/ui/ToastContainer';

const NOW = Date.now();

function makeSession(over: Partial<Session> = {}): Session {
  return {
    sessionId: 's1', title: 'AASC Q & A', projectName: 'agent-manager', projectPath: '/w/agent-manager', status: 'working',
    source: 'ssh', terminalId: 'term-1', cliSource: 'claude', model: 'opus', startedAt: NOW - 72 * 60_000, lastActivityAt: NOW,
    remark: 'Polish pass', runtime: { model: 'claude-opus-5-5', effort: 'high', context: { pct: 38, size: 200_000 } },
    planUsage: { cli: 'claude', asOf: NOW, windows: [{ minutes: 300, usedPercent: 42, resetsAt: null }, { minutes: 10_080, usedPercent: 61, resetsAt: null }] },
    events: [], promptHistory: [], toolLog: [], responseLog: [],
    ...over,
  } as unknown as Session;
}

function setup(over: Partial<Session> = {}) {
  useSessionStore.setState({ sessions: new Map([['s1', makeSession(over)]]) });
  return render(<InfoScreen sessionId="s1" />);
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response('{}', { status: 202 }));
  vi.stubGlobal('fetch', fetchMock);
  useWsStore.setState({ snapshotReceived: true, connected: true });
  usePresenceStore.getState().applyPresence({ devices: [], controllers: [], restoreOwner: null, workspaceWriter: null });
  useRoomStore.setState({ rooms: [{ id: 'r1', name: 'Mobile', sessionIds: ['s1'], collapsed: false, createdAt: 0, roomIndex: 0 } as unknown as Room] });
  useLabelStore.setState({ labels: { s1: 'IMPORTANT' } });
  usePhoneNavStore.setState({ tab: 'sessions', stacks: { ...defaultStacks(), sessions: ['/sessions', '/sessions/s1/chat', '/sessions/s1/info'] } });
  vi.mocked(requestSessionKill).mockClear();
  vi.mocked(requestSessionRestart).mockClear();
  vi.mocked(requestSessionResume).mockClear();
  vi.mocked(copySession).mockClear();
  vi.mocked(muteSession).mockClear();
});

afterEach(() => vi.unstubAllGlobals());

const row = (name: string | RegExp) => screen.getByText(name).closest('li') as HTMLElement;

describe('InfoScreen', () => {
  it('says the session\'s state in plain words', () => {
    setup();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('AASC Q & A');
    expect(screen.getByText('Claude Code · Working · 1h 12m')).toBeTruthy();
    expect(row('Model').textContent).toContain('Opus 5.5 · high');
    const card = within(screen.getByRole('region', { name: 'Summary' }));
    expect(card.getByText('Working · 1h 12m')).toBeTruthy();
    expect(card.getByText('agent-manager')).toBeTruthy();
    expect(card.getByText('Mobile')).toBeTruthy();
    expect(card.getByRole('meter', { name: 'Context' })).toHaveAttribute('aria-valuetext', '38%');
    expect(card.getByRole('meter', { name: '5-hour' })).toHaveAttribute('aria-valuetext', '42%');
    expect(card.getByRole('meter', { name: 'Weekly' })).toHaveAttribute('aria-valuetext', '61%, Getting high');
    expect(row('Room').textContent).toContain('Mobile');
    // Labels are each device's own, never synced (labelStore): the phone shows none (Oct 20 2026).
    expect(screen.queryByRole('button', { name: /^Label/ })).toBeNull();
    expect(card.getByRole('button', { name: 'Remark: Polish pass. Edit' })).toBeTruthy();
    // Nobody has typed yet: no "Last typed from" row (Oct 2026: any device drives directly).
    expect(screen.queryByText(/Last typed from/)).toBeNull();
    expect(screen.queryByText(/baton|PTY/i)).toBeNull();
  });

  it('while compacting, the ring and the words agree: it spins, even on an idle session', () => {
    setup({ status: 'idle', compacting: { since: Date.now(), trigger: 'auto' } });
    expect(screen.getByRole('img', { name: 'Compacting' })).toHaveAttribute('data-spin');
  });

  it('never offers Share', () => {
    setup();
    expect(screen.queryByText(/Share/)).toBeNull();
  });

  // Dec 19 2026 (plan D9): the free disk, as the desktop's disk chip, read from the Mac's /disk route.
  it('says the free disk this session works on, low in words', async () => {
    fetchMock.mockImplementation(async (url: string) => (String(url) === '/api/sessions/s1/disk'
      ? new Response(JSON.stringify({ ok: true, freeBytes: 3 * 1024 ** 3, totalBytes: 500 * 1024 ** 3, path: '/w/agent-manager' }), { status: 200 })
      : new Response('{}', { status: 202 })));
    setup();
    const disk = await screen.findByRole('meter', { name: 'Disk free' });
    expect(disk).toHaveAttribute('aria-valuetext', '3 GB, Almost full');
    expect(screen.getByText('Almost full')).toBeTruthy();
  });

  // Dec 25 2026: the summary card.
  it('leaves out the numbers nobody reported, and warns in words on a high one', () => {
    const { unmount } = setup({ runtime: undefined, planUsage: undefined } as Partial<Session>);
    expect(screen.queryAllByRole('meter')).toEqual([]);
    unmount();
    setup({ runtime: { model: 'claude-opus-5-5', context: { pct: 94, size: 200_000 } }, planUsage: undefined } as Partial<Session>);
    expect(screen.getByRole('meter', { name: 'Context' })).toHaveAttribute('aria-valuetext', '94%, Nearly full');
    expect(screen.getByText('Nearly full')).toBeTruthy();
  });

  it('edits the remark from the card, or adds a first one', async () => {
    const user = userEvent.setup();
    const { unmount } = setup();
    await user.click(screen.getByRole('button', { name: 'Remark: Polish pass. Edit' }));
    expect(await screen.findByRole('dialog', { name: 'Remark' })).toBeTruthy();
    unmount();
    setup({ remark: '' });
    expect(screen.getByRole('button', { name: 'Add a remark' })).toBeTruthy();
  });

  it('opens the terminal over Chat from its buttons; Call shows in the app only', async () => {
    const user = userEvent.setup();
    setup();
    const actions = within(screen.getByRole('group', { name: 'Quick actions' }));
    expect(actions.getAllByRole('button').map((b) => b.textContent)).toEqual(['Terminal', 'Pin', 'Rename']);
    await user.click(actions.getByRole('button', { name: 'Terminal' }));
    expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/s1/chat', '/sessions/s1/terminal']);
  });

  it('leaves the tabs to the session screen: no Files, Agents, Notes or Manage rooms rows', () => {
    setup();
    for (const name of ['Files', 'Agents', 'Notes', 'Manage rooms', 'Move to room', 'Project']) expect(screen.queryByText(name)).toBeNull();
  });

  // Dec 19 2026 (plan D3): Pin and Unpin in Info, through the Mac's route, as the long-press menu does.
  it('pins and unpins the session on the Mac', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(async () => new Response('{"success":true}', { status: 200 }));
    setup({ pinned: false });
    await user.click(screen.getByText('Pin'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s1/pinned', expect.objectContaining({ method: 'PUT', body: '{"pinned":true}' })));
    expect(await screen.findByText('Unpin')).toBeTruthy();
  });

  // Dec 15 2026: one Alert level row (the desktop's picker) in place of the Notifications and Loud alerts switches.
  it('sets the session’s alert level from a sheet, saved on the Mac', async () => {
    const user = userEvent.setup();
    setup();
    expect(screen.queryByRole('switch', { name: /Notifications|Loud alerts/ })).toBeNull();
    expect(row('Alert level').textContent).toContain('Normal (default)');
    await user.click(screen.getByText('Alert level'));
    const sheet = await screen.findByTestId('session-alert-level-sheet');
    await user.click(within(sheet).getByText('Loud'));
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s1/alert-level', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ level: 'loud' }),
    }));
    expect(useSessionStore.getState().sessions.get('s1')?.alertLevel).toBe('loud');
    expect(row('Alert level').textContent).toContain('Loud');
    expect(row('Alert level').textContent).not.toContain('(default)');
  });

  it('a room’s level shows as followed, and Follow clears the session’s own', async () => {
    const user = userEvent.setup();
    useRoomStore.setState({ rooms: [{ id: 'r1', name: 'Mobile', sessionIds: ['s1'], collapsed: false, createdAt: 0, roomIndex: 0, alertLevel: 'quiet' } as unknown as Room] });
    setup({ alertLevel: 'urgent' } as Partial<Session>);
    expect(row('Alert level').textContent).toContain('Urgent');
    await user.click(screen.getByText('Alert level'));
    const sheet = await screen.findByTestId('session-alert-level-sheet');
    await user.click(within(sheet).getByText('Follow room (Quiet)'));
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s1/alert-level', expect.objectContaining({ body: JSON.stringify({ level: null }) }));
    expect(row('Alert level').textContent).toContain('Quiet (room)');
  });

  // Dec 15 2026: Switch agent, the desktop toolbar's menu.
  it('switches the agent after asking, and greys it out while busy', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(async (url: string) => (String(url) === '/api/config'
      ? new Response(JSON.stringify({ enabledClis: ['claude'] }), { status: 200 })
      : new Response(JSON.stringify({ ok: true, resumed: false }), { status: 200 })));
    setup({ status: 'waiting', startupCommand: 'claude' } as Partial<Session>);
    expect(row('Switch agent').textContent).toContain('Claude Code');
    await user.click(screen.getByText('Switch agent'));
    const sheet = await screen.findByTestId('switch-agent-sheet');
    expect(within(sheet).getByText('Now: Claude Code')).toBeTruthy();
    // OpenCode isn't turned on in Settings on the Mac.
    await waitFor(() => expect(within(sheet).getAllByText('Turned off in Settings').length).toBe(2));
    await user.click(within(sheet).getByText('Codex'));
    await user.click(await screen.findByRole('button', { name: 'Switch' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s1/switch-agent', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ to: 'codex' }),
    })));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.stringContaining('switched to Codex'), 'warning'));
  });

  it('greys out Switch agent for an ended session', () => {
    setup({ status: 'ended', startupCommand: 'claude' } as Partial<Session>);
    expect(row('Switch agent').textContent).toContain('It has ended: resume it first.');
  });

  // AASC-57: the session's own AI-popup switch (the desktop's ✨), saved on the Mac.
  it('turns the session’s AI popups off and on, saved on the Mac; unset reads as on', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    setup({ aiPopupEnabled: undefined });
    const sw = screen.getByRole('switch', { name: /AI popups/ });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await user.click(sw);
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s1/ai-popup', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ aiPopupEnabled: false }),
    }));
    expect(useSessionStore.getState().sessions.get('s1')?.aiPopupEnabled).toBe(false);
    expect(screen.getByRole('switch', { name: /AI popups/ })).toHaveAttribute('aria-checked', 'false');
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('AI popups off for this session', 'info'));
    await user.click(screen.getByRole('switch', { name: /AI popups/ }));
    expect(fetchMock).toHaveBeenLastCalledWith('/api/sessions/s1/ai-popup', expect.objectContaining({ body: JSON.stringify({ aiPopupEnabled: true }) }));
    expect(useSessionStore.getState().sessions.get('s1')?.aiPopupEnabled).toBe(true);
  });

  it('puts the AI-popup switch back and says so when the Mac refuses', async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: 'Session not found' }), { status: 404 }));
    setup({ aiPopupEnabled: true });
    await user.click(screen.getByRole('switch', { name: /AI popups/ }));
    await waitFor(() => expect(useSessionStore.getState().sessions.get('s1')?.aiPopupEnabled).toBe(true));
    expect(screen.getByRole('switch', { name: /AI popups/ })).toHaveAttribute('aria-checked', 'true');
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('AI popups weren’t changed'), 'error');
  });

  // Oct 2026, by request: no Ask / Take / Release. Info only says which device typed last.
  it('says which device typed last, with no control actions', () => {
    usePresenceStore.getState().applyPresence({
      devices: [
        { clientId: 'phone', label: 'iPhone', address: '', isLocal: false, connections: 1, connectedAt: 0, lastSeenAt: 0 },
        { clientId: 'mac', label: 'MacBook', address: '', isLocal: true, connections: 1, connectedAt: 0, lastSeenAt: 0 },
      ],
      controllers: [{ sessionId: 's1', clientId: 'mac', label: 'MacBook', since: NOW, lastActivityAt: NOW, online: true }],
      restoreOwner: null,
      workspaceWriter: 'mac',
    });
    setup();
    expect(screen.getByText('Last typed from MacBook')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Take control|Ask for control|Release control/ })).toBeNull();
  });

  it('opens Queue and AI popups as screens', async () => {
    const user = userEvent.setup();
    setup();
    for (const [name, page] of [['Queue', 'queue'], ['AI popups', 'popups']] as const) {
      await user.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }));
      const stack = usePhoneNavStore.getState().stacks.sessions;
      expect(stack[stack.length - 1]).toBe(`/sessions/s1/info/${page}`);
    }
  });

  it('shows Calls only once the session has saved calls, and opens them as a screen (Dec 15 2026)', async () => {
    const call = { id: 'call_1', sessionId: 's1', title: 'AASC Q & A', device: 'remote', startedAt: NOW - 600_000, endedAt: NOW - 240_000, endReason: 'hangup', reviewedAt: null };
    let saved: unknown[] = [];
    fetchMock.mockImplementation(async (url: string) => (String(url).startsWith('/api/voice/calls?sessionId=s1')
      ? new Response(JSON.stringify({ success: true, data: { calls: saved } }), { status: 200 })
      : new Response('{}', { status: 202 })));
    const first = setup();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/voice/calls?sessionId=s1', expect.anything()));
    expect(screen.queryByRole('button', { name: /^Calls/ })).toBeNull();
    first.unmount();
    saved = [call];
    setup();
    const row = await screen.findByRole('button', { name: /^Calls/ });
    expect(row.textContent).toContain('1 new');
    await userEvent.setup().click(row);
    const stack = usePhoneNavStore.getState().stacks.sessions;
    expect(stack[stack.length - 1]).toBe('/sessions/s1/info/calls');
  });

  it('opens the chat composer’s model sheet, the one model sheet (Oct 20 2026)', async () => {
    const user = userEvent.setup();
    usePhoneNavStore.setState({ tab: 'sessions', stacks: { ...defaultStacks(), sessions: ['/sessions', '/sessions/s1/chat', '/sessions/s1/info'] } });
    setup();
    await user.click(screen.getByRole('button', { name: /^Model/ }));
    expect(usePhoneNavStore.getState().stacks.sessions).toEqual(['/sessions', '/sessions/s1/chat']);
    expect(useComposerDraftStore.getState().sheetRequest).toMatchObject({ sessionId: 's1', sheet: 'model' });
    expect(screen.queryByRole('dialog', { name: 'Run mode, model and effort' })).toBeNull();
  });

  it('can’t change the model while the agent is still starting, and says why (the composer would drop it)', () => {
    setup({ status: 'connecting' });
    expect(screen.getByRole('button', { name: /^Model/ })).toHaveAttribute('aria-disabled', 'true');
    expect(row('Model').textContent).toContain('The agent is still starting.');
  });

  it('can’t change the model of a session that ended, and says why', () => {
    setup({ status: 'ended' });
    expect(screen.getByRole('button', { name: /^Model/ })).toHaveAttribute('aria-disabled', 'true');
    expect(row('Model').textContent).toContain('It has ended.');
  });

  it('kills and restarts only after a confirm', async () => {
    const user = userEvent.setup();
    setup();
    await user.click(screen.getByRole('button', { name: 'Kill session' }));
    expect(requestSessionKill).not.toHaveBeenCalled();
    await user.click(within(await screen.findByRole('dialog', { name: 'Kill this session?' })).getByRole('button', { name: 'Kill session' }));
    await waitFor(() => expect(requestSessionKill).toHaveBeenCalledWith('s1', 'term-1'));

    await user.click(screen.getByRole('button', { name: /^Restart/ }));
    expect(requestSessionRestart).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('dialog', { name: 'Restart this session?' });
    expect(confirm.textContent).toMatch(/current turn is stopped/);
    await user.click(within(confirm).getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(requestSessionRestart).toHaveBeenCalledWith('s1'));
  });

  it('resumes an ended session without a confirm, and forks or clones', async () => {
    const user = userEvent.setup();
    setup({ status: 'ended' });
    expect(screen.queryByRole('button', { name: /^Restart/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Resume/ }));
    await waitFor(() => expect(requestSessionResume).toHaveBeenCalledWith('s1'));
    await user.click(screen.getByRole('button', { name: /^Fork/ }));
    await waitFor(() => expect(copySession).toHaveBeenCalledWith('s1', 'fork'));
    await user.click(screen.getByRole('button', { name: /^Clone/ }));
    await waitFor(() => expect(copySession).toHaveBeenCalledWith('s1', 'clone'));
  });

  it('says why a fork or a restart isn’t offered', () => {
    setup({ cliSource: 'shell', sshCommand: 'bash', isFork: true } as Partial<Session>);
    expect(screen.getByRole('button', { name: /^Restart/ })).toHaveAttribute('aria-disabled', 'true');
    expect(row(/^Restart/).textContent).toContain('A fork can’t be restarted.');
  });

  it('says the session is gone when it isn’t here', () => {
    useSessionStore.setState({ sessions: new Map() });
    render(<InfoScreen sessionId="nope" />);
    expect(screen.getByText('This session isn’t here')).toBeTruthy();
  });
});
