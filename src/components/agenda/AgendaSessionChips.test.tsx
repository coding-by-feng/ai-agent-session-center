// A task's linked sessions (Dec 2 2026): a live one opens its panel, an ended one its History entry, ✕ unlinks, and
// the read-only form has nothing to press.
import { describe, it, expect, beforeEach, vi } from 'vitest';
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
