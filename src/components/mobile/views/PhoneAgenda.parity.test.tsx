// The phone Agenda's Dec 19 2026 parity (plan D4–D6): rooms, subtasks, link status words and formatted details.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AgendaTask, Session } from '@/types';
import { useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import { useAgendaMediaStore } from '@/stores/agendaMediaStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useRoomStore, type Room } from '@/stores/roomStore';

vi.mock('../app/listPane', () => ({ useOpenScreen: () => vi.fn() }));
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
vi.mock('@/components/session/NoteMarkdown', () => ({ default: ({ text }: { text: string }) => <div data-testid="formatted">{text.replace(/\*\*/g, '')}</div> }));

import PhoneAgenda from './PhoneAgenda';

const recent = new Date().toISOString();
const task = (id: string, over: Partial<AgendaTask> = {}): AgendaTask => ({
  id, title: `Task ${id}`, priority: 'medium', tags: [], completed: false, createdAt: recent, updatedAt: recent, ...over,
});
const rooms = [
  { id: 'r1', name: 'Mobile', sessionIds: [], collapsed: false, createdAt: 0, roomIndex: 0 },
  { id: 'r2', name: 'Phone', parentId: 'r1', sessionIds: [], collapsed: false, createdAt: 0, roomIndex: 1 },
] as unknown as Room[];

let actions: Record<string, ReturnType<typeof vi.fn>>;
function setTasks(list: AgendaTask[]) {
  useAgendaStore.setState({
    tasks: new Map(list.map((t) => [t.id, t])),
    loading: false,
    filter: { search: '', priority: 'all', tag: 'all', showCompleted: false, sortBy: 'priority' },
    ...actions,
  } as never);
}
const open = async (title: string) => {
  await userEvent.setup().click(screen.getByText(title));
  return screen.getByRole('form', { name: `Edit "${title}"` });
};

beforeEach(() => {
  actions = Object.fromEntries(['fetchTasks', 'createTask', 'updateTask', 'deleteTask', 'toggleTask', 'linkSession', 'unlinkSession']
    .map((k) => [k, vi.fn(async () => true)]));
  useAgendaViewStore.setState({ quick: 'all', groupBy: 'priority', focusCollapsed: false, room: 'all' });
  useSessionStore.setState({ sessions: new Map() });
  useRoomStore.setState({ rooms });
  useAgendaMediaStore.setState({ loaded: true, byTask: new Map() } as never);
});
afterEach(() => localStorage.clear());

describe('PhoneAgenda — rooms (D4)', () => {
  it('says the room on the row and files the task under a sub-room from the sheet', async () => {
    setTasks([task('a', { title: 'Ship it', room: { id: 'r1', name: 'Mobile' } as AgendaTask['room'] })]);
    render(<PhoneAgenda />);
    expect(screen.getByText(/Mobile/, { selector: 'span' })).toBeInTheDocument();
    const form = await open('Ship it');
    const select = within(form).getByLabelText('Room') as HTMLSelectElement;
    await userEvent.setup().selectOptions(select, 'r2');
    expect(actions.updateTask).toHaveBeenCalledWith('a', expect.objectContaining({ room: expect.objectContaining({ id: 'r2' }) }));
  });

  it('Ungrouped clears the room', async () => {
    setTasks([task('a', { title: 'Ship it', room: { id: 'r1', name: 'Mobile' } as AgendaTask['room'] })]);
    render(<PhoneAgenda />);
    const form = await open('Ship it');
    await userEvent.setup().selectOptions(within(form).getByLabelText('Room'), '');
    expect(actions.updateTask).toHaveBeenCalledWith('a', { room: null });
  });
});

describe('PhoneAgenda — subtasks (D5)', () => {
  it('nests a subtask under its parent, counts done of all, and folds it away', async () => {
    setTasks([task('p', { title: 'Release' }), task('c1', { title: 'Notes', parentId: 'p' }), task('c2', { title: 'Build', parentId: 'p', completed: true })]);
    render(<PhoneAgenda />);
    expect(screen.getByText(/1\/2 subtasks/)).toBeInTheDocument();
    expect(screen.getByText('Notes').closest('li')).toHaveAttribute('data-depth', '1');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Hide the subtasks of "Release"' }));
    expect(screen.queryByText('Notes')).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show the subtasks of "Release"' }));
    expect(screen.getByText('Notes')).toBeInTheDocument();
  });

  it('adds a subtask from the sheet, under the task and in its room', async () => {
    setTasks([task('p', { title: 'Release', room: { id: 'r1', name: 'Mobile' } as AgendaTask['room'] })]);
    render(<PhoneAgenda />);
    const form = await open('Release');
    const user = userEvent.setup();
    await user.click(within(form).getByRole('button', { name: '＋ Subtask' }));
    await user.type(within(form).getByLabelText('Subtask title'), 'Write notes');
    await user.click(within(form).getByRole('button', { name: 'Add' }));
    expect(actions.createTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Write notes', parentId: 'p', room: expect.objectContaining({ id: 'r1' }) }));
    // The sheet stayed open: the outer form did not submit.
    expect(actions.updateTask).not.toHaveBeenCalled();
  });

  it('a subtask’s sheet names its parent and opens it', async () => {
    setTasks([task('p', { title: 'Release' }), task('c1', { title: 'Notes', parentId: 'p' })]);
    render(<PhoneAgenda />);
    const form = await open('Notes');
    await userEvent.setup().click(within(form).getByRole('button', { name: 'Release ›' }));
    expect(screen.getByRole('form', { name: 'Edit "Release"' })).toBeInTheDocument();
  });
});

describe('PhoneAgenda — links and details (D4, D6)', () => {
  it('says a linked session needs an answer', async () => {
    useSessionStore.setState({ sessions: new Map([['s1', { sessionId: 's1', title: 'Exmouth', status: 'input', projectName: 'p', lastActivityAt: 1, events: [], promptHistory: [] } as unknown as Session]]) });
    setTasks([task('a', { title: 'Ship it', sessions: [{ sessionId: 's1', title: 'Exmouth', linkedAt: recent }] as AgendaTask['sessions'] })]);
    render(<PhoneAgenda />);
    const form = await open('Ship it');
    expect(within(form).getByText(/needs answer/)).toBeInTheDocument();
  });

  it('shows the details formatted, read-only', async () => {
    setTasks([task('a', { title: 'Ship it', description: '**Bold** step' })]);
    render(<PhoneAgenda />);
    const form = await open('Ship it');
    expect(await within(form).findByTestId('formatted')).toHaveTextContent('Bold step');
  });
});

describe('PhoneAgenda — attachments (D10)', () => {
  const item = { id: 'f'.repeat(32), taskId: 'a', name: 'shot.png', mime: 'image/png', bytes: 2048, inline: true, url: '/api/agenda-media/x.png', createdAt: 1 };

  it('lists a task’s files, removes one, and adds a picked file', async () => {
    const upload = vi.fn(async () => ({ ok: true as const, item }));
    const remove = vi.fn(async () => true);
    useAgendaMediaStore.setState({ loaded: true, byTask: new Map([['a', [item]]]), upload, remove } as never);
    setTasks([task('a', { title: 'Ship it' })]);
    render(<PhoneAgenda />);
    const form = await open('Ship it');
    const user = userEvent.setup();
    expect(within(form).getByText('shot.png')).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Remove shot.png' }));
    expect(remove).toHaveBeenCalledWith(item.id);
    const file = new File(['abc'], 'notes.txt', { type: 'text/plain' });
    await user.upload(within(form).getByTestId('agenda-attach-input'), file);
    expect(upload).toHaveBeenCalledWith('a', file);
  });
});
