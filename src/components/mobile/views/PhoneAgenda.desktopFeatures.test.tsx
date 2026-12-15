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
  actions = Object.fromEntries(['fetchTasks', 'createTask', 'updateTask', 'deleteTask', 'toggleTask', 'setStarted', 'setFocused', 'setSuperfocus', 'moveTask', 'linkSession', 'unlinkSession']
    .map((k) => [k, vi.fn(async () => true)]));
  useAgendaViewStore.setState({ quick: 'all', groupBy: 'priority', focusCollapsed: false });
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

  it('the sheet starts, focuses, and lists the links to open', async () => {
    const user = userEvent.setup();
    setTasks([task('a', { title: 'Read https://example.com/post' })]);
    render(<PhoneAgenda />);
    await user.click(screen.getByRole('button', { name: /Read example\.com/ }));
    await user.click(screen.getByRole('button', { name: '▶ Start' }));
    expect(actions.setStarted).toHaveBeenCalledWith('a', true);
    await user.click(screen.getByRole('button', { name: '☆ Focus' }));
    expect(actions.setFocused).toHaveBeenCalledWith('a', true);
    await user.click(screen.getByRole('button', { name: '◉ Superfocus' }));
    expect(actions.setSuperfocus).toHaveBeenCalledWith('a', true);
    expect(screen.getByRole('link', { name: /example\.com\/post/ })).toHaveAttribute('href', 'https://example.com/post');
    expect(screen.queryByRole('button', { name: /Move/ })).toBeNull(); // not the Manual sort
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
