// The phone Agenda with the desktop's features (Dec 9 2026): quick filters, grouping, Focus, in progress,
// Move up / down, links, linked sessions and Queue in session.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AgendaTask, Session } from '@/types';
import { useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import { useSessionStore } from '@/stores/sessionStore';
import { localDate } from '@/lib/agendaBoard';

const openScreen = vi.fn();
vi.mock('../app/listPane', () => ({ useOpenScreen: () => openScreen }));
const appendPromptToQueue = vi.fn(() => 1);
vi.mock('@/lib/queueAppend', async (orig) => ({ ...(await orig<typeof import('@/lib/queueAppend')>()), appendPromptToQueue: (...a: unknown[]) => appendPromptToQueue(...(a as [])) }));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

import PhoneAgenda from './PhoneAgenda';

const today = localDate(new Date());
const recent = new Date().toISOString();
const task = (id: string, over: Partial<AgendaTask> = {}): AgendaTask => ({
  id, title: `Task ${id}`, priority: 'medium', tags: [], completed: false, createdAt: recent, updatedAt: recent, ...over,
});
const session = (id: string, title: string, over: Partial<Session> = {}): Session =>
  ({ sessionId: id, title, projectName: 'p', status: 'idle', lastActivityAt: 1, events: [], promptHistory: [], ...over }) as unknown as Session;

let actions: Record<string, ReturnType<typeof vi.fn>>;

function setTasks(list: AgendaTask[], sortBy: 'priority' | 'manual' = 'priority') {
  useAgendaStore.setState({
    tasks: new Map(list.map((t) => [t.id, t])),
    loading: false,
    filter: { search: '', priority: 'all', tag: 'all', showCompleted: false, sortBy },
    ...actions,
  } as never);
}

beforeEach(() => {
  actions = Object.fromEntries(['fetchTasks', 'createTask', 'updateTask', 'deleteTask', 'toggleTask', 'setColumn', 'setFocused', 'setSuperfocus', 'moveTask', 'linkSession', 'unlinkSession']
    .map((k) => [k, vi.fn(async () => true)]));
  useAgendaViewStore.setState({ quick: 'all', groupBy: 'priority', focusCollapsed: false, column: 'pending' });
  useSessionStore.setState({ sessions: new Map() });
  openScreen.mockClear();
  appendPromptToQueue.mockClear();
});
afterEach(() => localStorage.clear());

describe('PhoneAgenda — the desktop features', () => {
  it('quick filters count open tasks and narrow the list', async () => {
    setTasks([task('a', { title: 'Due today', dueDate: today }), task('b', { title: 'Someday' })]);
    render(<PhoneAgenda />);
    expect(screen.getByRole('button', { name: 'Today 1' })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Today 1' }));
    expect(useAgendaViewStore.getState().quick).toBe('today');
    expect(screen.queryByText('Someday')).toBeNull();
    expect(screen.getByText('Due today')).toBeInTheDocument();
  });

  it('groups by due date from Filters, and then names the priority on the row', async () => {
    const user = userEvent.setup();
    setTasks([task('a', { title: 'Call bank', priority: 'urgent', dueDate: today })]);
    render(<PhoneAgenda />);
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.selectOptions(within(await screen.findByRole('dialog', { name: 'Filters' })).getByLabelText('Group by'), 'due');
    expect(screen.getByRole('heading', { name: 'Today · 1' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^Urgent/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Call bank/ }).textContent).toContain('Urgent');
  });

  it('a focused task heads the list in FOCUS, once, and the section folds', async () => {
    setTasks([task('f', { title: 'Focused one', focusedAt: recent }), task('o', { title: 'Other' })]);
    render(<PhoneAgenda />);
    const focus = screen.getByRole('button', { name: /Focus · 1/ });
    expect(screen.getAllByText('Focused one')).toHaveLength(1);
    await userEvent.setup().click(focus);
    expect(useAgendaViewStore.getState().focusCollapsed).toBe(true);
    expect(screen.queryByText('Focused one')).toBeNull();
  });

  it('a row shows in progress and its link shortened', () => {
    setTasks([task('p', { title: 'https://github.com/santifer/career-ops/blob/main/very/long/path/README.md', startedAt: recent })]);
    useAgendaViewStore.setState({ column: 'working' });
    render(<PhoneAgenda />);
    const row = screen.getByRole('button', { name: /github\.com\/…\/README\.md/ });
    expect(row.textContent).toContain('In progress');
  });

  // Dec 15 2026.
  it('lists the Superfocus task above Focus, with how long', () => {
    setTasks([task('a', { focusedAt: new Date().toISOString(), superfocusedAt: new Date(Date.now() - 12 * 60_000).toISOString() }), task('b', { focusedAt: new Date().toISOString() })]);
    render(<PhoneAgenda />);
    const block = screen.getByRole('region', { name: 'Superfocus' });
    expect(block.textContent).toMatch(/◉ Superfocus · 12 min/);
    expect(block.textContent).toContain('Task a');
    expect(screen.getByRole('region', { name: /^Focus, 1 task/ }).textContent).not.toContain('Task a');
  });

  it('the sheet moves, focuses, and lists the links to open', async () => {
    const user = userEvent.setup();
    setTasks([task('a', { title: 'Read https://example.com/post' })]);
    render(<PhoneAgenda />);
    await user.click(screen.getByRole('button', { name: /Read example\.com/ }));
    const move = screen.getByRole('group', { name: 'Column' });
    expect(within(move).getByRole('button', { name: 'Pending' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(move).getByRole('button', { name: 'Reviewing' }));
    expect(actions.setColumn).toHaveBeenCalledWith('a', 'reviewing');
    await user.click(screen.getByRole('button', { name: '☆ Focus' }));
    expect(actions.setFocused).toHaveBeenCalledWith('a', true);
    await user.click(screen.getByRole('button', { name: '◉ Superfocus' }));
    expect(actions.setSuperfocus).toHaveBeenCalledWith('a', true);
    expect(screen.getByRole('link', { name: /example\.com\/post/ })).toHaveAttribute('href', 'https://example.com/post');
    expect(screen.queryByRole('button', { name: /Move (up|down)/ })).toBeNull(); // not the Manual sort
  });

  it('in the Manual sort, Move up / down step within the group and save one order', async () => {
    const user = userEvent.setup();
    setTasks([task('a', { title: 'First', order: 1000 }), task('b', { title: 'Second', order: 2000 }), task('c', { title: 'Third', order: 3000 })], 'manual');
    render(<PhoneAgenda />);
    await user.click(screen.getByRole('button', { name: /Second/ }));
    await user.click(screen.getByRole('button', { name: '↑ Move up' }));
    expect(actions.moveTask).toHaveBeenCalledWith('b', 0);
  });

  it('linked sessions open, unlink one link, and Link a session offers live sessions not linked yet', async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ sessions: new Map([['s1', session('s1', 'Exmouth Dev')], ['s2', session('s2', 'KTS')]]) });
    setTasks([task('a', { title: 'Linked', sessions: [{ sessionId: 's1', title: 'Exmouth Dev', linkedAt: recent }] })]);
    render(<PhoneAgenda />);
    await user.click(screen.getByRole('button', { name: /^Linked/ }));
    await user.click(screen.getByRole('button', { name: '⌁ Exmouth Dev' }));
    expect(openScreen).toHaveBeenCalledWith(expect.stringContaining('s1'));
    await user.click(screen.getByRole('button', { name: 'Unlink Exmouth Dev' }));
    expect(actions.unlinkSession).toHaveBeenCalledWith('a', 's1');
    await user.click(screen.getByRole('button', { name: '＋ Link a session…' }));
    const picker = await screen.findByRole('dialog', { name: 'Link a session' });
    expect(within(picker).queryByText('Exmouth Dev')).toBeNull();
    await user.click(within(picker).getByRole('button', { name: /KTS/ }));
    expect(actions.linkSession).toHaveBeenCalledWith('a', { sessionId: 's2', title: 'KTS' });
  });

  it('Queue in a session appends the edited prompt and links the task', async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ sessions: new Map([['s2', session('s2', 'KTS')], ['gone', session('gone', 'Old', { status: 'ended' } as Partial<Session>)]]) });
    setTasks([task('a', { title: 'Fix login', description: 'on staging' })]);
    render(<PhoneAgenda />);
    await user.click(screen.getByRole('button', { name: /Fix login/ }));
    await user.click(screen.getByRole('button', { name: 'Queue in a session…' }));
    const sheet = await screen.findByRole('dialog', { name: 'Queue in a session' });
    expect(within(sheet).queryByRole('option', { name: /Old/ })).toBeNull();
    await user.selectOptions(within(sheet).getByLabelText('Session'), 's2');
    expect(within(sheet).getByLabelText('Prompt')).toHaveValue('Fix login\n\non staging');
    await user.click(within(sheet).getByRole('button', { name: 'Add to queue' }));
    expect(appendPromptToQueue).toHaveBeenCalledWith('s2', 'Fix login\n\non staging');
    expect(actions.linkSession).toHaveBeenCalledWith('a', { sessionId: 's2', title: 'KTS' });
  });
});

describe('PhoneAgenda — the columns (Dec 29 2026)', () => {
  const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  const tab = (name: RegExp) => screen.getByRole('tab', { name });
  it('shows one column at a time, with counts, and remembers it', async () => {
    const user = userEvent.setup();
    setTasks([
      task('p'), task('w', { startedAt: recent }), task('w2', { startedAt: recent, statusNote: 'which plan?' }),
      task('r', { startedAt: recent, reviewAt: recent, statusNote: 'try the drag' }),
      task('s', { completed: true, completedAt: days(1) }), task('old', { completed: true, completedAt: days(30) }),
    ]);
    render(<PhoneAgenda />);
    expect(tab(/^Pending/).textContent).toBe('Pending1');
    expect(tab(/^Working/).textContent).toBe('Working2');
    expect(screen.queryByText('Task w')).toBeNull();
    await user.click(tab(/^Working/));
    expect(useAgendaViewStore.getState().column).toBe('working');
    expect(screen.getByText('Task w')).toBeInTheDocument();
    expect(screen.getByText(/⚠ Needs you: which plan\?/)).toBeInTheDocument();
    await user.click(tab(/^Reviewing/));
    expect(screen.getByText(/Check: try the drag/)).toBeInTheDocument();
    await user.click(tab(/^Shipped/));
    expect(screen.getByText('Task s')).toBeInTheDocument();
    expect(screen.queryByText('Task old')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Older · 1/ }));
    expect(screen.getByText('Task old')).toBeInTheDocument();
  });
  it('a subtask stays with its parent, whatever its own state', () => {
    setTasks([task('p'), task('kid', { parentId: 'p', startedAt: recent })]);
    render(<PhoneAgenda />);
    expect(screen.getByText('Task kid')).toBeInTheDocument();
    expect(tab(/^Working/).textContent).toBe('Working0');
  });
  it('an empty column says which one', () => {
    setTasks([task('w', { startedAt: recent })]);
    render(<PhoneAgenda />);
    expect(screen.getByText('Nothing in Pending')).toBeInTheDocument();
  });
});

describe('PhoneAgenda — a count and the rows under it agree', () => {
  it('finished subtasks of an open task fold under the list', async () => {
    const user = userEvent.setup();
    setTasks([task('p'), task('kid', { parentId: 'p', completed: true, completedAt: recent })]);
    render(<PhoneAgenda />);
    expect(screen.queryByText('Task kid')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Done subtasks · 1/ }));
    expect(screen.getByText('Task kid')).toBeInTheDocument();
  });
  it('a card that matches through its subtask is listed', () => {
    setTasks([task('p'), task('kid', { parentId: 'p', completed: true, completedAt: recent })]);
    useAgendaStore.setState((s) => ({ filter: { ...s.filter, search: 'kid' } }));
    render(<PhoneAgenda />);
    expect(screen.getByRole('tab', { name: /^Pending/ }).textContent).toBe('Pending1');
    expect(screen.getByText('Task p')).toBeInTheDocument();
  });
  it('grouped by tag, a filtered tag names the group', () => {
    setTasks([task('p', { tags: ['home', 'work'] })]);
    useAgendaViewStore.setState({ groupBy: 'tag' });
    useAgendaStore.setState((s) => ({ filter: { ...s.filter, tag: 'work' } }));
    render(<PhoneAgenda />);
    expect(screen.getByRole('heading', { name: /#work/ })).toBeInTheDocument();
  });
  it('an old subtask stays with the task that shipped today', async () => {
    const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
    setTasks([task('p', { completed: true, completedAt: recent }), task('kid', { parentId: 'p', completed: true, completedAt: old })]);
    useAgendaViewStore.setState({ column: 'shipped' });
    render(<PhoneAgenda />);
    expect(screen.getByText('Task kid')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Older/ })).toBeNull();
  });
});
