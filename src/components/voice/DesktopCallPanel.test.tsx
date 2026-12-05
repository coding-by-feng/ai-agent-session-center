// DesktopCallPanel.test.tsx — the desktop call panel and the toolbar's 📞 rule (Dec 2 2026). No real microphone,
// peer or server: the store's actions are replaced.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session } from '@/types';
import DesktopCallPanel from './DesktopCallPanel';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useSessionCall } from '@/hooks/useSessionCall';
import { pageCanCall, pageRequester } from '@/lib/voice/desktopCall';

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
  useVoiceCallStore.setState({ phase: 'idle', target: null, callId: null, message: null, muted: false, startedAt: null, lines: [], sessionState: null });
});

describe('DesktopCallPanel', () => {
  it('the called session’s agent mark leads the title and its own lines; none for an unknown session', () => {
    useSessionStore.setState({ sessions: new Map([['s1', session({ cliSource: 'codex' })]]) });
    useVoiceCallStore.setState({
      phase: 'live', target: TARGET, startedAt: Date.now(),
      lines: [{ role: 'you', text: 'run the tests' }, { role: 'central', text: 'All 12 tests pass.' }],
    });
    const { unmount } = render(<DesktopCallPanel />);
    const panel = screen.getByRole('region', { name: 'Call with KTS review' });
    const marks = within(panel).getAllByRole('img', { name: 'Codex' });
    expect(marks).toHaveLength(2);
    expect(marks[0].nextElementSibling?.tagName).toBe('H2');
    const items = within(panel).getAllByRole('listitem');
    expect(items[1].contains(marks[1])).toBe(true);
    expect(within(items[0]).queryByRole('img')).toBeNull();
    unmount();
    useSessionStore.setState({ sessions: new Map() });
    render(<DesktopCallPanel />);
    expect(within(screen.getByRole('region', { name: 'Call with KTS review' })).queryByRole('img')).toBeNull();
  });

  it('shows a live call: the session’s name, state, its replies under its name, Mute and End', async () => {
    const user = userEvent.setup();
    const end = vi.fn();
    const toggleMute = vi.fn();
    useVoiceCallStore.setState({
      phase: 'live', target: TARGET, startedAt: Date.now(), sessionState: 'working', end, toggleMute,
      lines: [{ role: 'you', text: 'run the tests' }, { role: 'central', text: 'All 12 tests pass.' }],
    });
    render(<DesktopCallPanel />);
    const panel = screen.getByRole('region', { name: 'Call with KTS review' });
    expect(within(panel).getByText(/^Live · 0:0\d · Working$/)).toBeTruthy();
    expect(within(panel).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Yourun the tests', 'KTS reviewAll 12 tests pass.']);
    await user.click(within(panel).getByRole('button', { name: 'Mute' }));
    await user.click(within(panel).getByRole('button', { name: 'End call' }));
    expect(toggleMute).toHaveBeenCalled();
    expect(end).toHaveBeenCalled();
    // Portaled to <body>, so no column paints over it.
    expect(panel.parentElement).toBe(document.body);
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
