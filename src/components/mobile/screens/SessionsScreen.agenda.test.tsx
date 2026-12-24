// SessionsScreen.agenda.test.tsx — the Sessions bar's Agenda button (Dec 5 2026): it shows the open-task count,
// opens the phone Agenda on the Sessions stack (Back returns to Sessions), and reads the tasks once per visit
// even when that read fails (it once re-armed itself and looped). Every fetch is a stub.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('./CliLoginBanner', () => ({ default: () => null }));
vi.mock('@/lib/sessionRefresh', () => ({ refreshSessionList: vi.fn(async () => true) }));
vi.mock('@/hooks/useKnownProjects', () => ({ useKnownProjects: () => [], useRankedProjects: () => [] }));

vi.mock('@/hooks/useCalledSessions', () => ({ useCalledSessions: () => new Set() }));
import SessionsScreen from './SessionsScreen';
import { useAgendaStore } from '@/stores/agendaStore';
import { useCentralFeatureStore } from '@/stores/centralFeatureStore';
import { usePhoneNavStore, defaultStacks } from '@/stores/phoneNavStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useWsStore } from '@/stores/wsStore';
import type { AgendaTask } from '@/types/agenda';

const task = (id: string, completed: boolean): AgendaTask => ({
  id, title: id, priority: 'medium', tags: [], completed, createdAt: '2026-12-05T00:00:00Z', updatedAt: '2026-12-05T00:00:00Z',
});

const agendaCalls = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/agenda')).length;

beforeEach(() => {
  useCentralFeatureStore.setState({ on: true });
  useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
  useWsStore.setState({ snapshotReceived: true, connected: true, hiddenCount: 0 });
  usePhoneNavStore.setState({ tab: 'sessions', stacks: defaultStacks() });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Sessions bar: Agenda', () => {
  it('shows the open-task count and opens the Agenda on the Sessions stack', () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    useAgendaStore.setState({ loaded: true, loading: false, tasks: new Map([['a', task('a', false)], ['b', task('b', true)]]) });
    render(<SessionsScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Agenda, 1 open task' }));
    const { tab, stacks } = usePhoneNavStore.getState();
    expect(tab).toBe('sessions');
    expect(stacks.sessions[stacks.sessions.length - 1]).toBe('/more/agenda');
  });

  it('reads the tasks once when they were never loaded, even when the read fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    useAgendaStore.setState({ loaded: false, loading: false, tasks: new Map() });
    render(<SessionsScreen />);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(agendaCalls()).toBe(1);
    expect(screen.getByRole('button', { name: 'Agenda' })).toBeTruthy();
  });
});

// Dec 9 2026: the bar is balanced: the computer and Agenda on the left, Search, ⋯ and ＋ on the right (＋ last).
describe('Sessions bar: layout', () => {
  it('puts Agenda after the computer button, on the left; the right ends with New session', () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    useAgendaStore.setState({ loaded: true, loading: false, tasks: new Map([['a', task('a', false)]]) });
    const { container } = render(<SessionsScreen />);
    const agenda = screen.getByRole('button', { name: 'Agenda, 1 open task' });
    const title = container.querySelector('header h1');
    expect(title).toBeTruthy();
    // Agenda comes before the title, so it sits on the bar's left.
    expect(agenda.compareDocumentPosition(title!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const search = screen.getByRole('button', { name: 'Search' });
    const plus = screen.getByRole('button', { name: 'New session' });
    expect(title!.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(search.compareDocumentPosition(plus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(search.parentElement?.lastElementChild).toBe(plus);
  });
});

