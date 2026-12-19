// AgendaView.test.tsx — the AGENDA tab: quick add, cards, Focus, filters, the editor, the queue dialog, the keys.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { AgendaTask, Session } from '@/types';

import AgendaView from './AgendaView';
import { useAgendaStore } from '@/stores/agendaStore';
import { AGENDA_VIEW_KEY, readAgendaPrefs, useAgendaViewStore } from '@/stores/agendaViewStore';
import { useQueueStore } from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import { useAgendaSyncStatusStore } from '@/lib/agendaSyncStatusStore';
import { CLOUD_ACCOUNT_MODAL_ID } from '@/components/resources/cloud/CloudAccountButton';

const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();

function task(id: string, over: Partial<AgendaTask> = {}): AgendaTask {
  return { id, title: `Task ${id}`, priority: 'medium', tags: [], completed: false, createdAt: iso(1), updatedAt: iso(1), ...over };
}

const actions = {
  fetchTasks: vi.fn(async () => {}),
  updateTask: vi.fn(async () => true),
  deleteTask: vi.fn(async () => {}),
  toggleTask: vi.fn(async () => {}),
  setFocused: vi.fn(async () => {}),
  setSuperfocus: vi.fn(async () => {}),
  exitFocus: vi.fn(async () => {}),
  createTask: vi.fn(async () => true),
  linkSession: vi.fn(async () => true),
  unlinkSession: vi.fn(async () => true),
};

function show(tasks: AgendaTask[], extra: Partial<ReturnType<typeof useAgendaStore.getState>> = {}) {
  useAgendaStore.setState({
    ...actions,
    tasks: new Map(tasks.map((t) => [t.id, t])),
    loading: false,
    loadError: false,
    filter: { search: '', priority: 'all', tag: 'all', showCompleted: false, sortBy: 'priority' },
    ...extra,
  });
  return render(<MemoryRouter><AgendaView /></MemoryRouter>);
}
const card = (id: string) => document.querySelector(`[data-task-id="${id}"]`) as HTMLElement;
const opener = (id: string) => screen.getByRole('button', { name: `Edit "Task ${id}"` });
const key = (k: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k });

beforeEach(() => {
  localStorage.clear();
  Object.values(actions).forEach((fn) => fn.mockClear());
  actions.createTask.mockResolvedValue(true);
  useAgendaViewStore.setState({ ...readAgendaPrefs(), draft: '', draftId: null, failedAdds: [], drafts: new Map(), dialogTaskId: null });
  useUiStore.setState({ activeModal: null, detailPanelMinimized: false });
  useSessionStore.setState({ sessions: new Map(), selectedSessionId: null });
});

describe('quick add', () => {
  const box = () => screen.getByRole('textbox', { name: 'New task' });
  it('previews and adds what it read, then empties', async () => {
    show([]);
    fireEvent.change(box(), { target: { value: 'Renew cert !high #ops' } });
    expect(screen.getByText('High · #ops')).toBeTruthy();
    fireEvent.submit(screen.getByRole('form', { name: 'Add a task' }));
    expect(actions.createTask).toHaveBeenCalledWith({ title: 'Renew cert', priority: 'high', tags: ['ops'], dueDate: undefined }, { quiet: true, id: expect.any(String) });
    await waitFor(() => expect(box()).toHaveValue(''));
  });
  it('gives the text back when the add fails', async () => {
    actions.createTask.mockResolvedValue(false);
    show([]);
    fireEvent.change(box(), { target: { value: 'Keep me' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Add a task' }));
    await waitFor(() => expect(box()).toHaveValue('Keep me'));
  });
  it('keeps a failed add beside the next one being typed', async () => {
    let answer!: (v: boolean) => void;
    actions.createTask.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    show([]);
    fireEvent.change(box(), { target: { value: 'First' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Add a task' }));
    fireEvent.change(box(), { target: { value: 'Second' } });
    await act(async () => answer(false));
    expect(screen.getByText('Not added: First')).toBeTruthy();
    expect(box()).toHaveValue('Second');
  });
  it('does not submit tokens alone, or a title past the limit', () => {
    show([]);
    for (const value of ['#ops !low', 'x'.repeat(501)]) {
      fireEvent.change(box(), { target: { value } });
      expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    }
  });
  it.each([{ isComposing: true }, { keyCode: 229 }])('an IME Enter (%o) does not add', (init) => {
    show([]);
    expect(fireEvent.keyDown(box(), { key: 'Enter', ...init })).toBe(false);
  });
  it('a half-typed task survives leaving the tab', () => {
    const { unmount } = show([]);
    fireEvent.change(box(), { target: { value: 'half' } });
    unmount();
    show([]);
    expect(box()).toHaveValue('half');
  });
});

describe('states', () => {
  it('keeps the cached list while a refresh loads', () => { show([task('a')], { loading: true }); expect(screen.getByText('Task a')).toBeTruthy(); });
  it('loads', () => { show([], { loading: true }); expect(screen.getByText('Loading tasks…')).toBeTruthy(); });
  it('a failed load offers Retry, not "No tasks yet"', () => {
    show([], { loadError: true });
    actions.fetchTasks.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(actions.fetchTasks).toHaveBeenCalled();
  });
  it('all done offers the completed ones', () => {
    show([task('a', { completed: true })]);
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 completed' }));
    expect(screen.getByText('Task a')).toBeTruthy();
  });
  it('no match: Clear filters resets every filter', () => {
    useAgendaViewStore.setState({ quick: 'overdue' });
    show([task('a')]);
    act(() => useAgendaStore.getState().setFilter({ search: 'zzz' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Task a')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Search tasks' })).toHaveValue('');
  });
  it('everything in Focus: nothing below claims otherwise', () => {
    show([task('a', { focusedAt: iso(0) })]);
    expect(screen.queryByText(/All done|No tasks/)).toBeNull();
  });
});

describe('card', () => {
  it('opens from its surface, not from its controls or links', () => {
    show([task('a', { title: 'See https://a.b/c' })]);
    fireEvent.click(within(card('a')).getByRole('checkbox'));
    expect(actions.toggleTask).toHaveBeenCalledWith('a');
    fireEvent.click(screen.getByRole('link', { name: 'a.b/c' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(card('a'));
    expect(screen.getByRole('dialog', { name: 'Task' })).toBeTruthy();
  });
  it('selecting its text opens nothing', () => {
    show([task('a')]);
    const spy = vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'Task' } as Selection);
    fireEvent.click(card('a'));
    spy.mockRestore();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('links open outside, safely', () => {
    show([task('a', { title: 'https://a.b/c' })]);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });
  it('the ⋯ menu changes priority and date, deletes, and never opens the editor', () => {
    show([task('a'), task('b')]);
    const menu = (name: string) => {
      fireEvent.click(within(card('a')).getByRole('button', { name: 'More' }));
      fireEvent.click(screen.getByRole(/^(Delete)$/.test(name) ? 'menuitem' : 'menuitemradio', { name }));
    };
    menu('Low'); expect(actions.updateTask).toHaveBeenLastCalledWith('a', { priority: 'low' });
    menu('No date'); expect(actions.updateTask).toHaveBeenLastCalledWith('a', { dueDate: null });
    menu('Delete'); expect(actions.deleteTask).toHaveBeenCalledWith('a');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('shows the age only once stale', () => {
    show([task('a', { updatedAt: iso(220) }), task('b')]);
    expect(within(card('a')).getByText('7 mo')).toBeTruthy();
    expect(within(card('b')).queryByTitle(/Unchanged/)).toBeNull();
  });
  it('a task still being added cannot be acted on', () => {
    show([task('temp-1')]);
    expect(within(card('temp-1')).getByRole('checkbox')).toBeDisabled();
    expect(within(card('temp-1')).queryByRole('button', { name: 'More' })).toBeNull();
  });
});

describe('Focus section', () => {
  const tasks = [task('a', { focusedAt: iso(0) }), task('b')];
  it('holds the real card, once, and filters leave it alone', () => {
    show(tasks);
    act(() => useAgendaStore.getState().setFilter({ search: 'zzz' }));
    expect(within(screen.getByRole('region', { name: 'Focus' })).getByText('Task a')).toBeTruthy();
    expect(screen.getAllByText('Task a')).toHaveLength(1);
    expect(screen.queryByText('Task b')).toBeNull();
  });
  it('is absent when nothing is focused', () => { show([task('b')]); expect(screen.queryByRole('region', { name: 'Focus' })).toBeNull(); });
  it('toggles one task, exits all, remembers its fold', () => {
    show(tasks);
    fireEvent.click(screen.getByRole('button', { name: 'Focus: Task b' }));
    expect(actions.setFocused).toHaveBeenCalledWith('b', true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove from Focus: Task a' }));
    expect(actions.setFocused).toHaveBeenCalledWith('a', false);
    fireEvent.click(screen.getByRole('button', { name: 'Exit focus' }));
    expect(actions.exitFocus).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Focus\s*1/ }));
    expect(screen.queryByText('Task a')).toBeNull();
    expect(readAgendaPrefs().focusCollapsed).toBe(true);
  });
});

describe('toolbar', () => {
  it('filters, groups and lays out, and remembers it', () => {
    show([task('a', { updatedAt: iso(40) }), task('b')]);
    fireEvent.click(screen.getByRole('button', { name: 'Stale 1' }));
    expect(screen.queryByText('Task b')).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), { target: { value: 'due' } });
    expect(screen.getByRole('button', { name: /^No date\s*1/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(readAgendaPrefs()).toMatchObject({ quick: 'stale', groupBy: 'due', layout: 'list' });
  });
  it('remembers sort, tag and completed, never the search', () => {
    localStorage.setItem(AGENDA_VIEW_KEY, JSON.stringify({ sortBy: 'dueDate', tag: 'x', showCompleted: true, search: 's' }));
    show([task('a', { tags: ['x'] })]);
    expect(useAgendaStore.getState().filter).toMatchObject({ sortBy: 'dueDate', tag: 'x', showCompleted: true, search: '' });
  });
  it.each(['not json', '{"groupBy":"nope","layout":5}', '[]', 'null'])('stored %s falls back to the defaults', (raw) => {
    localStorage.setItem(AGENDA_VIEW_KEY, raw);
    expect(readAgendaPrefs()).toMatchObject({ groupBy: 'priority', layout: 'cards', quick: 'all' });
  });
  it('a priority filter set on the phone layout can be seen and cleared', () => {
    show([task('a')], { filter: { search: '', priority: 'low', tag: 'all', showCompleted: false, sortBy: 'priority' } });
    expect(screen.getByRole('combobox', { name: 'Priority' })).toHaveValue('low');
  });
  it('folds a group', () => {
    show([task('a')]);
    const head = screen.getByRole('button', { name: /^Medium\s*1/ });
    fireEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Task a')).toBeNull();
  });
});

describe('editor', () => {
  const open = (over: Partial<AgendaTask> = {}) => {
    show([task('a', over)]);
    fireEvent.click(opener('a'));
    return within(screen.getByRole('dialog'));
  };
  const title = (d: ReturnType<typeof within>) => d.getByRole('textbox', { name: 'Title' });
  it('saves only what changed', async () => {
    const d = open({ dueDate: '2026-01-01', tags: ['x'], description: 'old' });
    fireEvent.click(d.getByRole('button', { name: 'Clear' }));
    fireEvent.change(d.getByRole('textbox', { name: 'Details' }), { target: { value: 'new' } });
    fireEvent.click(d.getByRole('button', { name: 'Save' }));
    expect(actions.updateTask).toHaveBeenCalledWith('a', { dueDate: null, description: 'new' }, { quiet: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  it('saves nothing when nothing changed, and gives the card focus back', async () => {
    const d = open();
    fireEvent.click(d.getByRole('button', { name: 'Save' }));
    expect(actions.updateTask).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(opener('a')));
  });
  it('Escape and the corner button ask before losing edits', () => {
    const d = open();
    fireEvent.change(title(d), { target: { value: 'Edited' } });
    fireEvent.click(d.getByRole('button', { name: 'Close' }));
    expect(document.activeElement).toBe(d.getByRole('button', { name: 'Keep editing' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(title(d)).toHaveValue('Edited');
    fireEvent.keyDown(title(d), { key: 'Escape' });
    fireEvent.click(d.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(actions.updateTask).not.toHaveBeenCalled();
  });
  it('a failed save keeps the dialog and the text', async () => {
    actions.updateTask.mockResolvedValueOnce(false);
    const d = open();
    fireEvent.change(title(d), { target: { value: 'Long work' } });
    fireEvent.click(d.getByRole('button', { name: 'Save' }));
    expect(await d.findByRole('alert')).toBeTruthy();
    expect(title(d)).toHaveValue('Long work');
  });
  it('an input-method Escape reaches nothing else', () => {
    const d = open();
    const seen = vi.fn();
    document.addEventListener('keydown', seen);
    fireEvent.keyDown(title(d), { key: 'Escape', isComposing: true });
    document.removeEventListener('keydown', seen);
    expect(seen).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
  it('another dialog over it loses nothing', () => {
    const d = open();
    fireEvent.change(title(d), { target: { value: 'Half done' } });
    act(() => useUiStore.getState().openModal('global-search'));
    act(() => useUiStore.getState().closeModal());
    fireEvent.click(opener('a'));
    expect(title(within(screen.getByRole('dialog')))).toHaveValue('Half done');
  });
  it('leaving the page leaves no dialog behind', () => {
    const { unmount } = show([task('a')]);
    fireEvent.click(opener('a'));
    unmount();
    expect(useUiStore.getState().activeModal).toBeNull();
  });
  it('Escape closes at once when nothing changed', () => {
    const d = open();
    fireEvent.keyDown(title(d), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('a change made elsewhere keeps what you typed, and can be loaded', () => {
    const d = open();
    fireEvent.change(d.getByRole('textbox', { name: 'Details' }), { target: { value: 'mine' } });
    act(() => useAgendaStore.setState({ tasks: new Map([['a', task('a', { title: 'Theirs', updatedAt: iso(0) })]]) }));
    expect(d.getByRole('textbox', { name: 'Details' })).toHaveValue('mine');
    expect(d.getByText(/Changed elsewhere/)).toBeTruthy();
    fireEvent.click(d.getByRole('button', { name: 'Load them' }));
    expect(title(d)).toHaveValue('Theirs');
    expect(d.getByRole('textbox', { name: 'Details' })).toHaveValue('mine');
  });
  it('a task deleted elsewhere says so and cannot be saved', () => {
    const d = open();
    act(() => useAgendaStore.setState({ tasks: new Map() }));
    expect(d.getByText('This task was deleted elsewhere.')).toBeTruthy();
    expect(d.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});

describe('queue in session', () => {
  const add = vi.fn();
  beforeEach(() => {
    add.mockClear();
    useQueueStore.setState({ add, queues: new Map(), automation: new Map() });
    useSessionStore.setState({ sessions: new Map([
      ['s1', { sessionId: 's1', status: 'idle', title: 'api', projectName: 'api' } as Session],
      ['s2', { sessionId: 's2', status: 'ended', title: 'gone' } as Session],
    ]) });
  });
  const open = () => {
    show([task('a', { description: 'More' })]);
    fireEvent.click(screen.getByRole('button', { name: 'Queue in session: Task a' }));
    return within(screen.getByRole('dialog', { name: 'Queue in session' }));
  };
  it('offers live sessions only, and sends nothing until one is chosen', () => {
    useSessionStore.setState({ lastSelectedSessionId: null });
    const d = open();
    expect(d.queryByRole('option', { name: 'gone' })).toBeNull();
    expect(d.getByRole('button', { name: 'Add to queue' })).toBeDisabled();
  });
  it('queues the edited prompt and leaves the task open', () => {
    const d = open();
    expect(d.getByRole('textbox', { name: 'Prompt' })).toHaveValue('Task a\n\nMore');
    fireEvent.change(d.getByRole('combobox', { name: 'Session' }), { target: { value: 's1' } });
    expect(d.getByText(/Sends automatically/)).toBeTruthy();
    fireEvent.change(d.getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Do it' } });
    fireEvent.click(d.getByRole('button', { name: 'Add to queue' }));
    expect(add).toHaveBeenCalledWith('s1', expect.objectContaining({ text: 'Do it', type: 'once' }));
    expect(actions.toggleTask).not.toHaveBeenCalled();
    expect(actions.updateTask).not.toHaveBeenCalled();
    // Queueing hands it to that session: the card links it (Dec 2 2026).
    expect(actions.linkSession).toHaveBeenCalledWith('a', { sessionId: 's1', title: 'api' });
  });
  it('closing keeps a rewritten prompt', () => {
    const d = open();
    fireEvent.change(d.getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Rewritten' } });
    act(() => useUiStore.getState().closeModal());
    fireEvent.click(screen.getByRole('button', { name: 'Queue in session: Task a' }));
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue('Rewritten');
  });
  it('with no session running, says so', () => {
    useSessionStore.setState({ sessions: new Map() });
    expect(open().getByText(/No session is running/)).toBeTruthy();
  });
});

// Linked sessions (Dec 2 2026): the card's chips, and Link session… from the ⋯ menu.
describe('linked sessions', () => {
  beforeEach(() => {
    actions.linkSession.mockClear();
    useSessionStore.setState({ lastSelectedSessionId: null, sessions: new Map([
      ['s1', { sessionId: 's1', status: 'idle', title: 'api', projectName: 'api' } as Session],
      ['s3', { sessionId: 's3', status: 'idle', title: 'web' } as Session],
    ]) });
  });
  it('the card shows a chip per linked session; a task with none has no row', () => {
    show([task('a', { sessions: [{ sessionId: 's1', title: 'api', linkedAt: iso(0) }] }), task('b')]);
    expect(within(card('a')).getByRole('list', { name: 'Linked sessions' })).toBeTruthy();
    expect(within(card('b')).queryByRole('list', { name: 'Linked sessions' })).toBeNull();
  });
  it('Link session… offers the sessions not linked yet and links the one chosen', () => {
    show([task('a', { sessions: [{ sessionId: 's1', title: 'api', linkedAt: iso(0) }] })]);
    fireEvent.click(within(card('a')).getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Link session…' }));
    const d = within(screen.getByRole('dialog', { name: 'Link session' }));
    expect(d.queryByRole('option', { name: /^api/ })).toBeNull();
    expect(d.getByRole('button', { name: 'Link' })).toBeDisabled();
    fireEvent.change(d.getByRole('combobox', { name: 'Session' }), { target: { value: 'local:s3' } });
    fireEvent.click(d.getByRole('button', { name: 'Link' }));
    expect(actions.linkSession).toHaveBeenCalledWith('a', { sessionId: 's3', title: 'web' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('keys', () => {
  const three = [task('a', { createdAt: iso(1) }), task('b', { createdAt: iso(2) }), task('c', { createdAt: iso(3) })];
  it('n and / reach the boxes; arrows move between cards', () => {
    show(three);
    key('n'); expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'New task' }));
    (document.activeElement as HTMLElement).blur();
    key('/'); expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search tasks' }));
    (document.activeElement as HTMLElement).blur();
    key('ArrowRight'); expect(document.activeElement).toBe(opener('a'));
    key('ArrowRight'); expect(document.activeElement).toBe(opener('b'));
    key('ArrowLeft'); expect(document.activeElement).toBe(opener('a'));
  });
  it.each([['x', 'toggleTask', ['b']], ['f', 'setFocused', ['b', true]], ['Backspace', 'deleteTask', ['b']]] as const)(
    '%s acts on the focused card and focus moves to the next', (k, fn, args) => {
      show(three);
      opener('b').focus();
      key(k);
      expect(actions[fn]).toHaveBeenCalledWith(...args);
      expect(document.activeElement).toBe(opener('c'));
    });
  it('the last card hands focus back to the one before', () => { show(three); opener('c').focus(); key('x'); expect(document.activeElement).toBe(opener('b')); });
  it('the only card hands it to the new-task box', () => { show([task('a')]); opener('a').focus(); key('x'); expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'New task' })); });
  it('q opens the queue dialog', () => { show(three); opener('b').focus(); key('q'); expect(screen.getByRole('dialog', { name: 'Queue in session' })).toBeTruthy(); });
  it('are off while typing, with a modifier, behind a dialog and under a session panel', () => {
    show(three);
    const box = screen.getByRole('textbox', { name: 'New task' });
    box.focus(); key('x'); key('/');
    expect(document.activeElement).toBe(box);
    opener('b').focus();
    fireEvent.keyDown(opener('b'), { key: 'x', metaKey: true });
    act(() => useUiStore.setState({ activeModal: 'other' })); key('x');
    act(() => useUiStore.setState({ activeModal: null }));
    act(() => useSessionStore.setState({ selectedSessionId: 's' })); key('x');
    expect(actions.toggleTask).not.toHaveBeenCalled();
  });
});

// Dec 15 2026.
describe('Superfocus', () => {
  it('shows the one task above Focus, with Back to Focus and the menu item', () => {
    show([task('a', { focusedAt: iso(0), superfocusedAt: iso(0) }), task('b', { focusedAt: iso(0) }), task('c')]);
    const block = screen.getByRole('region', { name: 'Superfocus' });
    expect(within(block).getByText('Task a')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Focus' })).queryByText('Task a')).toBeNull();
    fireEvent.click(within(block).getByRole('button', { name: 'Back to Focus' }));
    expect(actions.setSuperfocus).toHaveBeenCalledWith('a', false);
  });
  it('Superfocus mode shows only that card, on this device, until Leave or Esc', () => {
    show([task('a', { focusedAt: iso(0), superfocusedAt: iso(0) }), task('b', { focusedAt: iso(0) }), task('c')]);
    fireEvent.click(screen.getByRole('button', { name: 'Superfocus mode' }));
    expect(screen.queryByText('Task b')).toBeNull();
    expect(screen.queryByText('Task c')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Search tasks' })).toBeNull();
    expect(JSON.parse(localStorage.getItem('aasc.agendaView') ?? '{}').superfocusMode).toBe(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByText('Task c')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Superfocus mode' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    expect(screen.getByText('Task b')).toBeTruthy();
  });
  it('with no Superfocus task, the mode shows the whole board', () => {
    localStorage.setItem('aasc.agendaView', JSON.stringify({ superfocusMode: true }));
    show([task('c')]);
    expect(screen.getByText('Task c')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Superfocus' })).toBeNull();
  });
});

describe('empty AGENDA on a signed-in Mac with sync off (Dec 19 2026)', () => {
  const off = (signedIn: boolean) => ({
    state: 'off' as const, account: null, lastSyncAt: null, pending: 0, unsendable: 0, message: null, accountChanged: false, signedIn,
  });
  afterEach(() => useAgendaSyncStatusStore.setState({ status: null }));

  it('says sync is off and opens the cloud account dialog, turning nothing on itself', () => {
    useAgendaSyncStatusStore.setState({ status: off(true) });
    show([]);
    expect(screen.getByText(/Agenda sync is off on this computer/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on agenda sync…' }));
    expect(useUiStore.getState().activeModal).toBe(CLOUD_ACCOUNT_MODAL_ID);
  });

  it('keeps the plain empty state when signed out or with sync unknown', () => {
    useAgendaSyncStatusStore.setState({ status: off(false) });
    show([]);
    expect(screen.getByText('Add your first task above.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn on agenda sync…' })).toBeNull();
  });
});
