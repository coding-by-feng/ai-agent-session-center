// RailCalls.test.tsx — the rail's CALLS section, its 📞N heading button and the 📞 card mark (Dec 24 2026,
// voice-ui-spec Parts 3 and 4). The store is seeded directly: no microphone, socket or server.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { Session } from '@/types';
import { useVoiceCallStore, resetVoiceCallsForTests, type DesktopCall } from '@/stores/voiceCallStore';
import { useUiStore } from '@/stores/uiStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useAlertConfigStore } from '@/stores/alertConfigStore';
import { DEFAULT_ALERT_CONFIG } from '@/lib/attention';

const openCallSession = vi.fn();
vi.mock('@/lib/voice/openCallSession', () => ({ openCallSession: (...a: unknown[]) => openCallSession(...a) }));

import RailCallsFrame from './RailCallsFrame';
import RailCallsButton from './RailCallsButton';
import SessionCallMark from './SessionCallMark';

const call = (key: string, sessionId: string | null, over: Partial<DesktopCall> = {}): DesktopCall => ({
  key, callId: `c-${key}`, target: { sessionId, title: sessionId ?? 'AASC' }, phase: 'live', message: null, muted: false,
  paused: false, pausedAt: null, startedAt: Date.now() - 68_000, lines: [], sessionState: null, waiting: null, centralId: null,
  added: [], endedAt: null, panelClosed: false, changedAt: 0, ...over,
});
const session = (id: string, over: Partial<Session> = {}): Session =>
  ({ sessionId: id, title: id, status: 'idle', lastActivityAt: 1, events: [], promptHistory: [], ...over }) as unknown as Session;

const switchTo = vi.fn(async () => {});
const togglePause = vi.fn();
const end = vi.fn();

function seed(calls: DesktopCall[]) {
  useVoiceCallStore.setState({ calls: Object.fromEntries(calls.map((c) => [c.key, c])), currentKey: calls[0]?.key ?? null, switchTo, togglePause, end });
}

beforeEach(() => {
  resetVoiceCallsForTests();
  switchTo.mockClear();
  togglePause.mockClear();
  end.mockClear();
  openCallSession.mockClear();
  useUiStore.setState({ callFocusOpen: false });
  useSessionStore.setState({ sessions: new Map() });
  useAlertConfigStore.setState({ config: DEFAULT_ALERT_CONFIG } as never);
});
afterEach(() => {
  useVoiceCallStore.setState({
    switchTo: useVoiceCallStore.getInitialState().switchTo,
    togglePause: useVoiceCallStore.getInitialState().togglePause,
    end: useVoiceCallStore.getInitialState().end,
  });
  resetVoiceCallsForTests();
});

describe('RailCallsFrame', () => {
  it('says it lists the calls in this window (another window’s or the phone’s are not here)', () => {
    seed([call('a', 's-a')]);
    const { container } = render(<RailCallsFrame />);
    expect(container.querySelector('[title^="Calls in this window"]')).toBeTruthy();
    expect(container.innerHTML).not.toMatch(/every voice call/);
  });

  it('with ten calls stays compact: live and waiting rows, the rest in "+7 paused", opened on click and remembered', () => {
    const many = [
      call('live', 's-live'),
      call('w1', 's-w1', { paused: true, waiting: 'input' }),
      call('w2', 's-w2', { paused: true, waiting: 'approval' }),
      ...Array.from({ length: 7 }, (_v, i) => call(`p${i}`, `s-p${i}`, { paused: true, pausedAt: Date.now() - 60_000 })),
    ];
    seed(many);
    useUiStore.setState({ railCallsExpanded: false });
    const { unmount } = render(<RailCallsFrame />);
    const list = screen.getByRole('list', { name: 'Calls' });
    expect(within(list).getAllByRole('button', { name: /Go to this call/ })).toHaveLength(3);
    const more = screen.getByRole('button', { name: '+7 paused' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(within(list).getAllByRole('button', { name: /Go to this call/ })).toHaveLength(10);
    expect(screen.getByRole('button', { name: 'Fewer' }).getAttribute('aria-expanded')).toBe('true');
    expect(localStorage.getItem('rail-calls-expanded')).toBe('1');
    unmount();
    render(<RailCallsFrame />);
    expect(within(screen.getByRole('list', { name: 'Calls' })).getAllByRole('button', { name: /Go to this call/ })).toHaveLength(10);
    useUiStore.getState().setRailCallsExpanded(false);
  });

  // Code review (Dec 24 2026): a finished call kept the frame mounted, its 1 s clock running for good.
  it('a call ended long ago draws nothing and runs no clock', () => {
    vi.useFakeTimers();
    try {
      seed([call('a', 's-a', { phase: 'ended', endedAt: Date.now() - 60_000 })]);
      const { container } = render(<RailCallsFrame />);
      expect(container.innerHTML).toBe('');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a call that just ended keeps its row a few seconds, then the frame and its clock go', () => {
    vi.useFakeTimers();
    try {
      seed([call('a', 's-a', { phase: 'ended', endedAt: Date.now() })]);
      render(<RailCallsFrame />);
      expect(screen.getByRole('list', { name: 'Calls' })).toBeTruthy();
      act(() => { vi.advanceTimersByTime(5_000); });
      expect(screen.queryByRole('list', { name: 'Calls' })).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows nothing without calls, and hides while the focus panel is open', () => {
    const { rerender } = render(<RailCallsFrame />);
    expect(screen.queryByRole('list', { name: 'Calls' })).toBeNull();
    seed([call('a', 's-a')]);
    rerender(<RailCallsFrame />);
    expect(screen.getByRole('list', { name: 'Calls' })).toBeTruthy();
    useUiStore.setState({ callFocusOpen: true });
    rerender(<RailCallsFrame />);
    expect(screen.queryByRole('list', { name: 'Calls' })).toBeNull();
  });

  it('one row per call with its own state; the header counts what waits', () => {
    seed([
      call('a', 's-a'),
      call('b', 's-b', { paused: true, pausedAt: Date.now() - 4 * 60_000 - 1_000 }),
      call('c', 's-c', { paused: true, pausedAt: Date.now(), waiting: 'approval' }),
    ]);
    render(<RailCallsFrame />);
    const rows = within(screen.getByRole('list', { name: 'Calls' })).getAllByRole('listitem');
    // The live call, then what waits on you, then the paused (Dec 24 2026: no cap on calls, so order matters).
    expect(rows.map((r) => r.getAttribute('data-kind'))).toEqual(['live', 'approval', 'paused']);
    expect(within(rows[0]).getByText(/^● 1:0\d$/)).toBeTruthy();
    expect(within(rows[1]).getByText('Needs your OK')).toBeTruthy();
    expect(within(rows[2]).getByText('⏸ paused 4 min')).toBeTruthy();
    expect(screen.getByText('1 waiting')).toBeTruthy();
  });

  it('a row click switches to the call and opens its CALL tab; [Handle] opens the session without switching', () => {
    seed([call('a', 's-a'), call('c', 's-c', { paused: true, waiting: 'input' })]);
    render(<RailCallsFrame />);
    fireEvent.click(screen.getByRole('button', { name: /^s-a · .*Go to this call$/ }));
    expect(switchTo).toHaveBeenCalledWith('a');
    expect(openCallSession).toHaveBeenCalledWith('s-a', 'call');
    switchTo.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Handle what s-c asks' }));
    expect(openCallSession).toHaveBeenLastCalledWith('s-c', 'terminal');
    expect(switchTo).not.toHaveBeenCalled();
  });

  it('▶ resumes a paused call, ⏸ pauses the live one, ✕ ends that call', () => {
    seed([call('a', 's-a'), call('b', 's-b', { paused: true })]);
    render(<RailCallsFrame />);
    fireEvent.click(screen.getByRole('button', { name: 'Pause call with s-a' }));
    expect(togglePause).toHaveBeenCalledWith('a');
    fireEvent.click(screen.getByRole('button', { name: 'Resume call with s-b' }));
    expect(switchTo).toHaveBeenCalledWith('b');
    fireEvent.click(screen.getByRole('button', { name: 'End call with s-b' }));
    expect(end).toHaveBeenCalledWith('b');
  });

  it('an ended call keeps its row for a few seconds, without actions', () => {
    seed([call('a', 's-a', { phase: 'ended', endedAt: Date.now() })]);
    render(<RailCallsFrame />);
    const row = within(screen.getByRole('list', { name: 'Calls' })).getByRole('listitem');
    expect(row.getAttribute('data-kind')).toBe('ended');
    expect(within(row).queryByRole('button', { name: /End call/ })).toBeNull();
  });
});

describe('RailCallsButton', () => {
  it('counts the calls, turns amber while a call or a pinned session waits, and opens the focus panel', () => {
    const { rerender } = render(<RailCallsButton />);
    const btn = () => screen.getByTestId('rail-calls-button');
    expect(btn().getAttribute('data-tone')).toBe('none');
    // No calls: the icon alone (a square 28px control in the rail heading), no "0".
    expect(btn().textContent).toBe('');
    seed([call('a', 's-a'), call('b', 's-b', { paused: true })]);
    rerender(<RailCallsButton />);
    expect(btn().textContent).toBe('2');
    expect(btn().getAttribute('data-tone')).toBe('calls');
    useSessionStore.setState({ sessions: new Map([['p', session('p', { pinned: true, status: 'approval' } as Partial<Session>)]]) });
    rerender(<RailCallsButton />);
    expect(btn().getAttribute('data-tone')).toBe('waiting');
    fireEvent.click(btn());
    expect(useUiStore.getState().callFocusOpen).toBe(true);
  });

  it('a big count reads 9+ on the badge; its name keeps the number', () => {
    seed(Array.from({ length: 12 }, (_v, i) => call(`k${i}`, `s-${i}`, { paused: i > 0 })));
    render(<RailCallsButton />);
    const btn = screen.getByTestId('rail-calls-button');
    expect(btn.textContent).toBe('9+');
    expect(btn.getAttribute('aria-label')).toMatch(/^Calls: 12\b/);
  });
});

describe('SessionCallMark', () => {
  it('green live, grey paused, amber waiting (flashing at Loud); none without a call', () => {
    const s = session('s-a');
    const { rerender, container } = render(<SessionCallMark session={s} />);
    expect(container.firstChild).toBeNull();
    seed([call('a', 's-a')]);
    rerender(<SessionCallMark session={s} />);
    expect(screen.getByTestId('session-call-mark').getAttribute('data-tone')).toBe('live');
    seed([call('a', 's-a', { paused: true })]);
    rerender(<SessionCallMark session={s} />);
    expect(screen.getByTestId('session-call-mark').getAttribute('data-tone')).toBe('paused');
    seed([call('a', 's-a', { waiting: 'approval' })]);
    rerender(<SessionCallMark session={{ ...s, alertLevel: 'loud' } as Session} />);
    const mark = screen.getByTestId('session-call-mark');
    expect(mark.getAttribute('data-tone')).toBe('waiting');
    expect(mark.getAttribute('data-flash')).toBe('true');
    rerender(<SessionCallMark session={{ ...s, alertLevel: 'silent' } as Session} />);
    expect(screen.getByTestId('session-call-mark').getAttribute('data-tone')).toBe('plain');
  });

  it('a click goes to that call and does not reach the card', () => {
    seed([call('a', 's-a', { paused: true })]);
    const onCard = vi.fn();
    render(<button type="button" onClick={onCard}><SessionCallMark session={session('s-a')} /></button>);
    fireEvent.click(screen.getByTestId('session-call-mark'));
    expect(switchTo).toHaveBeenCalledWith('a');
    expect(onCard).not.toHaveBeenCalled();
  });

  it('a Call AASC call shows on the answering central’s card', () => {
    seed([call('v', null, { centralId: 'g1' })]);
    render(<SessionCallMark session={session('card-g1', { central: { centralId: 'g1' } } as Partial<Session>)} />);
    expect(screen.getByTestId('session-call-mark')).toBeTruthy();
  });
});
