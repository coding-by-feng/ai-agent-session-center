import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import AgendaTaskEditor, { AGENDA_EDITOR_MODAL } from '@/components/agenda/AgendaTaskEditor';
import { useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import { useRoomStore } from '@/stores/roomStore';
import { useUiStore } from '@/stores/uiStore';
import type { AgendaTask } from '@/types';
import type { Room } from '@/types/room';

const deploy: Room = { id: 'dep', name: 'Deploy', sessionIds: [], collapsed: false, createdAt: 1 } as Room;
const task: AgendaTask = {
  id: 't1', title: 'Ship it', priority: 'medium', tags: [], completed: false,
  room: { id: 'dep', name: 'Deploy' }, createdAt: '2026-12-18T00:00:00.000Z', updatedAt: '2026-12-18T00:00:00.000Z',
};

describe('AgendaTaskEditor — the room (review, Dec 18 2026)', () => {
  let updateTask: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    updateTask = vi.fn(async () => true);
    useAgendaStore.setState({ tasks: new Map([[task.id, task]]), updateTask } as never);
    useAgendaViewStore.setState({ drafts: new Map() } as never);
    useRoomStore.setState({ rooms: [] } as never);
    useUiStore.getState().openModal(AGENDA_EDITOR_MODAL);
  });
  afterEach(() => { cleanup(); useUiStore.getState().closeModal?.(); });

  it('rooms that load after it opens do not turn a title edit into a move to Ungrouped', async () => {
    render(<AgendaTaskEditor task={task} />);
    act(() => { useRoomStore.setState({ rooms: [deploy] } as never); });
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Ship it today' } });
    await act(async () => { fireEvent.submit(screen.getByRole('textbox', { name: 'Title' }).closest('form')!); });
    expect(updateTask).toHaveBeenCalledTimes(1);
    expect(updateTask.mock.calls[0][1]).toEqual({ title: 'Ship it today' });
  });

  it('a room deleted while it is open is not sent as a move to Ungrouped', async () => {
    const other: Room = { ...deploy, id: 'aasc', name: 'AASC' };
    useRoomStore.setState({ rooms: [deploy, other] } as never);
    render(<AgendaTaskEditor task={task} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Room' }), { target: { value: 'aasc' } });
    act(() => { useRoomStore.setState({ rooms: [deploy] } as never); });
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Ship it today' } });
    await act(async () => { fireEvent.submit(screen.getByRole('textbox', { name: 'Title' }).closest('form')!); });
    expect(updateTask.mock.calls[0][1]).toEqual({ title: 'Ship it today' });
  });
});
