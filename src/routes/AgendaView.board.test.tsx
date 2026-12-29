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

describe('a subtask inside a card is a task of its own', () => {
  const deleteTask = vi.fn(async () => {});
  const family = (over: Partial<AgendaTask> = {}) => {
    show([task('p'), task('k1', { parentId: 'p', ...over }), task('k2', { parentId: 'p' })]);
    useAgendaStore.setState({ deleteTask });
  };
  const box = (id: string) => screen.getByRole('checkbox', { name: `Mark "Task ${id}" as complete` });
  beforeEach(() => deleteTask.mockClear());
  const nextFrame = () => act(() => new Promise<void>((r) => { requestAnimationFrame(() => r()); }));
  it('its keys act on it, never on the parent, and focus stays while its row does', async () => {
    family();
    act(() => box('k1').focus());
    fireEvent.keyDown(box('k1'), { key: 'x' });
    expect(actions.toggleTask.mock.calls).toEqual([['k1']]);
    await nextFrame();
    expect(document.activeElement).toBe(box('k1'));
    act(() => box('k2').focus());
    fireEvent.keyDown(box('k2'), { key: 'Backspace' });
    expect(deleteTask.mock.calls).toEqual([['k2']]);
  });
  it('hands focus to its neighbour once its row has gone', async () => {
    family();
    deleteTask.mockImplementationOnce(async () => { useAgendaStore.setState({ tasks: new Map([task('p'), task('k2', { parentId: 'p' })].map((t) => [t.id, t])) }); });
    act(() => box('k1').focus());
    fireEvent.keyDown(box('k1'), { key: 'Delete' });
    await nextFrame();
    expect(document.activeElement).toHaveTextContent('Task k2');
  });
  it('a click on its step line opens it, not the parent', () => {
    family({ startedAt: ago(9), statusNote: 'which plan?' });
    fireEvent.click(screen.getByText(/which plan\?/));
    expect(screen.getByRole('dialog')).toHaveTextContent(/Task k1|Edit/);
    expect((within(screen.getByRole('dialog')).getAllByRole('textbox')[0] as HTMLInputElement).value).toBe('Task k1');
  });
  it('says its own step, and moves from its own menu', () => {
    family({ startedAt: ago(9), reviewAt: ago(1), statusNote: 'try the drag' });
    expect(card('p').textContent).toContain('Check: try the drag');
    fireEvent.click(document.querySelector('[data-subtask-id="k1"] [aria-haspopup="menu"]') as HTMLElement);
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for "Task k1"' })).getByRole('menuitemradio', { name: 'Working' }));
    expect(actions.setColumn).toHaveBeenCalledWith('k1', 'working');
  });
  it('cannot be opened while it is still being added', () => {
    show([task('p'), task('temp-1', { parentId: 'p' })]);
    expect(screen.getByRole('button', { name: 'Task temp-1' })).toBeDisabled();
  });
});

describe('a move goes where the person meant', () => {
  const grip = (id: string) => card(id).querySelector('[data-drag-handle]') as HTMLElement;
  it('a held or combined arrow key moves nothing', () => {
    show([task('p')]);
    fireEvent.keyDown(grip('p'), { key: 'ArrowRight', repeat: true });
    fireEvent.keyDown(grip('p'), { key: 'ArrowRight', metaKey: true });
    expect(actions.setColumn).not.toHaveBeenCalled();
  });
  it('a quick flick lands where it is let go', () => {
    show([task('p')]);
    document.elementFromPoint = (x: number) => column(x > 500 ? 'Reviewing' : 'Working');
    const board = column('Pending').parentElement as HTMLElement;
    act(() => {
      fireEvent.pointerDown(grip('p'), { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(board, { pointerId: 1, clientX: 300, clientY: 10 });
      fireEvent.pointerUp(board, { pointerId: 1, clientX: 600, clientY: 10 });
    });
    expect(actions.setColumn.mock.calls).toEqual([['p', 'reviewing']]);
  });
  it('a click on ⠿ is not a drag', () => {
    show([task('p')]);
    document.elementFromPoint = () => column('Working');
    fireEvent.pointerDown(grip('p'), { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(column('Pending').parentElement as HTMLElement, { pointerId: 1, clientX: 11, clientY: 10 });
    expect(actions.setColumn).not.toHaveBeenCalled();
  });
});
