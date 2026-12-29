// AgendaView.subtasks.test.tsx — tasks under tasks, any depth (Dec 19 2026): nesting, folds, + Subtask, the editor.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { AgendaTask } from '@/types';

import AgendaView from './AgendaView';
import AgendaTaskEditor, { AGENDA_EDITOR_MODAL } from '@/components/agenda/AgendaTaskEditor';
import { useAgendaStore } from '@/stores/agendaStore';
import { readAgendaPrefs, useAgendaViewStore } from '@/stores/agendaViewStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';

const NOW = new Date().toISOString();
const task = (id: string, over: Partial<AgendaTask> = {}): AgendaTask => ({
  id, title: `Task ${id}`, priority: 'medium', tags: [], completed: false, createdAt: NOW, updatedAt: NOW, ...over,
});
// a ─ b ─ c ─ d ─ e ─ f (six levels), plus x on its own.
const chain = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i, all) => task(id, i ? { parentId: all[i - 1] } : {}));
const actions = { fetchTasks: vi.fn(async () => {}), createTask: vi.fn(async () => true), updateTask: vi.fn(async () => true) };

function show(tasks: AgendaTask[], layout: 'list' | 'cards' = 'list') {
  useAgendaStore.setState({
    ...actions,
    tasks: new Map(tasks.map((t) => [t.id, t])),
    loading: false,
    loadError: false,
    filter: { search: '', priority: 'all', tag: 'all', showCompleted: false, sortBy: 'priority' },
  });
  useAgendaViewStore.setState({ board: false, layout });
  return render(<MemoryRouter><AgendaView /></MemoryRouter>);
}
const order = () => [...document.querySelectorAll('[data-task-id]')].map((el) => el.getAttribute('data-task-id'));
const card = (id: string) => document.querySelector(`[data-task-id="${id}"]`) as HTMLElement;

beforeEach(() => {
  localStorage.clear();
  Object.values(actions).forEach((fn) => fn.mockClear());
  useAgendaViewStore.setState({
    ...readAgendaPrefs(), draft: '', draftId: null, failedAdds: [], drafts: new Map(), dialogTaskId: null, subtaskOf: null, foldedTasks: new Set(),
  });
  useUiStore.setState({ activeModal: null, detailPanelMinimized: false });
  useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
});

describe('the nested list', () => {
  it('puts every subtask under its parent at any depth, indented to a cap of 4 levels', () => {
    show([task('x'), ...chain.slice().reverse()]);
    expect(order().filter((id) => id !== 'x')).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(card('a').dataset.depth).toBeUndefined();
    expect(card('c').dataset.depth).toBe('2');
    expect(card('f').dataset.depth).toBe('5');
    expect(card('f').dataset.indent).toBe('4');
  });

  it('shows done/total under a parent, every level counted', () => {
    show(chain.map((t) => (t.id === 'f' ? { ...t, completed: true } : t)));
    expect(within(card('a')).getByLabelText('1 of 5 subtasks done')).toBeTruthy();
    expect(within(card('e')).getByLabelText('1 of 1 subtasks done')).toBeTruthy();
    expect(card('f')).toBeNull(); // done tasks are hidden, still counted;
  });

  it('folds a parent with its whole subtree, and remembers it on this device', () => {
    show(chain);
    fireEvent.click(within(card('b')).getByRole('button', { name: 'Fold the subtasks of "Task b"' }));
    expect(order()).toEqual(['a', 'b']);
    expect(JSON.parse(localStorage.getItem('agenda-folded-tasks') ?? '[]')).toEqual(['b']);
    fireEvent.click(within(card('b')).getByRole('button', { name: 'Show the subtasks of "Task b"' }));
    expect(order()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('names the parent of a subtask in cards, where there is no indent', () => {
    show(chain.slice(0, 2), 'cards');
    expect(within(card('b')).getByText('↳ in “Task a”')).toBeTruthy();
  });
});

describe('+ Subtask', () => {
  it('adds the next task under the chosen one, until Top level is picked', async () => {
    show([task('a')]);
    fireEvent.click(within(card('a')).getByRole('button', { name: 'Add a subtask of "Task a"' }));
    expect(screen.getByText('Subtask of “Task a”')).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'New task' });
    fireEvent.change(box, { target: { value: 'Child' } });
    fireEvent.submit(box.closest('form') as HTMLFormElement);
    await vi.waitFor(() => expect(actions.createTask).toHaveBeenCalled());
    expect((actions.createTask.mock.calls[0] as unknown[])[0]).toMatchObject({ title: 'Child', parentId: 'a' });
    fireEvent.click(screen.getByRole('button', { name: 'Top level' }));
    expect(screen.queryByText('Subtask of “Task a”')).toBeNull();
  });
});

describe('the editor’s Subtask of', () => {
  it('offers every task but itself and its own subtasks, and saves the move', async () => {
    useAgendaStore.setState({ ...actions, tasks: new Map([...chain, task('x')].map((t) => [t.id, t])) });
    useUiStore.getState().openModal(AGENDA_EDITOR_MODAL);
    render(<AgendaTaskEditor task={chain[1]} />);
    const picker = screen.getByRole('combobox', { name: 'Subtask of' }) as HTMLSelectElement;
    expect([...picker.options].map((o) => o.value).sort()).toEqual(['', 'a', 'x']);
    fireEvent.change(picker, { target: { value: 'x' } });
    fireEvent.submit(picker.closest('form') as HTMLFormElement);
    await vi.waitFor(() => expect(actions.updateTask).toHaveBeenCalledWith('b', { parentId: 'x' }, { quiet: true }));
  });
});
