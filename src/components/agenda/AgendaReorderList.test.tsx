// Dragging agenda cards into another order (Dec 8 2026), and the card's ▶ In progress.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render as rtlRender, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { ReactElement } from 'react';
import type { AgendaTask } from '@/types';
import AgendaReorderList from './AgendaReorderList';
import AgendaTaskCard from './AgendaTaskCard';
import { useAgendaStore } from '@/stores/agendaStore';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

const t = (id: string, order: number, over: Partial<AgendaTask> = {}): AgendaTask => ({
  id, title: `Task ${id}`, priority: 'medium', tags: [], completed: false, createdAt: 'c', updatedAt: 'u', order, ...over,
});
const tasks = [t('a', 10), t('b', 20), t('c', 30)];
const moveTask = vi.fn(async () => {});
const setStarted = vi.fn(async () => {});
const NOW = new Date('2026-12-08T12:00:00Z');
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: MemoryRouter });

function show(section: 'focus' | 'list' | undefined, list = tasks) {
  return render(
    <AgendaReorderList
      tasks={list}
      section={section}
      layout="cards"
      className="x"
      renderTask={(task, draggable) => (
        <AgendaTaskCard task={task} now={NOW} draggable={draggable} onEdit={vi.fn()} onQueue={vi.fn()} onLink={vi.fn()} />
      )}
    />,
  );
}

beforeEach(() => {
  moveTask.mockClear();
  setStarted.mockClear();
  useAgendaStore.setState({ moveTask, setStarted, tasks: new Map(tasks.map((x) => [x.id, x])) });
});

describe('AgendaReorderList', () => {
  it('no handles without a section, or with a single card', () => {
    show(undefined);
    expect(screen.queryByRole('button', { name: /^Move/ })).toBeNull();
  });
  it('one card alone has no handle', () => {
    show('focus', [tasks[0]]);
    expect(screen.queryByRole('button', { name: /^Move/ })).toBeNull();
  });
  it('arrow keys on ⠿ move the card one place and save it between its new neighbours', () => {
    show('list');
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move "Task a"' }), { key: 'ArrowRight' });
    expect(moveTask).toHaveBeenCalledWith('a', 25);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move "Task c"' }), { key: 'ArrowUp' });
    expect(moveTask).toHaveBeenLastCalledWith('c', 15);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move "Task a"' }), { key: 'ArrowLeft' });
    expect(moveTask).toHaveBeenCalledTimes(2); // already first
  });
  it('a pointer drag from ⠿ shows the drop line and saves on release; the card does not open', () => {
    const { container } = show('focus');
    const items = [...container.querySelectorAll('li')];
    items.forEach((li, i) => {
      li.getBoundingClientRect = () => ({ left: i * 100, width: 100, top: 0, height: 50, right: i * 100 + 100, bottom: 50, x: i * 100, y: 0, toJSON: () => ({}) });
    });
    document.elementFromPoint = vi.fn((x: number) => items[Math.floor(x / 100)] ?? null);
    const handle = screen.getByRole('button', { name: 'Move "Task a"' });
    handle.setPointerCapture = vi.fn();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 280, clientY: 10 }); // right half of c
    expect(items[0].className).toMatch(/dragSource/);
    expect(items[2].className).toMatch(/dropAfter/);
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 280, clientY: 10 });
    expect(moveTask).toHaveBeenCalledWith('a', 1030);
    expect(items[0].className).not.toMatch(/dragSource/);
  });
  it('Esc cancels a drag: nothing is saved', () => {
    const { container } = show('focus');
    const items = [...container.querySelectorAll('li')];
    items.forEach((li, i) => {
      li.getBoundingClientRect = () => ({ left: i * 100, width: 100, top: 0, height: 50, right: i * 100 + 100, bottom: 50, x: i * 100, y: 0, toJSON: () => ({}) });
    });
    document.elementFromPoint = vi.fn((x: number) => items[Math.floor(x / 100)] ?? null);
    const handle = screen.getByRole('button', { name: 'Move "Task a"' });
    handle.setPointerCapture = vi.fn();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 150, clientY: 10 });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 150, clientY: 10 });
    expect(moveTask).not.toHaveBeenCalled();
  });
});

describe('▶ In progress on a card', () => {
  it('starts it; a started card shows ⏸, the chip and the lit edge, and ⏸ stops it', () => {
    const { rerender, container } = render(<AgendaTaskCard task={tasks[0]} now={NOW} onEdit={vi.fn()} onQueue={vi.fn()} onLink={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start: Task a' }));
    expect(setStarted).toHaveBeenCalledWith('a', true);
    rerender(<AgendaTaskCard task={{ ...tasks[0], startedAt: '2026-12-08T11:48:00Z' }} now={NOW} onEdit={vi.fn()} onQueue={vi.fn()} onLink={vi.fn()} />);
    const stop = screen.getByRole('button', { name: 'Stop: Task a' });
    expect(stop.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('In progress · 12m')).toBeTruthy();
    expect((container.firstChild as HTMLElement).className).toMatch(/inProgress/);
    fireEvent.click(stop);
    expect(setStarted).toHaveBeenLastCalledWith('a', false);
  });
  it('a completed task has no ▶ and no chip', () => {
    render(<AgendaTaskCard task={{ ...tasks[0], completed: true, startedAt: 'x' }} now={NOW} onEdit={vi.fn()} onQueue={vi.fn()} onLink={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /Start|Stop/ })).toBeNull();
    expect(screen.queryByText(/In progress/)).toBeNull();
  });
});
