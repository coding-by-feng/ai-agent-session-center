// Rich agenda details (Dec 19 2026): the add box's composer, the details field and the card's attachments.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { MemoryRouter } from 'react-router';
import AddTaskForm from '@/components/agenda/AddTaskForm';
import AgendaDetailsField from '@/components/agenda/AgendaDetailsField';
import AgendaCardMedia from '@/components/agenda/AgendaCardMedia';
import { useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import { useAgendaMediaStore, type AgendaMediaItem } from '@/stores/agendaMediaStore';
import { useRoomStore } from '@/stores/roomStore';

const ID = 'b'.repeat(32);
const item = (over: Partial<AgendaMediaItem> = {}): AgendaMediaItem => ({
  id: ID, taskId: 't1', name: 'shot.png', mime: 'image/png', bytes: 2048, inline: true,
  url: `/api/agenda-media/${ID}.png`, createdAt: 1, ...over,
});

let upload: ReturnType<typeof vi.fn>;
let remove: ReturnType<typeof vi.fn>;
beforeEach(() => {
  upload = vi.fn(async (taskId: string, file: File) => ({ ok: true, item: item({ taskId, name: file.name }) }));
  remove = vi.fn(async () => true);
  useAgendaMediaStore.setState({ byTask: new Map(), loaded: true, upload, remove, load: vi.fn(async () => {}) } as never);
  useAgendaViewStore.setState({ draft: '', draftId: null, failedAdds: [], room: 'all' } as never);
  useRoomStore.setState({ rooms: [] } as never);
});
afterEach(() => cleanup());

describe('AgendaDetailsField', () => {
  function Harness({ initial = '' }: { initial?: string }) {
    const [value, setValue] = [initial, vi.fn()];
    return <AgendaDetailsField taskId="t1" value={value} onChange={setValue} />;
  }

  it('wraps the selection in bold from the toolbar', () => {
    const onChange = vi.fn();
    render(<AgendaDetailsField taskId="t1" value="make it bold" onChange={onChange} />);
    const area = screen.getByRole('textbox', { name: 'Details' }) as HTMLTextAreaElement;
    area.setSelectionRange(8, 12);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(onChange).toHaveBeenLastCalledWith('make it **bold**');
  });

  it('uploads a picked picture against the task and puts it in the text', async () => {
    const onChange = vi.fn();
    render(<AgendaDetailsField taskId="t1" value="" onChange={onChange} />);
    const file = new File(['x'], 'shot.png', { type: 'image/png' });
    await act(async () => { fireEvent.change(screen.getByTestId('agenda-media-input'), { target: { files: [file] } }); });
    expect(upload).toHaveBeenCalledWith('t1', file);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.stringContaining(`](/api/agenda-media/${ID}.png)`)));
  });

  it('attaches any other file without writing it into the text', async () => {
    const onChange = vi.fn();
    render(<AgendaDetailsField taskId="t1" value="" onChange={onChange} />);
    upload.mockResolvedValueOnce({ ok: true, item: item({ name: 'plan.pdf', mime: 'application/pdf', inline: false, url: `/api/agenda-media/${ID}.pdf` }) });
    const file = new File(['x'], 'plan.pdf', { type: 'application/pdf' });
    await act(async () => { fireEvent.change(screen.getByTestId('agenda-file-input'), { target: { files: [file] } }); });
    expect(upload).toHaveBeenCalledWith('t1', file);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('lists attachments, and removing one drops its link from the text', async () => {
    useAgendaMediaStore.setState({ byTask: new Map([['t1', [item()]]]) } as never);
    const onChange = vi.fn();
    render(<AgendaDetailsField taskId="t1" value={`see\n![shot.png](/api/agenda-media/${ID}.png)\n`} onChange={onChange} />);
    expect(screen.getByRole('link', { name: 'shot.png' })).toHaveAttribute('href', `/api/agenda-media/${ID}.png`);
    expect(screen.getByText('2 KB')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove shot.png' })); });
    expect(remove).toHaveBeenCalledWith(ID);
    expect(onChange).toHaveBeenCalledWith('see\n');
  });

  it('counts characters only near the limit, and flags going over', () => {
    const { rerender } = render(<Harness initial="short" />);
    expect(screen.queryByText(/characters$/)).toBeNull();
    rerender(<Harness initial={'x'.repeat(5001)} />);
    expect(screen.getByRole('alert')).toHaveTextContent('5,001 / 5,000 characters');
  });
});

describe('AddTaskForm composer', () => {
  it('opens with More details and adds the task with its details, under the id its files went to', async () => {
    const createTask = vi.fn(async () => true);
    useAgendaStore.setState({ createTask } as never);
    render(<MemoryRouter><AddTaskForm inputRef={createRef()} now={new Date('2026-12-19T09:00:00')} /></MemoryRouter>);
    expect(screen.queryByRole('group', { name: 'Details' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More details' }));
    act(() => { useAgendaViewStore.getState().setDraft('Renew certificate'); });
    const file = new File(['x'], 'shot.png', { type: 'image/png' });
    await act(async () => { fireEvent.change(screen.getByTestId('agenda-media-input'), { target: { files: [file] } }); });
    const uploadedFor = upload.mock.calls[0][0] as string;
    fireEvent.change(screen.getByRole('textbox', { name: 'Details' }), { target: { value: 'Check **expiry**' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add task' })); });
    expect(createTask).toHaveBeenCalledTimes(1);
    const [data, opts] = createTask.mock.calls[0] as unknown as [{ title: string; description?: string }, { id: string }];
    expect(data.title).toBe('Renew certificate');
    expect(data.description).toBe('Check **expiry**');
    expect(opts.id).toBe(uploadedFor);
    expect(screen.queryByRole('group', { name: 'Details' })).toBeNull();
  });

  it('keeps everything when the add fails', async () => {
    useAgendaStore.setState({ createTask: vi.fn(async () => false) } as never);
    render(<MemoryRouter><AddTaskForm inputRef={createRef()} now={new Date('2026-12-19T09:00:00')} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'More details' }));
    act(() => { useAgendaViewStore.getState().setDraft('Renew certificate'); });
    fireEvent.change(screen.getByRole('textbox', { name: 'Details' }), { target: { value: 'notes' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add task' })); });
    expect(screen.getByRole('textbox', { name: 'Details' })).toHaveValue('notes');
    expect(useAgendaViewStore.getState().draft).toBe('Renew certificate');
  });
});

describe('AgendaCardMedia', () => {
  it('shows nothing for a task without attachments', () => {
    const { container } = render(<AgendaCardMedia taskId="t1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows at most three thumbnails and the full count', () => {
    const many = ['1', '2', '3', '4'].map((n) => item({ id: n.repeat(32), name: `${n}.png`, url: `/api/agenda-media/${n.repeat(32)}.png` }));
    useAgendaMediaStore.setState({ byTask: new Map([['t1', many]]) } as never);
    const { container } = render(<AgendaCardMedia taskId="t1" />);
    expect(screen.getByRole('img', { name: '4 attachments' })).toBeInTheDocument();
    expect(container.querySelectorAll('img')).toHaveLength(3);
  });
});
