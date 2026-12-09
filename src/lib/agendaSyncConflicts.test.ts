// The "Changed on another computer" toast (Dec 8 2026): one toast per announcement, and Undo puts this Mac's values back.
import { afterEach, describe, expect, it, vi } from 'vitest';

const showToast = vi.fn();
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: (...a: unknown[]) => showToast(...a) }));

import { showAgendaSyncConflicts, undoAgendaConflict, CONFLICT_TOAST_MS } from './agendaSyncConflicts';
import { useAgendaStore } from '@/stores/agendaStore';
import type { AgendaTask } from '@/types';

const task: AgendaTask = { id: 't1', title: 'Theirs', priority: 'medium', tags: [], completed: true, createdAt: 'c', updatedAt: 'u' };

afterEach(() => {
  showToast.mockReset();
  vi.restoreAllMocks();
});

describe('showAgendaSyncConflicts', () => {
  it('names the task when one lost, counts them when several did, and says nothing for none', () => {
    showAgendaSyncConflicts([]);
    expect(showToast).not.toHaveBeenCalled();
    showAgendaSyncConflicts([{ taskId: 't1', title: 'Theirs', lost: { title: 'Mine' } }]);
    expect(showToast).toHaveBeenLastCalledWith('Changed on another computer: "Theirs"', 'warning', CONFLICT_TOAST_MS, expect.objectContaining({ label: 'Undo' }));
    showAgendaSyncConflicts([{ taskId: 't1', title: 'A', lost: {} }, { taskId: 't2', title: 'B', lost: {} }]);
    expect(showToast).toHaveBeenLastCalledWith('2 tasks were changed on another computer', 'warning', CONFLICT_TOAST_MS, expect.anything());
  });
});

describe('undoAgendaConflict', () => {
  it('re-applies the lost fields as an edit and sets the lost completion outright', async () => {
    useAgendaStore.setState({ tasks: new Map([['t1', task]]) });
    const updateTask = vi.spyOn(useAgendaStore.getState(), 'updateTask').mockResolvedValue(true);
    const setCompleted = vi.spyOn(useAgendaStore.getState(), 'setCompleted').mockResolvedValue();
    const toggleTask = vi.spyOn(useAgendaStore.getState(), 'toggleTask').mockResolvedValue();
    await undoAgendaConflict({ taskId: 't1', title: 'Theirs', lost: { title: 'Mine', dueDate: null, completed: false } });
    expect(updateTask).toHaveBeenCalledWith('t1', { title: 'Mine', dueDate: null });
    expect(setCompleted).toHaveBeenCalledWith('t1', false);
    expect(toggleTask).not.toHaveBeenCalled();
  });

  it('is idempotent: two windows undoing the same conflict end in the same state', async () => {
    useAgendaStore.setState({ tasks: new Map([['t1', task]]) });
    const setCompleted = vi.spyOn(useAgendaStore.getState(), 'setCompleted').mockResolvedValue();
    const conflict = { taskId: 't1', title: 'Theirs', lost: { completed: false } };
    await undoAgendaConflict(conflict);
    await undoAgendaConflict(conflict);
    expect(setCompleted.mock.calls).toEqual([['t1', false], ['t1', false]]);
  });

  it('sends no edit when only completion was lost', async () => {
    useAgendaStore.setState({ tasks: new Map([['t1', task]]) });
    const updateTask = vi.spyOn(useAgendaStore.getState(), 'updateTask').mockResolvedValue(true);
    vi.spyOn(useAgendaStore.getState(), 'setCompleted').mockResolvedValue();
    await undoAgendaConflict({ taskId: 't1', title: 'Theirs', lost: { completed: true } });
    expect(updateTask).not.toHaveBeenCalled();
  });
});
