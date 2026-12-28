// DesktopCallPanel.test.tsx — the desktop call panel and the toolbar's 📞 rule (Dec 2 2026). No real microphone,
// peer or server: the store's actions are replaced.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session } from '@/types';
import DesktopCallPanel from './DesktopCallPanel';
import { CODEX_VOICE_ON_MESSAGE, useVoiceCallStore } from '@/stores/voiceCallStore';
import { useAgentVoiceStore } from '@/stores/agentVoiceStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useSessionCall } from '@/hooks/useSessionCall';
import { pageCanCall, pageRequester } from '@/lib/voice/desktopCall';
import { CALL_SOUNDS_KEY, useCallSoundsStore } from '@/stores/callSoundsStore';

vi.mock('@/lib/voice/desktopCall', async (orig) => ({
  ...(await orig<typeof import('@/lib/voice/desktopCall')>()),
  pageCanCall: vi.fn(() => true),
}));

const TARGET = { sessionId: 's1', title: 'KTS review' };
const session = (over: Partial<Session> = {}) => ({
  sessionId: 's1', title: 'KTS review', projectName: 'kts', status: 'waiting', terminalId: 'term-1', cliSource: 'claude',
  startedAt: 0, lastActivityAt: 0, events: [], promptHistory: [], toolLog: [], responseLog: [], ...over,
}) as unknown as Session;

beforeEach(() => {
  useVoiceCallStore.setState({ phase: 'idle', target: null, callId: null, message: null, muted: false, paused: false, lineDown: false, panelClosed: false, startedAt: null, lines: [], sessionState: null, transcriptShown: false, minimized: false });
});

describe('DesktopCallPanel', () => {
  it('shows a live call: the session’s name, state, its latest line under its name, Mute and End', async () => {
    const user = userEvent.setup();
    const end = vi.fn();
    const toggleMute = vi.fn();
    useVoiceCallStore.setState({
      phase: 'live', target: TARGET, startedAt: Date.now(), sessionState: 'working', end, toggleMute,
      lines: [{ role: 'you', text: 'run the tests', at: 1 }, { role: 'central', text: 'All 12 tests pass.', at: 2 }],
    });
    render(<DesktopCallPanel />);
    const panel = screen.getByRole('region', { name: 'Call with KTS review' });
    expect(within(panel).getByText(/^Live · 0:0\d · Working$/)).toBeTruthy();
    // The latest line only: the whole call is the session's CALL tab.
    expect(within(panel).getByLabelText('Latest line').textContent).toBe('KTS reviewAll 12 tests pass.');
    expect(within(panel).queryByText('run the tests')).toBeNull();
    await user.click(within(panel).getByRole('button', { name: 'Mute' }));
    await user.click(within(panel).getByRole('button', { name: 'End call' }));
    expect(toggleMute).toHaveBeenCalled();
    expect(end).toHaveBeenCalled();
    // Portaled to <body>, so no column paints over it.
    expect(panel.parentElement).toBe(document.body);
  });

  it('says the Mac’s sound is off while a call plays, and turns it on from the panel', async () => {
    const user = userEvent.setup();
    let off = true;
    const sound = { isOff: vi.fn(async () => off), turnOn: vi.fn(async () => { off = false; return off; }) };
    vi.stubGlobal('electronAPI', { sound });
    try {
      useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), paused: true });
      render(<DesktopCallPanel />);
      expect(sound.isOff).not.toHaveBeenCalled(); // paused: silent on purpose
      act(() => useVoiceCallStore.setState({ paused: false }));
      expect(await screen.findByText(/This Mac’s sound is off/)).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Turn on sound' }));
      expect(sound.turnOn).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.queryByText(/This Mac’s sound is off/)).toBeNull());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says nothing about sound where the app can’t tell', async () => {
    vi.stubGlobal('electronAPI', { sound: { isOff: vi.fn(async () => null), turnOn: vi.fn() } });
    try {
      useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now() });
      render(<DesktopCallPanel />);
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByText(/sound is off/)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says Reconnecting while the line to Google is down, with the notice only when the CALL tab is not showing it', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), sessionState: 'working', lineDown: true });
    render(<DesktopCallPanel />);
    const panel = screen.getByRole('region', { name: 'Call with KTS review' });
    expect(within(panel).getByText(/^Reconnecting · 0:0\d$/)).toBeTruthy();
    expect(within(panel).getByText(/Your last 30 seconds are kept/)).toBeTruthy();
    expect(within(panel).queryByText(/Talk now/)).toBeNull();
    act(() => useVoiceCallStore.setState({ transcriptShown: true }));
    expect(within(panel).queryByText(/Your last 30 seconds are kept/)).toBeNull();
    act(() => useVoiceCallStore.setState({ paused: true }));
    expect(within(panel).getByText(/^Paused/)).toBeTruthy();
  });

  it('Terminal opens the called session on its terminal, before anything is said and while its CALL tab is open', async () => {
    const user = userEvent.setup();
    const switched: string[] = [];
    const onSwitch = (e: Event) => switched.push((e as CustomEvent<{ tabId: string }>).detail.tabId);
    document.addEventListener('detailTabs:switchTab', onSwitch);
    const selectSession = vi.fn();
    useSessionStore.setState({ selectedSessionId: 'other', selectSession });
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), lines: [] });
    try {
      render(<DesktopCallPanel />);
      await user.click(screen.getByRole('button', { name: 'Terminal ›' }));
      expect(selectSession).toHaveBeenCalledWith('s1');
      act(() => useVoiceCallStore.setState({ transcriptShown: true }));
      await user.click(screen.getByRole('button', { name: 'Terminal ›' }));
      expect(switched).toEqual(['terminal', 'terminal']);
      // Call AASC has no session, so nothing to open.
      act(() => useVoiceCallStore.setState({ target: { sessionId: null, title: 'AASC' } }));
      expect(screen.queryByRole('button', { name: 'Terminal ›' })).toBeNull();
    } finally {
      document.removeEventListener('detailTabs:switchTab', onSwitch);
    }
  });

  it('Open transcript opens the called session on its CALL tab', async () => {
    const user = userEvent.setup();
    const switched: string[] = [];
    const onSwitch = (e: Event) => switched.push((e as CustomEvent<{ tabId: string }>).detail.tabId);
    document.addEventListener('detailTabs:switchTab', onSwitch);
    const selectSession = vi.fn();
    useSessionStore.setState({ selectedSessionId: 'other', selectSession });
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), lines: [{ role: 'you', text: 'hi', at: 1 }] });
    try {
      render(<DesktopCallPanel />);
      await user.click(screen.getByRole('button', { name: 'Open transcript ›' }));
      expect(selectSession).toHaveBeenCalledWith('s1');
      expect(switched).toEqual(['call']);
    } finally {
      document.removeEventListener('detailTabs:switchTab', onSwitch);
    }
  });

  it('while the CALL tab shows the transcript, the panel keeps only its status and buttons', () => {
    useVoiceCallStore.setState({
      phase: 'live', target: TARGET, startedAt: Date.now(), transcriptShown: true, lines: [{ role: 'you', text: 'hi', at: 1 }],
    });
    render(<DesktopCallPanel />);
    expect(screen.queryByLabelText('Latest line')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open transcript ›' })).toBeNull();
    expect(screen.getByRole('button', { name: 'End call' })).toBeTruthy();
  });

  it('– folds a live call into a titled pill (bot · title · ● m:ss), which opens the panel again (Dec 24 2026)', async () => {
    const user = userEvent.setup();
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now() - 65_000, sessionState: 'working' });
    render(<DesktopCallPanel />);
    await user.click(screen.getByRole('button', { name: 'Minimize call panel' }));
    expect(screen.queryByRole('region', { name: 'Call with KTS review' })).toBeNull();
    const bot = screen.getByRole('button', { name: /^Call with KTS review · Live · 1:0\d · Working · Open call panel$/ });
    expect(bot.textContent).toMatch(/^KTS review● 1:0\d$/);
    expect(bot.querySelector('svg')).toBeTruthy();
    await user.click(bot);
    expect(screen.getByRole('region', { name: 'Call with KTS review' })).toBeTruthy();
  });

  it('the bot says when it is muted, and a call that ends while folded opens the panel', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), muted: true, minimized: true });
    const { rerender } = render(<DesktopCallPanel />);
    expect(screen.getByRole('button', { name: /Muted/ }).getAttribute('data-muted')).toBe('true');
    act(() => useVoiceCallStore.setState({ phase: 'ended' }));
    rerender(<DesktopCallPanel />);
    expect(screen.getByText('Call ended')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close call panel' })).toBeTruthy();
  });

  it('the called session’s agent mark leads the title and its own line; none for an unknown session', () => {
    useSessionStore.setState({ sessions: new Map([['s1', session({ cliSource: 'codex' })]]) });
    useVoiceCallStore.setState({
      phase: 'live', target: TARGET, startedAt: Date.now(),
      lines: [{ role: 'central', text: 'All 12 tests pass.', at: 2 }],
    });
    const { unmount } = render(<DesktopCallPanel />);
    const panel = screen.getByRole('region', { name: 'Call with KTS review' });
    const marks = within(panel).getAllByRole('img', { name: 'Codex' });
    expect(marks).toHaveLength(2);
    expect(marks[0].nextElementSibling?.tagName).toBe('H2');
    expect(within(panel).getByLabelText('Latest line').contains(marks[1])).toBe(true);
    unmount();
    useSessionStore.setState({ sessions: new Map() });
    render(<DesktopCallPanel />);
    expect(within(screen.getByRole('region', { name: 'Call with KTS review' })).queryByRole('img')).toBeNull();
  });

  it('a failed call says why and offers Call again and ✕, not End', () => {
    useVoiceCallStore.setState({ phase: 'failed', target: TARGET, message: 'Only Claude Code and Codex sessions can be called.' });
    render(<DesktopCallPanel />);
    expect(screen.getByRole('alert').textContent).toMatch(/Only Claude Code/);
    expect(screen.queryByText('Call failed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Call again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close call panel' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'End call' })).toBeNull();
  });
});

describe('useSessionCall (the toolbar 📞)', () => {
  // Dec 3 2026: Codex's own voice and a call share this Mac's one microphone.
  it('is blocked while Codex voice is on in any session, and names it; the store refuses too', async () => {
    const start = vi.fn(async () => {});
    useVoiceCallStore.setState({ start });
    useSessionStore.setState({ sessions: new Map([['s1', session()], ['s2', session({ sessionId: 's2', title: 'Textpier', terminalId: 'term-2', cliSource: 'codex' })]]) });
    useAgentVoiceStore.setState({ codexOn: { 'term-2': true } });
    const { result } = renderHook(() => useSessionCall('term-1', false));
    expect(result.current.blockedBy).toBe('Textpier');
    act(() => result.current.onCall?.());
    expect(start).not.toHaveBeenCalled();
    useAgentVoiceStore.setState({ codexOn: {} });
    useVoiceCallStore.setState({ start: useVoiceCallStore.getInitialState().start });
    useAgentVoiceStore.setState({ codexOn: { 'term-2': true } });
    await useVoiceCallStore.getState().start(TARGET);
    expect(useVoiceCallStore.getState()).toMatchObject({ phase: 'failed', message: CODEX_VOICE_ON_MESSAGE });
    useAgentVoiceStore.setState({ codexOn: {} });
  });

  it('is offered for a running Claude/Codex session on the desktop, and starts or ends its call', () => {
    const start = vi.fn(async () => {});
    const end = vi.fn();
    useVoiceCallStore.setState({ start, end });
    useSessionStore.setState({ sessions: new Map([['s1', session()]]) });
    const { result } = renderHook(() => useSessionCall('term-1', false));
    expect(result.current.onCall).toBeTypeOf('function');
    act(() => result.current.onCall?.());
    expect(start).toHaveBeenCalledWith(TARGET);
    act(() => useVoiceCallStore.setState({ phase: 'live', target: TARGET }));
    expect(result.current.active).toBe(true);
    act(() => result.current.onCall?.());
    expect(end).toHaveBeenCalled();
  });

  it('is not offered on a phone, for an ended or OpenCode session, or where the page has no microphone', () => {
    useSessionStore.setState({ sessions: new Map([['s1', session()]]) });
    expect(renderHook(() => useSessionCall('term-1', true)).result.current.onCall).toBeUndefined();
    useSessionStore.setState({ sessions: new Map([['s1', session({ cliSource: 'opencode' })]]) });
    expect(renderHook(() => useSessionCall('term-1', false)).result.current.onCall).toBeUndefined();
    useSessionStore.setState({ sessions: new Map([['s1', session({ status: 'ended' })]]) });
    expect(renderHook(() => useSessionCall('term-1', false)).result.current.onCall).toBeUndefined();
    useSessionStore.setState({ sessions: new Map([['s1', session()]]) });
    vi.mocked(pageCanCall).mockReturnValue(false);
    try {
      expect(renderHook(() => useSessionCall('term-1', false)).result.current.onCall).toBeUndefined();
    } finally {
      vi.mocked(pageCanCall).mockReturnValue(true);
    }
  });
});

describe('pageRequester', () => {
  it('sends JSON to this page’s server with its cookie and no empty bearer, and reads the answer', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { callId: 'c' } }), { status: 201 }));
    const res = await pageRequester(fetchImpl as unknown as typeof fetch).request({
      method: 'POST', url: '/api/voice/call', headers: { Authorization: 'Bearer ', 'Content-Type': 'application/json' }, body: { sdp: 'x' },
    });
    expect(res).toEqual({ status: 201, data: { success: true, data: { callId: 'c' } } });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', body: '{"sdp":"x"}', headers: { 'Content-Type': 'application/json' } });
    expect(init.headers).not.toHaveProperty('Authorization');
  });
});

describe('DesktopCallPanel ＋ Add (Dec 8 2026)', () => {
  const chip = (key: string, state: 'ready' | 'failed') => ({ key, name: `${key}.png`, kind: null, state, id: null, message: null, preview: null, readyAt: null });

  it('offers ＋ Add and says how many things wait, while the CALL tab is not showing', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, callId: 'c1', startedAt: Date.now(), added: [chip('a', 'ready'), chip('b', 'ready'), chip('c', 'failed')] });
    render(<DesktopCallPanel />);
    const panel = screen.getByRole('region', { name: 'Call with KTS review' });
    expect(within(panel).getByRole('button', { name: '＋ Add' })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: /2 things go with your next question · 1 couldn’t be added/ })).toBeTruthy();
  });

  it('leaves both to the CALL tab while it shows, and says nothing while nothing is added', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, callId: 'c1', startedAt: Date.now(), added: [], transcriptShown: false });
    const { unmount } = render(<DesktopCallPanel />);
    expect(screen.queryByText(/with your next question/)).toBeNull();
    unmount();
    useVoiceCallStore.setState({ transcriptShown: true, added: [chip('a', 'ready')] });
    render(<DesktopCallPanel />);
    expect(screen.queryByRole('button', { name: '＋ Add' })).toBeNull();
    expect(screen.queryByText(/with your next question/)).toBeNull();
  });
});

// Dec 8 2026: Pause, and a finished call's ✕ hides the panel only.
describe('DesktopCallPanel: Pause and closing a finished call', () => {
  it('Pause / Resume beside Mute; paused, the status says so and Mute waits', async () => {
    const user = userEvent.setup();
    const togglePause = vi.fn(() => useVoiceCallStore.setState({ paused: !useVoiceCallStore.getState().paused }));
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), togglePause });
    render(<DesktopCallPanel />);
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(togglePause).toHaveBeenCalled();
    expect(screen.getByText(/^Paused · /)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Resume' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Mute' })).toBeDisabled();
  });

  it('the folded bot shows a paused call', () => {
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), paused: true, minimized: true });
    render(<DesktopCallPanel />);
    const pill = screen.getByRole('button', { name: /Paused/ });
    expect(pill.getAttribute('data-paused')).toBe('true');
    expect(pill.textContent).toBe('KTS review⏸');
  });

  it('a finished call whose panel was closed draws nothing (its CALL tab keeps the transcript)', () => {
    useVoiceCallStore.setState({ phase: 'ended', target: TARGET, panelClosed: true, lines: [{ role: 'you', text: 'hi', at: 1 }] });
    render(<DesktopCallPanel />);
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('DesktopCallPanel: Call AASC (Dec 9 2026)', () => {
  it('a call with no session offers no transcript link: there is no session tab to open', () => {
    useVoiceCallStore.setState({ phase: 'live', target: { sessionId: null, title: 'AASC' }, startedAt: Date.now(), lines: [{ role: 'central', text: 'Two sessions need you.', at: 1 }] });
    render(<DesktopCallPanel />);
    expect(screen.getByRole('region', { name: 'Call with AASC' })).toBeTruthy();
    expect(screen.getByText('Two sessions need you.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Open transcript/ })).toBeNull();
  });
});


describe('DesktopCallPanel: the session at work (Dec 9 2026)', () => {
  beforeEach(() => {
    localStorage.removeItem(CALL_SOUNDS_KEY);
    useCallSoundsStore.setState({ on: true });
  });

  it('marks the status while working and offers 🔔 to turn the call sounds off, kept in localStorage', async () => {
    const user = userEvent.setup();
    useVoiceCallStore.setState({ phase: 'live', target: TARGET, startedAt: Date.now(), sessionState: 'working' });
    const { rerender } = render(<DesktopCallPanel />);
    expect(screen.getByText(/· Working$/).getAttribute('data-thinking')).toBe('true');
    const bell = screen.getByRole('button', { name: 'Call sounds' });
    expect(bell).toHaveAttribute('aria-pressed', 'true');
    await user.click(bell);
    expect(bell).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem(CALL_SOUNDS_KEY)).toBe('off');
    useVoiceCallStore.setState({ muted: true });
    rerender(<DesktopCallPanel />);
    expect(screen.getByText(/^Muted · /).getAttribute('data-thinking')).toBeNull();
  });

  it('has no 🔔 once the call is over', () => {
    useVoiceCallStore.setState({ phase: 'ended', target: TARGET, lines: [] });
    render(<DesktopCallPanel />);
    expect(screen.queryByRole('button', { name: 'Call sounds' })).toBeNull();
  });
});
