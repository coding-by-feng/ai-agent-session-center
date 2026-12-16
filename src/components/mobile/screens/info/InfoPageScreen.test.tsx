// InfoPageScreen.test.tsx — what a session's Info opens (AASC-46): each page
// mounts today's phone piece for that session, lazily. The pieces have their
// own tests; here they are stand-ins that show what they were given.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { afterEach } from 'vitest';
import type { Session } from '@/types';

vi.mock('@/components/session/NotesTab', () => ({ default: ({ sessionId }: { sessionId: string }) => <div data-testid="notes">{sessionId}</div> }));
vi.mock('@/components/session/QueueTab', () => ({
  default: ({ sessionId, terminalId, fullHeight }: { sessionId: string; terminalId: string; fullHeight: boolean }) => (
    <div data-testid="queue">{sessionId}:{terminalId}:{String(fullHeight)}</div>
  ),
}));
vi.mock('@/components/voice/CallHistory', () => ({
  default: ({ calls, sessionTitle }: { calls: { id: string }[]; sessionTitle: string }) => <div data-testid="calls">{sessionTitle}:{calls.map((c) => c.id).join(',')}</div>,
}));
vi.mock('@/components/session/AiPopupHistory', () => ({ default: ({ sessionId }: { sessionId: string }) => <div data-testid="popups">{sessionId}</div> }));

import InfoPageScreen from './InfoPageScreen';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';

beforeEach(() => {
  useWsStore.setState({ snapshotReceived: true });
  useSessionStore.setState({
    sessions: new Map([['s1', { sessionId: 's1', title: 'web', projectName: 'web', projectPath: '/w/web', status: 'idle', terminalId: 'term-1' } as unknown as Session]]),
  });
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('InfoPageScreen', () => {
  it.each([
    ['notes', 'Notes', 's1'],
    ['queue', 'Queue', 's1:term-1:true'],
    ['popups', 'AI popups', 's1'],
  ] as const)('shows %s for the session', async (page, title, shows) => {
    render(<InfoPageScreen sessionId="s1" page={page} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(title);
    expect((await screen.findByTestId(page)).textContent).toBe(shows);
  });

  it('lists the session’s saved calls, or says there are none (Dec 15 2026)', async () => {
    const call = { id: 'call_1', sessionId: 's1', title: 'web', device: 'remote', startedAt: 1, endedAt: 2, endReason: 'hangup', reviewedAt: null };
    const fetchMock = vi.fn(async (url: string) => (String(url) === '/api/voice/calls?sessionId=s1'
      ? new Response(JSON.stringify({ success: true, data: { calls: [call] } }), { status: 200 })
      : new Response('{}', { status: 404 })));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(<InfoPageScreen sessionId="s1" page="calls" />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Calls');
    expect((await screen.findByTestId('calls')).textContent).toBe('web:call_1');
    unmount();
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true, data: { calls: [] } }), { status: 200 }));
    render(<InfoPageScreen sessionId="s1" page="calls" />);
    expect(await screen.findByText('No saved calls')).toBeTruthy();
  });

  it('says the session is gone when it isn’t here', () => {
    render(<InfoPageScreen sessionId="nope" page="notes" />);
    expect(screen.getByText('This session isn’t here')).toBeTruthy();
  });
});
