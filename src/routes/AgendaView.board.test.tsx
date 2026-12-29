// AgendaView.board.test.tsx — the four columns (Dec 29 2026): what opens, what each card says, and every way to move one.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { AgendaTask, Session } from '@/types';
import { useAgendaStore } from '@/stores/agendaStore';
import { AGENDA_VIEW_KEY, readAgendaPrefs, useAgendaViewStore } from '@/stores/agendaViewStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import AgendaView from './AgendaView';

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const DAY = 24 * 60;
const task = (id: string, over: Partial<AgendaTask> = {}): AgendaTask => ({
  id, title: `Task ${id}`, priority: 'medium', tags: [], completed: false, createdAt: ago(DAY), updatedAt: ago(DAY), ...over,
});
const session = (id: string, status: Session['status']): Session =>
  ({ sessionId: id, title: id, projectName: 'p', status, events: [], promptHistory: [] }) as unknown as Session;
const link = (sessionId: string) => ({ sessionId, title: sessionId, linkedAt: ago(1) });
const actions = { fetchTasks: vi.fn(async () => {}), setColumn: vi.fn(async () => {}), toggleTask: vi.fn(async () => {}), setFocused: vi.fn(async () => {}) };

function show(tasks: AgendaTask[]) {
  useAgendaStore.setState({
    ...actions, tasks: new Map(tasks.map((t) => [t.id, t])), loading: false, loadError: false,
    filter: { search: '', priority: 'all', tag: 'all', showCompleted: false, sortBy: 'priority' },
  });
  return render(<MemoryRouter><AgendaView /></MemoryRouter>);
}
const column = (name: string) => screen.getByRole('region', { name: new RegExp(`^${name},`) });
const idsIn = (name: string) => [...column(name).querySelectorAll('[data-task-id]')].map((el) => el.getAttribute('data-task-id'));
const card = (id: string) => document.querySelector(`[data-task-id="${id}"]`) as HTMLElement;

beforeEach(() => {
  localStorage.clear();
  Object.values(actions).forEach((fn) => fn.mockClear());
  useAgendaViewStore.setState({ ...readAgendaPrefs(), draft: '', draftId: null, failedAdds: [], drafts: new Map(), dialogTaskId: null, subtaskOf: null });
  useUiStore.setState({ activeModal: null, detailPanelMinimized: false });
  useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
});

describe('opening', () => {
  it('is the board, also for someone who used Cards before', () => {
    localStorage.setItem(AGENDA_VIEW_KEY, JSON.stringify({ layout: 'cards', quick: 'all' }));
    expect(readAgendaPrefs()).toMatchObject({ board: true, layout: 'cards' });
    show([task('p')]);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Pending1', 'Working0', 'Reviewing0', 'Shipped0']);
  });
  it('Cards and List are one press away, and stay chosen', () => {
    show([task('p')]);
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(screen.queryByRole('region', { name: /^Working,/ })).toBeNull();
    expect(readAgendaPrefs()).toMatchObject({ board: false, layout: 'list' });
    fireEvent.click(screen.getByRole('button', { name: 'Board view' }));
    expect(column('Working')).toBeTruthy();
  });
});

describe('what the cards say', () => {
  it('puts each task in its column, Focus first, with no Focus section over the board', () => {
    show([task('p'), task('f', { focusedAt: ago(1), priority: 'low' }), task('w', { startedAt: ago(5) }), task('r', { startedAt: ago(9), reviewAt: ago(2) }), task('s', { completed: true, completedAt: ago(5) })]);
    expect(idsIn('Pending')).toEqual(['f', 'p']);
    expect(idsIn('Working')).toEqual(['w']);
    expect(idsIn('Reviewing')).toEqual(['r']);
    expect(idsIn('Shipped')).toEqual(['s']);
    expect(screen.queryByRole('region', { name: 'Focus' })).toBeNull();
    expect(within(card('f')).getByRole('img', { name: 'In Focus' })).toBeTruthy();
  });
  it('says what is happening to a started task, once', () => {
    useSessionStore.setState({ sessions: new Map([['live', session('live', 'working')], ['ask', session('ask', 'approval')]]) });
    show([
      task('a', { startedAt: ago(12), sessions: [link('live')] }), task('b', { startedAt: ago(12), sessions: [link('ask')] }),
      task('c', { startedAt: ago(18 * DAY) }), task('d', { startedAt: ago(3), statusNote: 'which plan?' }),
      task('e', { startedAt: ago(3), reviewAt: ago(1), statusNote: 'try the drag' }),
    ]);
    expect(within(card('a')).getAllByText(/working/i).map((el) => el.textContent)).toEqual(['Working · 12m']);
    expect(card('b').textContent).toContain('Needs you: approval');
    expect(card('c').textContent).toContain('18 d, no session on it');
    expect(card('d').textContent).toContain('Needs you: which plan?');
    expect(card('e').textContent).toContain('Check: try the drag');
  });
  it('folds what shipped over a week ago', () => {
    show([task('new', { completed: true, completedAt: ago(5) }), task('old', { completed: true, completedAt: ago(20 * DAY) })]);
    expect(idsIn('Shipped')).toEqual(['new']);
    fireEvent.click(screen.getByRole('button', { name: /Older \(1\)/ }));
    expect(idsIn('Shipped')).toEqual(['new', 'old']);
  });
  it('keeps subtasks inside the card: the open ones first, all on request', () => {
    show([task('p'), ...['1', '2', '3', '4'].map((n) => task(n, { parentId: 'p' })), task('5', { parentId: 'p', completed: true })]);
    expect(idsIn('Pending')).toEqual(['p']);
    const list = within(card('p'));
    expect(list.getAllByRole('checkbox')).toHaveLength(3);
    expect(card('p').textContent).toContain('1 of 5 subtasks done');
    fireEvent.click(list.getByRole('button', { name: 'Show all' }));
    expect(list.getAllByRole('checkbox')).toHaveLength(5);
    fireEvent.click(list.getByRole('checkbox', { name: 'Mark "Task 4" as complete' }));
    expect(actions.toggleTask).toHaveBeenCalledWith('4');
  });
});

describe('narrowing', () => {
  it('Focus only keeps the focused tasks; clearing brings the rest back', () => {
    show([task('p'), task('f', { focusedAt: ago(1) })]);
    fireEvent.click(screen.getByRole('button', { name: 'Focus only' }));
    expect(idsIn('Pending')).toEqual(['f']);
    act(() => useAgendaStore.setState({ tasks: new Map([['p', task('p')]]) }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(idsIn('Pending')).toEqual(['p']);
  });
  it('a tag chosen in List is still shown, so it can be cleared', () => {
    show([task('p', { tags: ['ops'] })]);
    expect(screen.queryByRole('combobox', { name: 'Tag' })).toBeNull();
    act(() => useAgendaStore.getState().setFilter({ tag: 'ops' }));
    expect(screen.getByRole('combobox', { name: 'Tag' })).toBeTruthy();
  });
});

describe('moving a card', () => {
  const three = () => show([task('p'), task('w', { startedAt: ago(5) }), task('r', { startedAt: ago(9), reviewAt: ago(2) }), task('s', { completed: true, completedAt: ago(5) })]);
  it('by its arrow, ✓ and ←', () => {
    three();
    fireEvent.click(screen.getByRole('button', { name: 'Move "Task p" to Working' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move "Task w" to Reviewing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move "Task r" to Shipped' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move "Task r" back to Working' }));
    expect(actions.setColumn.mock.calls).toEqual([['p', 'working'], ['w', 'reviewing'], ['r', 'shipped'], ['r', 'working']]);
  });
  it('by ⋯ → Move to, the current column ticked', () => {
    three();
    fireEvent.click(within(card('s')).getByRole('button', { name: 'More' }));
    const menu = screen.getByRole('menu', { name: 'Actions for "Task s"' });
    expect(within(menu).getByRole('menuitemradio', { name: 'Shipped' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Pending' }));
    expect(actions.setColumn).toHaveBeenCalledWith('s', 'pending');
  });
  it('by the keyboard on ⠿, stopping at the ends', () => {
    three();
    const grip = (id: string) => within(card(id)).getByRole('button', { name: `Move "Task ${id}"` });
    fireEvent.keyDown(grip('p'), { key: 'ArrowLeft' });
    expect(actions.setColumn).not.toHaveBeenCalled();
    fireEvent.keyDown(grip('w'), { key: 'ArrowRight' });
    expect(actions.setColumn).toHaveBeenCalledWith('w', 'reviewing');
    expect(screen.getByRole('status')).toHaveTextContent('Moved "Task w" to Reviewing');
  });
  it('by dragging ⠿ over a column; Esc cancels, and its own column changes nothing', () => {
    three();
    let over = 'Reviewing';
    document.elementFromPoint = () => column(over);
    const drag = (id: string, last?: () => void) => {
      fireEvent.pointerDown(card(id).querySelector('[data-drag-handle]') as HTMLElement, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
      const board = column('Pending').parentElement as HTMLElement;
      fireEvent.pointerMove(board, { pointerId: 1, clientX: 300, clientY: 40 });
      fireEvent.pointerMove(board, { pointerId: 1, clientX: 320, clientY: 40 });
      last?.();
      fireEvent.pointerUp(board, { pointerId: 1, clientX: 320, clientY: 40 });
    };
    drag('p', () => fireEvent.keyDown(window, { key: 'Escape' }));
    over = 'Pending';
    drag('p');
    expect(actions.setColumn).not.toHaveBeenCalled();
    over = 'Reviewing';
    drag('p');
    expect(actions.setColumn.mock.calls).toEqual([['p', 'reviewing']]);
  });
});

it('← and → go to the next column with a card; ↑ and ↓ stay in the column', () => {
  show([task('p1', { priority: 'high' }), task('p2'), task('r', { startedAt: ago(9), reviewAt: ago(2) })]);
  const at = () => document.activeElement?.closest('[data-task-id]')?.getAttribute('data-task-id');
  const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });
  act(() => screen.getByRole('button', { name: 'Edit "Task p1"' }).focus());
  press('ArrowDown');
  expect(at()).toBe('p2');
  press('ArrowDown');
  expect(at()).toBe('p2');
  press('ArrowRight');
  expect(at()).toBe('r');
  press('ArrowLeft');
  expect(at()).toBe('p1');
});
