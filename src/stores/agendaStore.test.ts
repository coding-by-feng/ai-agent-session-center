// Saves that fail say so; a delete waits for its Undo; a re-read never undoes a save still on its way.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AgendaTask } from '@/types';
import { showToast } from '@/components/ui/ToastContainer';
import { UNDO_MS, useAgendaStore } from './agendaStore';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
const toast = vi.mocked(showToast);

const t = (id: string, over: Partial<AgendaTask> = {}): AgendaTask => ({
  id, title: `Task ${id}`, priority: 'medium', tags: [], completed: false, createdAt: 'c', updatedAt: 'u', ...over,
});
const S = () => useAgendaStore.getState();
const reply = (body: unknown) => ({ json: async () => body });
const ok = (data?: unknown) => reply({ ok: true, data });
const bad = () => reply({ success: false });
const fetchMock = vi.fn();
const lastAction = () => toast.mock.calls.at(-1)?.[3];

function deferred() {
  let resolve!: (v: unknown) => void;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  toast.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  useAgendaStore.setState({ tasks: new Map([['a', t('a')], ['b', t('b')]]), loading: false, loaded: true });
});
afterEach(async () => {
  fetchMock.mockResolvedValue(ok());
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('failed saves', () => {
  it('put the task back, say so, and Retry sends it again', async () => {
    fetchMock.mockResolvedValueOnce(bad());
    await S().updateTask('a', { title: 'New' });
    expect(S().tasks.get('a')?.title).toBe('Task a');
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('Not saved'), 'error', expect.any(Number), expect.objectContaining({ label: 'Retry' }));
    fetchMock.mockResolvedValueOnce(ok(t('a', { title: 'New' })));
    lastAction()?.onClick();
    await vi.advanceTimersByTimeAsync(0);
    expect(S().tasks.get('a')?.title).toBe('New');
  });
  it('an add that fails reports it and leaves no ghost', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await S().createTask({ title: 'x', priority: 'low', tags: [] }, { quiet: true })).toBe(false);
    expect(S().tasks.size).toBe(2);
    expect(toast).not.toHaveBeenCalled();
  });
  it('saves of one task go one at a time; an older failure neither undoes a newer save nor offers to', async () => {
    const first = deferred();
    fetchMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce(ok(t('a', { title: 'Two' })));
    const one = S().updateTask('a', { title: 'One' });
    const two = S().updateTask('a', { title: 'Two' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    first.resolve(bad());
    expect(await one).toBe(false);
    expect(await two).toBe(true);
    expect(S().tasks.get('a')?.title).toBe('Two');
    expect(toast.mock.calls.some((c) => c[3])).toBe(false);
  });
  it('two failures go back to the last saved copy, not to the first edit', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    await Promise.all([S().updateTask('a', { title: 'One' }), S().updateTask('a', { title: 'Two' })]);
    expect(S().tasks.get('a')?.title).toBe('Task a');
  });
  it('a failed load says so instead of looking empty', async () => {
    useAgendaStore.setState({ tasks: new Map(), loaded: false });
    fetchMock.mockResolvedValueOnce(bad());
    await S().fetchTasks();
    expect(S()).toMatchObject({ loadError: true, loaded: false, loading: false });
  });
});

describe('delete', () => {
  it('waits for the undo window, then is sent', async () => {
    fetchMock.mockResolvedValue(ok());
    await S().deleteTask('a');
    expect(S().tasks.has('a')).toBe(false);
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/agenda/a', expect.objectContaining({ method: 'DELETE' }));
  });
  it('Undo brings back the same task and sends nothing', async () => {
    await S().deleteTask('a');
    lastAction()?.onClick();
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(S().tasks.get('a')).toEqual(t('a'));
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });
  it('immediate sends it now, with no Undo (the phone asks first)', async () => {
    fetchMock.mockResolvedValue(ok());
    await S().deleteTask('a', { immediate: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/agenda/a', expect.objectContaining({ method: 'DELETE' }));
    expect(toast).not.toHaveBeenCalled();
  });
  it('a re-read meanwhile does not bring it back', async () => {
    await S().deleteTask('a');
    fetchMock.mockResolvedValueOnce(ok([t('a'), t('b')]));
    await S().fetchTasks();
    expect([...S().tasks.keys()]).toEqual(['b']);
  });
});

describe('delete races', () => {
  it('a save answered after the delete does not bring the card back, and Undo has the saved copy', async () => {
    const save = deferred();
    fetchMock.mockReturnValueOnce(save.promise);
    const p = S().updateTask('a', { title: 'New' });
    await S().deleteTask('a');
    const undo = lastAction();
    save.resolve(ok(t('a', { title: 'New' })));
    await p;
    expect(S().tasks.has('a')).toBe(false);
    undo?.onClick();
    expect(S().tasks.get('a')?.title).toBe('New');
  });
  it('404 means it is already gone', async () => {
    fetchMock.mockResolvedValueOnce({ ...bad(), status: 404 });
    await S().deleteTask('a', { immediate: true });
    expect(S().tasks.has('a')).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });
  it('a delete that fails brings it back', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await S().deleteTask('a', { immediate: true });
    expect(S().tasks.has('a')).toBe(true);
  });
});

describe('complete', () => {
  it('sends the wanted state, so a Retry after a lost answer cannot reopen it', async () => {
    fetchMock.mockRejectedValueOnce(new Error('answer lost'));
    await S().toggleTask('a');
    const retry = lastAction();
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { completed: true })]]) });
    fetchMock.mockResolvedValue(ok(t('a', { completed: true })));
    retry?.onClick();
    await vi.advanceTimersByTimeAsync(0);
    const bodies = fetchMock.mock.calls.filter(([, i]) => i?.body).map(([, i]) => JSON.parse(i.body));
    expect(bodies).toEqual([{ completed: true }, { completed: true }]);
  });
  it('offers Undo, which restores Focus too', async () => {
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { focusedAt: 'f' })]]) });
    fetchMock.mockResolvedValueOnce(ok(t('a', { completed: true })));
    await S().toggleTask('a');
    fetchMock.mockResolvedValueOnce(ok(t('a', { focusedAt: 'g' })));
    lastAction()?.onClick();
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ completed: false, focused: true });
    expect(S().tasks.get('a')).toMatchObject({ completed: false, focusedAt: 'g' });
  });
  it('reopening a task needs no Undo', async () => {
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { completed: true })]]) });
    fetchMock.mockResolvedValueOnce(ok(t('a')));
    await S().toggleTask('a');
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('Focus', () => {
  it('moves at once and keeps the server stamp', async () => {
    const r = deferred();
    fetchMock.mockReturnValueOnce(r.promise);
    const p = S().setFocused('a', true);
    expect(S().tasks.get('a')?.focusedAt).toBeTruthy();
    r.resolve(ok(t('a', { focusedAt: 'srv' })));
    await p;
    expect(S().tasks.get('a')?.focusedAt).toBe('srv');
  });
  it('an older server that ignores it gets an explanation', async () => {
    fetchMock.mockResolvedValueOnce(ok(t('a')));
    await S().setFocused('a', true);
    expect(S().tasks.get('a')?.focusedAt).toBeUndefined();
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('does not support Focus'), 'error', expect.any(Number));
  });
  it('Exit clears every focused task', async () => {
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { focusedAt: '1' })], ['b', t('b', { focusedAt: '2' })], ['c', t('c')]]) });
    fetchMock.mockImplementation(async (url: string) => ok(t(url.split('/').pop() ?? '')));
    await S().exitFocus();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect([...S().tasks.values()].some((x) => x.focusedAt)).toBe(false);
  });
});

describe('In progress and the dragged place (Dec 8 2026)', () => {
  it('▶ shows at once, sends started, and keeps the server stamp', async () => {
    const r = deferred();
    fetchMock.mockReturnValueOnce(r.promise);
    const p = S().setStarted('a', true);
    expect(S().tasks.get('a')?.startedAt).toBeTruthy();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ started: true });
    r.resolve(ok(t('a', { startedAt: 'srv' })));
    await p;
    expect(S().tasks.get('a')?.startedAt).toBe('srv');
  });
  it('⏸ clears it, and completing a task ends it', async () => {
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { startedAt: 's' })]]) });
    fetchMock.mockResolvedValueOnce(ok(t('a')));
    await S().setStarted('a', false);
    expect(S().tasks.get('a')?.startedAt).toBeUndefined();
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { startedAt: 's' })]]) });
    const r = deferred();
    fetchMock.mockReturnValueOnce(r.promise);
    const p = S().toggleTask('a');
    expect(S().tasks.get('a')?.startedAt).toBeUndefined();
    r.resolve(ok(t('a', { completed: true })));
    await p;
  });
  it('an older server that ignores ▶ gets an explanation', async () => {
    fetchMock.mockResolvedValueOnce(ok(t('a')));
    await S().setStarted('a', true);
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('does not support In progress'), 'error', expect.any(Number));
  });
  it('a drop sends the new place; entering Focus drops it', async () => {
    fetchMock.mockResolvedValueOnce(ok(t('a', { order: 15 })));
    await S().moveTask('a', 15);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ order: 15 });
    expect(S().tasks.get('a')?.order).toBe(15);
    const r = deferred();
    fetchMock.mockReturnValueOnce(r.promise);
    const p = S().setFocused('a', true);
    expect(S().tasks.get('a')?.order).toBeUndefined();
    r.resolve(ok(t('a', { focusedAt: 'f' })));
    await p;
  });
});

describe('re-reading', () => {
  it('keeps a save that is still on its way', async () => {
    const save = deferred();
    fetchMock.mockReturnValueOnce(save.promise).mockResolvedValueOnce(ok([t('a'), t('b')]));
    const p = S().updateTask('a', { title: 'New' });
    await S().fetchTasks();
    expect(S().tasks.get('a')?.title).toBe('New');
    save.resolve(ok(t('a', { title: 'New' })));
    await p;
  });
  it('a list asked for before a save finished does not replace it', async () => {
    const list = deferred();
    fetchMock.mockReturnValueOnce(list.promise).mockResolvedValueOnce(ok(t('a', { title: 'New' })));
    const p = S().fetchTasks();
    await S().updateTask('a', { title: 'New' });
    list.resolve(ok([t('a'), t('b')]));
    await p;
    expect(S().tasks.get('a')?.title).toBe('New');
  });
  it('drops a task deleted elsewhere', async () => {
    fetchMock.mockResolvedValueOnce(ok([t('b')]));
    await S().fetchTasks();
    expect([...S().tasks.keys()]).toEqual(['b']);
  });
  it('an unchanged task keeps its object, so its card does not redraw', async () => {
    const before = S().tasks.get('a');
    fetchMock.mockResolvedValueOnce(ok([t('a'), t('b')]));
    await S().fetchTasks();
    expect(S().tasks.get('a')).toBe(before);
  });
  it('a live cue re-reads only a list that was loaded, once per burst', async () => {
    fetchMock.mockResolvedValue(ok([t('a')]));
    useAgendaStore.setState({ loaded: false });
    S().noteRemoteChange();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).not.toHaveBeenCalled();
    useAgendaStore.setState({ loaded: true });
    S().noteRemoteChange();
    S().noteRemoteChange();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('a read that skipped a task being saved is made again once it settles', async () => {
    const save = deferred();
    fetchMock.mockReturnValueOnce(save.promise).mockResolvedValueOnce(ok([t('a', { title: 'B later' }), t('b')]));
    const p = S().updateTask('a', { title: 'A' });
    await S().fetchTasks();
    fetchMock.mockResolvedValueOnce(ok([t('a', { title: 'B later' }), t('b')]));
    save.resolve(ok(t('a', { title: 'A' })));
    await p;
    await vi.advanceTimersByTimeAsync(1000);
    expect(S().tasks.get('a')?.title).toBe('B later');
  });
  it('a cue retries a first read that failed', async () => {
    useAgendaStore.setState({ loaded: false, loadError: true });
    fetchMock.mockResolvedValue(ok([t('a')]));
    S().noteRemoteChange();
    await vi.advanceTimersByTimeAsync(1000);
    expect(S().loaded).toBe(true);
  });
  it('a good older answer still counts when the newer read fails', async () => {
    const older = deferred();
    fetchMock.mockReturnValueOnce(older.promise).mockRejectedValueOnce(new Error('x'));
    const p = S().fetchTasks();
    await S().fetchTasks();
    older.resolve(ok([t('z')]));
    await p;
    expect(S()).toMatchObject({ loadError: false, loading: false });
    expect([...S().tasks.keys()]).toEqual(['z']);
  });
  it('an add shows once when the live read beats its own answer, and repeats keep one id', async () => {
    const add = deferred();
    fetchMock.mockReturnValueOnce(add.promise);
    const p = S().createTask({ title: 'x', priority: 'low', tags: [] }, { id: '11111111-1111-4111-8111-111111111111' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).id).toBe('11111111-1111-4111-8111-111111111111');
    const saved = t('11111111-1111-4111-8111-111111111111');
    fetchMock.mockResolvedValueOnce(ok([saved]));
    await S().fetchTasks();
    expect([...S().tasks.keys()]).toEqual([saved.id]);
    add.resolve(ok(saved));
    await p;
    expect(S().tasks.size).toBe(1);
  });
});

// Session links (Dec 2 2026): shown at once, sent one at a time as a link or an unlink, never as the whole list.
describe('session links', () => {
  const sent = (n: number) => JSON.parse(String(fetchMock.mock.calls[n][1].body));

  it('a link shows now and sends only that link', async () => {
    const saved = t('a', { sessions: [{ sessionId: 's1', title: 'Fix', linkedAt: 'x' }] });
    const answer = deferred();
    fetchMock.mockReturnValueOnce(answer.promise);
    const done = S().linkSession('a', { sessionId: 's1', title: 'Fix' });
    expect(S().tasks.get('a')?.sessions).toEqual([expect.objectContaining({ sessionId: 's1', title: 'Fix' })]);
    expect(sent(0)).toEqual({ linkSession: { sessionId: 's1', title: 'Fix' } });
    answer.resolve(ok(saved));
    expect(await done).toBe(true);
    expect(S().tasks.get('a')?.sessions).toEqual(saved.sessions);
  });

  it('two links in a row both stay, each sent on its own', async () => {
    fetchMock
      .mockResolvedValueOnce(ok(t('a', { sessions: [{ sessionId: 's1', title: 'A', linkedAt: 'x' }] })))
      .mockResolvedValueOnce(ok(t('a', { sessions: [{ sessionId: 's1', title: 'A', linkedAt: 'x' }, { sessionId: 's2', title: 'B', linkedAt: 'y' }] })));
    const one = S().linkSession('a', { sessionId: 's1', title: 'A' });
    const two = S().linkSession('a', { sessionId: 's2', title: 'B' });
    expect(S().tasks.get('a')?.sessions?.map((l) => l.sessionId)).toEqual(['s1', 's2']);
    await Promise.all([one, two]);
    expect(sent(1)).toEqual({ linkSession: { sessionId: 's2', title: 'B' } });
    expect(S().tasks.get('a')?.sessions?.map((l) => l.sessionId)).toEqual(['s1', 's2']);
  });

  it('an unlink that fails puts the link back and offers Retry', async () => {
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { sessions: [{ sessionId: 's1', title: 'A', linkedAt: 'x' }] })]]) });
    fetchMock.mockResolvedValueOnce(bad());
    expect(await S().unlinkSession('a', 's1')).toBe(false);
    expect(sent(0)).toEqual({ unlinkSession: 's1' });
    expect(S().tasks.get('a')?.sessions).toHaveLength(1);
    expect(lastAction()).toMatchObject({ label: 'Retry' });
  });

  it('another computer\'s session (Dec 8 2026): linked with its computer, unlinked by session and computer only', async () => {
    const here = { sessionId: 's1', title: 'Here', linkedAt: 'x' };
    const there = { sessionId: 's1', title: 'There', computerId: 'air', computer: 'MacBook-Air', linkedAt: 'y' };
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { sessions: [here] })]]) });
    fetchMock.mockResolvedValueOnce(ok(t('a', { sessions: [here, there] })));
    await S().linkSession('a', { sessionId: 's1', title: 'There', computerId: 'air', computer: 'MacBook-Air' });
    expect(sent(0)).toEqual({ linkSession: { sessionId: 's1', title: 'There', computerId: 'air', computer: 'MacBook-Air' } });
    fetchMock.mockResolvedValueOnce(ok(t('a', { sessions: [here] })));
    const done = S().unlinkSession('a', 's1', 'air');
    expect(S().tasks.get('a')?.sessions).toEqual([here]);
    await done;
    expect(sent(1)).toEqual({ unlinkSession: { sessionId: 's1', computerId: 'air' } });
  });
});

// Dec 15 2026.
describe('Superfocus', () => {
  it('makes it the one task at once (in Focus), the other keeps Focus, and the server is told once', async () => {
    useAgendaStore.setState({ tasks: new Map([['a', t('a')], ['b', t('b', { focusedAt: 'f', superfocusedAt: 's' })]]) });
    fetchMock.mockResolvedValueOnce(ok(t('a', { focusedAt: 'n', superfocusedAt: 'n' })));
    const done = S().setSuperfocus('a', true);
    expect(S().tasks.get('a')).toMatchObject({ superfocusedAt: expect.any(String), focusedAt: expect.any(String) });
    expect(S().tasks.get('b')).toMatchObject({ focusedAt: 'f', superfocusedAt: undefined });
    await done;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({ superfocused: true });
  });
  it('Back to Focus keeps Focus; leaving Focus lets it go too', async () => {
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { focusedAt: 'f', superfocusedAt: 's' })]]) });
    fetchMock.mockResolvedValue(ok(t('a', { focusedAt: 'f' })));
    await S().setSuperfocus('a', false);
    expect(S().tasks.get('a')).toMatchObject({ focusedAt: 'f' });
    expect(S().tasks.get('a')?.superfocusedAt).toBeUndefined();
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { focusedAt: 'f', superfocusedAt: 's' })]]) });
    const leaving = S().setFocused('a', false);
    expect(S().tasks.get('a')?.superfocusedAt).toBeUndefined();
    await leaving;
  });
  it('says so when the server ignores it', async () => {
    fetchMock.mockResolvedValueOnce(ok(t('a', { focusedAt: 'f' })));
    await S().setSuperfocus('a', true);
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/does not support Superfocus/), 'error', expect.any(Number));
  });
});

describe('the board’s columns (Dec 29 2026)', () => {
  const body = (n = 0) => JSON.parse(String(fetchMock.mock.calls[n][1].body));
  const has = (over: Partial<AgendaTask>) => useAgendaStore.setState({ tasks: new Map([['a', t('a', over)]]) });
  it('shows a move at once and sends what it means', async () => {
    fetchMock.mockResolvedValue(ok(t('a', { startedAt: 'srv', reviewAt: 'srv' })));
    const p = S().setColumn('a', 'reviewing');
    expect(S().tasks.get('a')).toMatchObject({ startedAt: expect.any(String), reviewAt: expect.any(String) });
    await p;
    expect(body()).toEqual({ started: true, reviewing: true });
    fetchMock.mockResolvedValue(ok(t('a', { startedAt: 'srv' })));
    await S().setColumn('a', 'working');
    expect(body(1)).toEqual({ started: true });
    fetchMock.mockResolvedValue(ok(t('a')));
    await S().setColumn('a', 'pending');
    expect(body(2)).toEqual({ started: false });
    await S().setColumn('a', 'pending');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it('leaving a column drops the line about its step', async () => {
    has({ startedAt: 's', reviewAt: 'r', statusNote: 'Check me' });
    const r = deferred();
    fetchMock.mockReturnValueOnce(r.promise);
    const p = S().setColumn('a', 'working');
    expect(S().tasks.get('a')?.statusNote).toBeUndefined();
    expect(S().tasks.get('a')).toMatchObject({ startedAt: 's' });
    r.resolve(ok(t('a', { startedAt: 's' })));
    await p;
  });
  it('a shipped task goes back out of Shipped', async () => {
    has({ completed: true, completedAt: 'c' });
    fetchMock.mockResolvedValue(ok(t('a', { startedAt: 's', reviewAt: 'r' })));
    await S().setColumn('a', 'reviewing');
    expect(body()).toEqual({ completed: false, started: true, reviewing: true });
  });
  it('shipping says how many subtasks are left, and Undo puts the column and its line back', async () => {
    useAgendaStore.setState({ tasks: new Map([
      ['a', t('a', { startedAt: 's', reviewAt: 'r', statusNote: 'Check me' })], ['k', t('k', { parentId: 'a' })],
      ['g', t('g', { parentId: 'k' })], ['d', t('d', { parentId: 'a', completed: true })],
    ]) });
    fetchMock.mockResolvedValueOnce(ok(t('a', { completed: true })));
    await S().setColumn('a', 'shipped');
    expect(body()).toEqual({ completed: true });
    expect(toast.mock.calls.at(-1)?.[0]).toBe('Completed "Task a" · 2 subtasks still open');
    fetchMock.mockResolvedValueOnce(ok(t('a', { startedAt: 's2', reviewAt: 'r2', statusNote: 'Check me' })));
    lastAction()?.onClick();
    await vi.advanceTimersByTimeAsync(0);
    expect(body(1)).toEqual({ completed: false, focused: false, started: true, reviewing: true, statusNote: 'Check me' });
  });
  it('Undo after a Retry still knows what the task was', async () => {
    has({ startedAt: 's', statusNote: 'which plan?', focusedAt: 'f', order: 7 });
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await S().setColumn('a', 'shipped');
    const retry = lastAction();
    // The first try had reached the server after all.
    useAgendaStore.setState({ tasks: new Map([['a', t('a', { completed: true })]]) });
    fetchMock.mockResolvedValue(ok(t('a', { completed: true })));
    retry?.onClick();
    await vi.advanceTimersByTimeAsync(0);
    lastAction()?.onClick();
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1].body))).toEqual({ completed: false, focused: true, started: true, statusNote: 'which plan?', order: 7 });
  });
  it('a server that knows no In progress says so on a move to Working', async () => {
    fetchMock.mockResolvedValueOnce(ok(t('a')));
    await S().setColumn('a', 'working');
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('does not support In progress'), 'error', expect.any(Number));
  });
  it('an older server that ignores Reviewing gets an explanation', async () => {
    fetchMock.mockResolvedValueOnce(ok(t('a', { startedAt: 's' })));
    await S().setColumn('a', 'reviewing');
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('does not support Reviewing'), 'error', expect.any(Number));
  });
});
