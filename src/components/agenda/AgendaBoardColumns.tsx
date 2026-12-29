/**
 * AgendaBoardColumns — AGENDA's board (Dec 29 2026): Pending → Working → Reviewing → Shipped, each scrolling on its own;
 * below about 1,000px the board scrolls sideways inside itself. Which card is where is lib/agendaColumns.
 *
 * A card moves by its ⠿ (pointer, or ← / → on the keyboard; Esc cancels a drag), its arrow, or ⋯ → Move to. A session
 * moves its own task through agenda_set_status, and the card follows with the next live update. The order inside a
 * column is the board's (Focus first, then the chosen sort), so a drop says only which column.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import AgendaBoardCard, { type AgendaBoardCardProps } from '@/components/agenda/AgendaBoardCard';
import CountBadge from '@/components/ui/CountBadge';
import { AGENDA_COLUMNS, COLUMN_LABELS, columnOf, neighbourColumn, type AgendaCard, type AgendaColumn, type AgendaColumnsBoard } from '@/lib/agendaColumns';
import { focusAfterRemoval, focusCard } from '@/lib/agendaCards';
import { useAgendaStore } from '@/stores/agendaStore';
import styles from '@/styles/modules/Agenda.module.css';

/** The pointer must travel this far before a press on ⠿ becomes a drag. */
const DRAG_START_PX = 4;
/** Dragging this close to the board's side scrolls it, so a column out of view can be reached. */
const EDGE_PX = 48;
const EDGE_STEP_PX = 16;

const isColumn = (value: string | undefined): value is AgendaColumn => AGENDA_COLUMNS.some((c) => c === value);

function columnAt(x: number, y: number): AgendaColumn | null {
  const over = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-agenda-column]')?.dataset.agendaColumn;
  return isColumn(over) ? over : null;
}

const farEnough = (e: PointerEvent, p: { x: number; y: number }): boolean => Math.hypot(e.clientX - p.x, e.clientY - p.y) >= DRAG_START_PX;

interface Props extends Omit<AgendaBoardCardProps, 'card'> {
  board: AgendaColumnsBoard;
}

export default function AgendaBoardColumns({ board, ...cardProps }: Props) {
  const setColumn = useAgendaStore((s) => s.setColumn);
  const boardRef = useRef<HTMLDivElement>(null);
  const press = useRef<{ id: string; x: number; y: number; pointer: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [target, setTarget] = useState<AgendaColumn | null>(null);
  const [showOlder, setShowOlder] = useState(false);
  const [said, setSaid] = useState('');

  const end = (): void => {
    press.current = null;
    setDragging(null);
    setTarget(null);
  };

  const move = (id: string, to: AgendaColumn): void => {
    const task = useAgendaStore.getState().tasks.get(id);
    if (!task || columnOf(task) === to) return;
    void setColumn(id, to);
    setSaid(`Moved "${task.title}" to ${COLUMN_LABELS[to]}`);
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
      setTarget(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dragging]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || !(e.target instanceof Element)) return;
    const handle = e.target.closest<HTMLElement>('[data-drag-handle]');
    const id = handle?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId;
    if (!handle || !id) return;
    e.preventDefault(); // no text selection, no scroll: the handle is touch-action: none
    // The board, not the handle: a live update may redraw the card mid-drag.
    boardRef.current?.setPointerCapture?.(e.pointerId);
    press.current = { id, x: e.clientX, y: e.clientY, pointer: e.pointerId, moved: false };
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    const p = press.current;
    const el = boardRef.current;
    if (!p || !el || e.pointerId !== p.pointer) return;
    if (!p.moved) {
      if (!farEnough(e, p)) return;
      press.current = { ...p, moved: true };
      setDragging(p.id);
    }
    const box = el.getBoundingClientRect();
    if (e.clientX > box.right - EDGE_PX) el.scrollLeft += EDGE_STEP_PX;
    else if (e.clientX < box.left + EDGE_PX) el.scrollLeft -= EDGE_STEP_PX;
    setTarget(columnAt(e.clientX, e.clientY));
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>): void => {
    const p = press.current;
    if (!p || e.pointerId !== p.pointer) return;
    // Where it is let go, not what was last drawn: a quick flick ends before the page is drawn again.
    const to = p.moved || farEnough(e, p) ? columnAt(e.clientX, e.clientY) : null;
    if (to) move(p.id, to);
    end();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !(e.target instanceof Element) || !e.target.closest('[data-drag-handle]')) return;
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    const id = e.target.closest<HTMLElement>('[data-task-id]')?.dataset.taskId;
    const task = id ? useAgendaStore.getState().tasks.get(id) : undefined;
    if (step === 0 || !task) return;
    e.preventDefault();
    e.stopPropagation(); // the page's own arrow keys (useAgendaKeys) must not move the focus too
    // One column a press: a held key would run the card into Shipped.
    const to = e.repeat ? null : neighbourColumn(columnOf(task), step);
    if (!to) return;
    focusAfterRemoval(task.id); // where the focus stays if a filter hides the moved card
    move(task.id, to);
    // The card is drawn again in its new column: the focus follows it.
    requestAnimationFrame(() => focusCard(task.id, '[data-drag-handle]'));
  };

  const list = (cards: AgendaCard[]) => (
    <ul role="list" className={styles.boardList}>
      {cards.map((card) => (
        <li key={card.task.id} className={dragging === card.task.id ? styles.dragSource : undefined}>
          <AgendaBoardCard card={card} {...cardProps} />
        </li>
      ))}
    </ul>
  );
  const from = dragging ? useAgendaStore.getState().tasks.get(dragging) : undefined;

  return (
    <div
      ref={boardRef}
      className={styles.board}
      data-dragging={dragging ? '' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
    >
      {AGENDA_COLUMNS.map((id) => {
        const cards = board.columns[id];
        return (
          <section
            key={id}
            className={`${styles.boardColumn}${target === id && from && columnOf(from) !== id ? ` ${styles.boardTarget}` : ''}`}
            data-agenda-column={id}
            aria-label={`${COLUMN_LABELS[id]}, ${cards.length} ${cards.length === 1 ? 'task' : 'tasks'}`}
          >
            <h2 className={styles.boardHeading}>
              {COLUMN_LABELS[id]}
              <CountBadge count={cards.length} />
            </h2>
            <div className={styles.boardScroll}>
              {list(cards)}
              {id === 'shipped' && board.older.length > 0 && (
                <>
                  <button type="button" className={styles.boardOlder} aria-expanded={showOlder} onClick={() => setShowOlder(!showOlder)}>
                    {`Older (${board.older.length})`}
                    <span className={showOlder ? styles.foldChevron : styles.foldChevronShut} aria-hidden="true">▾</span>
                  </button>
                  {showOlder && list(board.older)}
                </>
              )}
            </div>
          </section>
        );
      })}
      <span className={styles.srOnly} role="status">{said}</span>
    </div>
  );
}
