// A task's linked sessions (Dec 2 2026): a live one opens its panel, an ended one its History entry, ✕ unlinks, and
// the read-only form has nothing to press.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { AgendaTask, Session } from '@/types';
import AgendaSessionChips from './AgendaSessionChips';
import { historySessionUrl } from '@/lib/agendaSessionLinks';
import { useAgendaStore } from '@/stores/agendaStore';
import { useSessionStore } from '@/stores/sessionStore';

const openSessionPanel = vi.fn();
vi.mock('@/lib/liveSession', () => ({ openSessionPanel: (id: string) => openSessionPanel(id) }));

const task: AgendaTask = {
  id: 'a', title: 'Fix chip', priority: 'medium', tags: [], completed: false, createdAt: 'c', updatedAt: 'u',
  sessions: [
    { sessionId: 'live', title: 'Old name', linkedAt: 'x' },
    { sessionId: 'gone', title: 'Release 2.10.90', linkedAt: 'y' },
  ],
};

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.pathname + l.search}</p>;
}

function show(t: AgendaTask, readOnly = false) {
  return render(
    <MemoryRouter initialEntries={['/agenda']}>
      <Routes>
        <Route path="*" element={<><AgendaSessionChips task={t} readOnly={readOnly} /><Where /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

const unlinkSession = vi.fn(async () => true);

beforeEach(() => {
  openSessionPanel.mockReset();
  unlinkSession.mockClear();
  useAgendaStore.setState({ unlinkSession });
  useSessionStore.setState({
    sessions: new Map([['live', { sessionId: 'live', title: 'Plan usage fix', status: 'working' } as unknown as Session]]),
  });
});

describe('AgendaSessionChips', () => {
  it('draws nothing for a task with no links', () => {
    const { container } = show({ ...task, sessions: undefined });
    expect(container.querySelector('ul')).toBeNull();
  });

  it('a live session shows its name now and opens its panel', () => {
    show(task);
    fireEvent.click(screen.getByRole('button', { name: 'Plan usage fix' }));
    expect(openSessionPanel).toHaveBeenCalledWith('live');
  });

  it('an ended session keeps the name it was linked with and opens its History entry', () => {
    show(task);
    fireEvent.click(screen.getByRole('button', { name: 'Release 2.10.90 (ended)' }));
    expect(openSessionPanel).not.toHaveBeenCalled();
    expect(screen.getByTestId('where').textContent).toBe('/history?session=gone');
  });

  // Dec 18 2026: a busy or waiting session says so beside its name; an idle one stays plain.
  it('shows a live session\'s status only when it is busy or waiting on the person', () => {
    const first = show(task);
    expect(screen.getByText('working')).toBeTruthy();
    first.unmount();
    useSessionStore.setState({ sessions: new Map([['live', { sessionId: 'live', title: 'Plan usage fix', status: 'approval' } as unknown as Session]]) });
    show(task);
    expect(screen.getByText('needs approval')).toBeTruthy();
  });

  it('an idle session shows no status word', () => {
    useSessionStore.setState({ sessions: new Map([['live', { sessionId: 'live', title: 'Plan usage fix', status: 'idle' } as unknown as Session]]) });
    const { container } = show(task);
    expect(container.querySelector('[data-session-status]')).toBeNull();
  });

  it('✕ unlinks that one session', () => {
    show(task);
    fireEvent.click(screen.getByRole('button', { name: 'Unlink Release 2.10.90' }));
    expect(unlinkSession).toHaveBeenCalledWith('a', 'gone');
  });

  it('read-only: the names, and nothing to press', () => {
    show(task, true);
    expect(screen.getByText('Plan usage fix')).toBeTruthy();
    expect(screen.getByText('Release 2.10.90 (ended)')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('builds the History link with the id escaped', () => {
    expect(historySessionUrl('a b/c')).toBe('/history?session=a%20b%2Fc');
  });
});

// Another paired computer's session (Dec 8 2026): named with its computer, opened in this window's panel while the
// last check lists it, muted and inert otherwise; ✕ names the computer.
const showRemoteSession = vi.fn();
vi.mock('@/components/session/showRemoteSession', () => ({
  showRemoteSession: (...a: unknown[]) => showRemoteSession(...a),
}));

describe('AgendaSessionChips: another computer\'s session', () => {
  const AIR = '0b1c2d3e-0000-4000-8000-00000000a1a1';
  const remoteTask: AgendaTask = {
    ...task,
    sessions: [{ sessionId: 's1', title: 'Exmouth Development', computerId: AIR, computer: 'MacBook-Air', linkedAt: 'x' }],
  };
  const saved = (window as { electronAPI?: unknown }).electronAPI;

  beforeEach(async () => {
    showRemoteSession.mockReset();
    (window as { electronAPI?: unknown }).electronAPI = { remotes: {} };
    const { useRemoteChecksStore } = await import('@/stores/remoteChecksStore');
    useRemoteChecksStore.setState({ computers: [], checks: {} });
  });
  afterEach(() => { (window as { electronAPI?: unknown }).electronAPI = saved; });

  async function online(title = 'Exmouth Dev (renamed)') {
    const { useRemoteChecksStore } = await import('@/stores/remoteChecksStore');
    useRemoteChecksStore.setState({
      computers: [{ id: AIR, name: 'MacBook-Air', status: 'active' } as never],
      checks: { [AIR]: { check: { state: 'online', via: 'lan', sharedSessions: 1, needsYou: 0, message: null, sessions: [{ id: 's1', title, status: 'working', agent: 'claude', lastActivityAt: 1 }] } as never, at: Date.now() } },
    });
  }

  it('listed by its computer: names both, and opens it in this window\'s panel', async () => {
    await online();
    show(remoteTask);
    fireEvent.click(screen.getByRole('button', { name: 'Exmouth Dev (renamed) · MacBook-Air' }));
    expect(showRemoteSession).toHaveBeenCalledWith(AIR, 'MacBook-Air', 's1');
    expect(openSessionPanel).not.toHaveBeenCalled();
  });

  it('not listed: the linked name, "(not reachable)", and pressing it opens nothing', () => {
    show(remoteTask);
    const chip = screen.getByRole('button', { name: 'Exmouth Development · MacBook-Air (not reachable)' });
    expect(chip.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(chip);
    expect(showRemoteSession).not.toHaveBeenCalled();
    expect(screen.getByTestId('where').textContent).toBe('/agenda');
  });

  it('✕ unlinks it by session and computer, never this computer\'s session with the same id', async () => {
    await online();
    show(remoteTask);
    fireEvent.click(screen.getByRole('button', { name: 'Unlink Exmouth Dev (renamed)' }));
    expect(unlinkSession).toHaveBeenCalledWith('a', 's1', AIR);
  });
});
