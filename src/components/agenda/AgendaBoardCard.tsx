/**
 * AgendaBoardCard — one task on the board (Dec 29 2026), shorter than AgendaTaskCard: title, one line of details, what is
 * happening to it (AgendaStepLine), its sessions, its subtasks, and the arrow to the next column. The rest is in ⋯.
 *
 *   ┌───────────────────────┐
 *   │ ◎ Exmouth local env  ⠿│   ⠿ drags it to another column (AgendaBoardColumns); on the keyboard, ⠿ + ← / →
 *   │ ⌁ Exmouth ENV         │
 *   │ ☐ Write the notes     │   open subtasks, a few at a time
 *   │ ● Working · 12m   → ⋯ │   Reviewing: ← ✓ ⋯; a longer line takes a row of its own
 *   └───────────────────────┘
 */
import { memo, useState, type MouseEvent } from 'react';
import AgendaCardMedia from '@/components/agenda/AgendaCardMedia';
import AgendaDueChip from '@/components/agenda/AgendaDueChip';
import AgendaRoomLabel from '@/components/agenda/AgendaRoomLabel';
import AgendaSessionChips from '@/components/agenda/AgendaSessionChips';
import AgendaStepLine from '@/components/agenda/AgendaStepLine';
import TaskText from '@/components/agenda/TaskText';
import { FocusIcon, GripIcon, NextColumnIcon, PreviousColumnIcon, ShipIcon, SuperfocusIcon } from '@/components/agenda/agendaIcons';
import IconButton from '@/components/ui/IconButton';
import Menu from '@/components/ui/Menu';
import { MoreActionsIcon } from '@/components/ui/icons';
import { COLUMN_LABELS, columnOf, neighbourColumn, shippedDay, type AgendaCard, type AgendaColumn } from '@/lib/agendaColumns';
import { ageLabel } from '@/lib/agendaBoard';
import { focusAfterRemoval } from '@/lib/agendaCards';
import { detailsSnippet } from '@/lib/agendaMarkdown';
import { PRIORITY_CLASS, agendaMenuSections, type AgendaMenuActions } from '@/lib/agendaTaskMenu';
import { PRIORITY_LABELS } from '@/lib/agendaTasks';
import { nestRows } from '@/lib/agendaTree';
import { isUnsavedTask, useAgendaStore } from '@/stores/agendaStore';
import styles from '@/styles/modules/Agenda.module.css';

/** Open subtasks shown before "Show all". */
const SUBTASKS_SHOWN = 3;
const MAX_INDENT = 3;

export interface AgendaBoardCardProps {
  card: AgendaCard;
  now: Date;
  onEdit: (id: string) => void;
  onQueue: (id: string) => void;
  onLink: (id: string) => void;
  onAddSubtask: (id: string) => void;
}

function AgendaBoardCard({ card, now, onEdit, onQueue, onLink, onAddSubtask }: AgendaBoardCardProps) {
  const { task, inside } = card;
  const setColumn = useAgendaStore((s) => s.setColumn);
  // An open subtask of a shipped task is a card of its own: it says whose it is.
  const parentTitle = useAgendaStore((s) => (task.parentId ? s.tasks.get(task.parentId)?.title : undefined));
  const unsaved = isUnsavedTask(task.id);
  const column = columnOf(task);
  const next = neighbourColumn(column, 1);
  const previous = neighbourColumn(column, -1);
  const details = task.description ? detailsSnippet(task.description) : '';
  // A started card says how long in its step line.
  const age = column === 'pending' ? ageLabel(task.updatedAt, now) : null;
  const named = `"${task.title}"`;

  function onClick(e: MouseEvent<HTMLDivElement>): void {
    if (unsaved || !(e.target instanceof Element)) return;
    // A click in the ⋯ menu arrives here through React although the menu is in <body>.
    if (!e.currentTarget.contains(e.target) || e.target.closest('a, button, input, label')) return;
    if (window.getSelection()?.toString()) return;
    // On a subtask's own row (its step line), that subtask.
    const id = e.target.closest<HTMLElement>('[data-subtask-id]')?.dataset.subtaskId ?? task.id;
    if (!isUnsavedTask(id)) onEdit(id);
  }
  const moveTo = (to: AgendaColumn) => () => { focusAfterRemoval(task.id); void setColumn(task.id, to); };

  return (
    <div
      className={[styles.card, styles.boardCard, styles[PRIORITY_CLASS[task.priority]], unsaved && styles.unsaved, column === 'shipped' && styles.boardShipped].filter(Boolean).join(' ')}
      data-task-id={task.id}
      aria-busy={unsaved || undefined}
      onClick={onClick}
    >
      <button type="button" className={styles.open} data-agenda-open="" disabled={unsaved} aria-label={`Edit ${named}`} onClick={() => onEdit(task.id)} />
      {!unsaved && (
        <button
          type="button"
          className={styles.dragHandle}
          data-drag-handle=""
          aria-label={`Move ${named}`}
          aria-keyshortcuts="ArrowLeft ArrowRight"
          title="Drag to another column, or use the left and right arrow keys"
        >
          <GripIcon />
        </button>
      )}
      <div className={styles.boardTitle}>
        {column === 'shipped' && <span className={styles.boardMark} aria-hidden="true"><ShipIcon /></span>}
        {task.focusedAt && (
          <span className={styles.boardMark} role="img" aria-label={task.superfocusedAt ? 'Superfocus' : 'In Focus'} title={task.superfocusedAt ? 'Superfocus' : 'In Focus'}>
            {task.superfocusedAt ? <SuperfocusIcon /> : <FocusIcon filled />}
          </span>
        )}
        <div className={styles.title}><TaskText text={task.title} /></div>
      </div>
      {parentTitle && <div className={styles.parentLine} title={`Subtask of “${parentTitle}”`}>{`↳ in “${parentTitle}”`}</div>}
      {details && column !== 'shipped' && <div className={`${styles.description} ${styles.boardDetails}`}><TaskText text={details} /></div>}
      {column !== 'shipped' && <AgendaCardMedia taskId={task.id} />}
      {!unsaved && column !== 'shipped' && <AgendaSessionChips task={task} compact />}
      {inside.length > 0 && <Subtasks tasks={inside} now={now} onEdit={onEdit} menu={{ onLink, board: { onQueue, onAddSubtask } }} />}
      <div className={styles.cardFoot}>
        <AgendaStepLine task={task} now={now} />
        <div className={styles.meta} data-task-meta="">
          <span className={styles.srOnly}>{`${PRIORITY_LABELS[task.priority]} priority`}</span>
          {column === 'shipped' ? <span className={styles.age}>{shippedDay(task, now)}</span> : (
            <>
              <AgendaDueChip task={task} now={now} />
              {task.tags.map((tag) => <span key={tag} className={styles.tag}>#{tag}</span>)}
              <AgendaRoomLabel task={task} />
              {age && <span className={styles.age} title={`Unchanged for ${age}`}>{age}</span>}
            </>
          )}
        </div>
        {!unsaved && (
          <div className={styles.cardActions}>
            {column === 'reviewing' && previous && (
              <IconButton label={`Back to ${COLUMN_LABELS[previous]}`} ariaLabel={`Move ${named} back to ${COLUMN_LABELS[previous]}`} onClick={moveTo(previous)}>
                <PreviousColumnIcon />
              </IconButton>
            )}
            {next && (
              <IconButton label={`Move to ${COLUMN_LABELS[next]}`} ariaLabel={`Move ${named} to ${COLUMN_LABELS[next]}`} onClick={moveTo(next)}>
                {next === 'shipped' ? <ShipIcon /> : <NextColumnIcon />}
              </IconButton>
            )}
            <Menu
              label={`Actions for ${named}`} triggerLabel="More" triggerIcon={<MoreActionsIcon />} size="md" align="end"
              sections={agendaMenuSections(task, now, { onLink, board: { onQueue, onAddSubtask } })}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** The subtasks inside a card: the open ones first few at a time, all of them on request. */
function Subtasks({ tasks, now, onEdit, menu }: { tasks: AgendaCard['inside']; now: Date; onEdit: (id: string) => void; menu: AgendaMenuActions }) {
  const toggleTask = useAgendaStore((s) => s.toggleTask);
  const [all, setAll] = useState(false);
  const rows = nestRows(tasks);
  const open = rows.filter((r) => !r.task.completed);
  const shown = all ? rows : open.slice(0, SUBTASKS_SHOWN);
  const done = rows.length - open.length;
  return (
    <div className={styles.boardSubtasks}>
      {shown.length > 0 && (
        <ul role="list" aria-label="Subtasks">
          {shown.map(({ task, depth }) => (
            <li key={task.id} data-subtask-id={task.id} data-indent={Math.min(depth, MAX_INDENT) || undefined}>
              <label className={styles.boardSubCheck}>
                <input
                  type="checkbox"
                  className={styles.checkbox}
                  checked={task.completed}
                  disabled={isUnsavedTask(task.id)}
                  onChange={() => void toggleTask(task.id)}
                  aria-label={`Mark "${task.title}" as ${task.completed ? 'incomplete' : 'complete'}`}
                />
              </label>
              <div className={styles.boardSubBody}>
                <button
                  type="button"
                  className={styles.boardSubOpen}
                  data-subtask-open=""
                  data-done={task.completed || undefined}
                  disabled={isUnsavedTask(task.id)}
                  title={task.title}
                  onClick={() => onEdit(task.id)}
                >
                  {task.title}
                </button>
                {task.startedAt && !task.completed && <AgendaStepLine task={task} now={now} />}
              </div>
              {!isUnsavedTask(task.id) && (
                <span className={styles.boardSubMenu}>
                  <Menu
                    label={`Actions for "${task.title}"`} triggerLabel="More" triggerIcon={<MoreActionsIcon />} size="sm" align="end"
                    sections={agendaMenuSections(task, now, menu)}
                  />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className={styles.boardSubFoot}>
        <span className={styles.subtaskCount}>{`${done} of ${rows.length} subtasks done`}</span>
        {(all || shown.length < rows.length) && (
          <button type="button" className={styles.boardSubMore} aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Show less' : 'Show all'}
          </button>
        )}
      </div>
    </div>
  );
}

export default memo(AgendaBoardCard);
