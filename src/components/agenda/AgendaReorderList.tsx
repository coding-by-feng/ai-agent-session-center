/**
 * AgendaReorderList — a list of agenda cards that can be put in another order (Dec 8 2026).
 *
 *   ┌──────┐ ┌──────┐ ┃ ┌──────┐     drag a card by its ⠿ (AgendaTaskCard's handle): the line shows where it lands,
 *   │ A  ⠿ │ │ B  ⠿ │ ┃ │ D  ⠿ │     the card being moved is dimmed. Esc cancels. On the keyboard, ⠿ + an arrow key
 *   └──────┘ └──────┘ ┃ └──────┘     moves the card one place.
 *
 * Only the ⠿ handle starts a drag, so a click on the card still opens it and its text stays selectable. The drop is
 * saved as one number on the moved card (lib/agendaOrder.orderForMove → agendaStore.moveTask). Without `section`
 * the list is drawn as before, with no handles (the task list in any sort but Manual, the completed tasks).
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { orderForMove, type AgendaOrderSection } from '@/lib/agendaOrder';
import { useAgendaStore } from '@/stores/agendaStore';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

/** The pointer must travel this far before a press on ⠿ becomes a drag. */
const DRAG_START_PX = 4;

interface Drop {
  id: string;
  after: boolean;
}

interface Props {
  tasks: AgendaTask[];
  /** Set when the cards can be dragged: which order the drop is saved into. */
  section?: AgendaOrderSection;
  /** Cards (side by side, wrapping) or rows (one under another): which half of a card means "after it". */
  layout: 'cards' | 'list';
  id?: string;
  className: string;
  renderTask: (task: AgendaTask, draggable: boolean) => ReactNode;
}

export default function AgendaReorderList({ tasks, section, layout, id, className, renderTask }: Props) {
  const moveTask = useAgendaStore((s) => s.moveTask);
  const listRef = useRef<HTMLUListElement>(null);
  const press = useRef<{ id: string; x: number; y: number; pointer: number } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const draggable = !!section && tasks.length > 1;

  const move = (movedId: string, toIndex: number): void => {
    if (!section) return;
    const order = orderForMove(tasks, movedId, toIndex, section);
    if (order !== null) void moveTask(movedId, order);
  };

  const end = (): void => {
    press.current = null;
    setDragging(null);
    setDrop(null);
  };

  // Esc cancels a drag wherever the focus is: a press on ⠿ does not move the focus to it.
  useEffect(() => {
    if (!dragging) return undefined;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      press.current = null;
      setDragging(null);
      setDrop(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dragging]);

  const onPointerDown = (e: PointerEvent<HTMLUListElement>): void => {
    if (!draggable || e.button !== 0 || !(e.target instanceof Element)) return;
    const handle = e.target.closest<HTMLElement>('[data-drag-handle]');
    const taskId = handle?.closest<HTMLElement>('[data-reorder-id]')?.dataset.reorderId;
    if (!handle || !taskId) return;
    e.preventDefault(); // no text selection, no scroll: the handle is touch-action: none
    handle.setPointerCapture(e.pointerId);
    press.current = { id: taskId, x: e.clientX, y: e.clientY, pointer: e.pointerId };
  };

  const onPointerMove = (e: PointerEvent<HTMLUListElement>): void => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointer) return;
    if (!dragging) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_START_PX) return;
      setDragging(p.id);
    }
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-reorder-id]');
    if (!over || !listRef.current?.contains(over) || over.dataset.reorderId === p.id) {
      setDrop(null);
      return;
    }
    const box = over.getBoundingClientRect();
    const after = layout === 'cards' ? e.clientX > box.left + box.width / 2 : e.clientY > box.top + box.height / 2;
    const target = over.dataset.reorderId ?? '';
    setDrop((d) => (d && d.id === target && d.after === after ? d : { id: target, after }));
  };

  const onPointerUp = (e: PointerEvent<HTMLUListElement>): void => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointer) return;
    if (dragging && drop) {
      const rest = tasks.filter((t) => t.id !== p.id);
      const at = rest.findIndex((t) => t.id === drop.id);
      if (at >= 0) move(p.id, at + (drop.after ? 1 : 0));
    }
    end();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>): void => {
    if (!(e.target instanceof Element)) return;
    const handle = e.target.closest<HTMLElement>('[data-drag-handle]');
    const taskId = handle?.closest<HTMLElement>('[data-reorder-id]')?.dataset.reorderId;
    if (!draggable || !handle || !taskId) return;
    const step = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : 0;
    if (step === 0) return;
    e.preventDefault();
    e.stopPropagation(); // the board's own arrow keys (useAgendaKeys) must not move the selection too
    const from = tasks.findIndex((t) => t.id === taskId);
    if (from < 0 || from + step < 0 || from + step >= tasks.length) return;
    move(taskId, from + step);
    // A moved node loses focus in Chromium: put it back on the same card's handle once it is redrawn.
    requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-reorder-id="${CSS.escape(taskId)}"] [data-drag-handle]`)?.focus();
    });
  };

  return (
    // role="list": Safari/VoiceOver drops list semantics once list-style is none.
    <ul
      ref={listRef}
      id={id}
      className={className}
      role="list"
      data-reorder-layout={layout}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
    >
      {tasks.map((task) => {
        const cls = [
          dragging === task.id && styles.dragSource,
          drop?.id === task.id && (drop.after ? styles.dropAfter : styles.dropBefore),
        ].filter(Boolean).join(' ');
        return (
          <li key={task.id} data-reorder-id={task.id} className={cls || undefined}>
            {renderTask(task, draggable)}
          </li>
        );
      })}
    </ul>
  );
}
