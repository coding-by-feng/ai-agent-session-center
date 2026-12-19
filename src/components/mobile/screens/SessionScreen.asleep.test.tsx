// SessionScreen.asleep.test.tsx — plan D8 (Dec 19 2026): a session AASC put to sleep says "Asleep", and opening it on
// the phone wakes it once through the Mac's resume route, as the desktop detail panel does.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Session } from '@/types';

vi.mock('@/components/terminal/TerminalContainer', () => ({ default: () => <div data-testid="terminal-container" /> }));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
const requestSessionResume = vi.hoisted(() => vi.fn(async (id: string) => ({ ok: id.length > 0, message: 'Resuming' })));
vi.mock('@/lib/sessionActions', async (orig) => ({ ...(await orig<typeof import('@/lib/sessionActions')>()), requestSessionResume }));

import SessionScreen from './SessionScreen';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import { usePhoneNavStore, defaultStacks } from '@/stores/phoneNavStore';
import { __resetWakesForTest } from '@/hooks/useWakeAsleepSession';
import { phoneStatus } from '@/lib/chat/phoneStatus';
import { ASLEEP } from '@/lib/sessionStatusStyle';

function put(over: Partial<Session>) {
  useSessionStore.setState({
    sessions: new Map([['s1', {
      sessionId: 's1', title: 'web', projectName: 'web', status: 'idle', source: 'ssh', terminalId: 'term-1', cliSource: 'claude',
      startedAt: 0, lastActivityAt: 0, events: [], promptHistory: [], toolLog: [], responseLog: [], ...over,
    } as unknown as Session]]),
    selectedSessionId: null,
  });
}

beforeEach(() => {
  __resetWakesForTest();
  requestSessionResume.mockClear();
  useWsStore.setState({ snapshotReceived: true, connected: true });
  usePhoneNavStore.setState({ tab: 'sessions', stacks: { ...defaultStacks(), sessions: ['/sessions', '/sessions/s1/terminal'] } });
});

describe('an asleep session on the phone (plan D8)', () => {
  it('reads "Asleep", not the raw status word', () => {
    expect(phoneStatus(ASLEEP).label).toBe('Asleep');
  });

  it('opening it wakes it once, and says it is waking', () => {
    put({ asleepAt: 1_000 });
    const { rerender } = render(<SessionScreen sessionId="s1" segment="terminal" />);
    expect(requestSessionResume).toHaveBeenCalledTimes(1);
    expect(requestSessionResume.mock.calls[0][0]).toBe('s1');
    expect(screen.getByText(/Asleep · waking/)).toBeInTheDocument();
    rerender(<SessionScreen sessionId="s1" segment="terminal" />);
    expect(requestSessionResume).toHaveBeenCalledTimes(1);
  });

  it('an awake session is not resumed', () => {
    put({});
    render(<SessionScreen sessionId="s1" segment="terminal" />);
    expect(requestSessionResume).not.toHaveBeenCalled();
  });
});
