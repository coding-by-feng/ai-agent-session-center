/**
 * AgendaTaskCard — one task, as a card or (`layout="list"`) a row. The whole
 * surface opens the editor; the checkbox, links and icons act on their own, and
 * selecting text opens nothing. The keyboard's way in is one button that draws
 * the focus ring around the card (it takes no clicks, so text stays selectable).
 *
 * The left edge is the priority's colour. Keys: hooks/useAgendaKeys.
 *
 * Dec 8 2026: ▶ In progress (`startedAt`) lights the card's edge and adds an "In progress · 12m" chip; ⏸ stops it.
 * With `draggable`, a ⠿ handle before the checkbox moves the card (AgendaReorderList does the dragging).
 */
import { memo, type MouseEvent } from 'react';
import Chip from '@/components/ui/Chip';
import IconButton from '@/components/ui/IconButton';
import Menu, { type MenuSection } from '@/components/ui/Menu';
import { MoreActionsIcon } from '@/components/ui/icons';
import AgendaSessionChips from '@/components/agenda/AgendaSessionChips';
import TaskText from '@/components/agenda/TaskText';
import AgendaCardMedia from '@/components/agenda/AgendaCardMedia';
import { detailsSnippet } from '@/lib/agendaMarkdown';
import { FocusIcon, GripIcon, QueueInIcon, StartIcon, StopIcon, SubtaskIcon } from '@/components/agenda/agendaIcons';
import { ageLabel, formatDueDate, inProgressLabel, inProgressParts, localDate } from '@/lib/agendaBoard';
import { focusAfterRemoval } from '@/lib/agendaCards';
import { PRIORITY_LABELS, PRIORITY_ORDER } from '@/lib/agendaTasks';
import { isUnsavedTask, useAgendaStore } from '@/stores/agendaStore';
import { useRoomStore } from '@/stores/roomStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import { agendaRoomLabel } from '@/lib/agendaRooms';
import type { AgendaPriority, AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

const PRIORITY_CLASS: Record<AgendaPriority, string> = {
  urgent: styles.priorityUrgent,
  high: styles.priorityHigh,
  medium: styles.priorityMedium,
  low: styles.priorityLow,
};

function DueChip({ task, now }: { task: AgendaTask; now: Date }) {
  if (!task.dueDate) return null;
  const today = localDate(now);
  const overdue = !task.completed && task.dueDate < today;
  const dueToday = !task.completed && task.dueDate === today;
  return (
    <Chip tone={overdue ? 'danger' : dueToday ? 'warning' : 'neutral'}>
      {dueToday ? 'Today' : `${overdue ? 'Overdue · ' : ''}${formatDueDate(task.dueDate, now)}`}
    </Chip>
  );
}

function menuSections(task: AgendaTask, now: Date, onLink: (id: string) => void): MenuSection[] {
  const { updateTask, deleteTask, setSuperfocus } = useAgendaStore.getState();
  const day = (offset: number) => localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
  const due = (id: string, label: string, dueDate: string | null) => ({
    id,
    label,
    kind: 'radio' as const,
    checked: (task.dueDate ?? null) === dueDate,
    onSelect: () => void updateTask(task.id, { dueDate }),
  });
  return [
    {
      id: 'priority',
      title: 'Priority',
      items: PRIORITY_ORDER.map((p) => ({
        id: p, label: PRIORITY_LABELS[p], kind: 'radio', checked: task.priority === p, onSelect: () => void updateTask(task.id, { priority: p }),
      })),
    },
    { id: 'due', title: 'Due', items: [due('today', 'Today', day(0)), due('tomorrow', 'Tomorrow', day(1)), due('week', 'In a week', day(7)), due('none', 'No date', null)] },
    // Superfocus (Dec 15 2026): the one task now; "Back to Focus" lets it go, keeping Focus.
    ...(task.completed ? [] : [{
      id: 'superfocus',
      items: [{
        id: 'superfocus', label: task.superfocusedAt ? 'Back to Focus' : 'Superfocus', kind: 'action' as const,
        onSelect: () => void setSuperfocus(task.id, !task.superfocusedAt),
      }],
    }]),
    { id: 'link', items: [{ id: 'link', label: 'Link session…', kind: 'action', onSelect: () => onLink(task.id) }] },
    {
      id: 'delete',
      items: [{
        id: 'delete', label: 'Delete', kind: 'action', onSelect: () => { focusAfterRemoval(task.id); void deleteTask(task.id); },
      }],
    },
  ];
}

/** Where a task sits among its subtasks (Dec 19 2026, agendaTree.ts). */
export interface AgendaNest {
  /** 0 top level; the indent stops growing at MAX_INDENT_DEPTH. */
  depth: number;
  hasChildren: boolean;
  folded: boolean;
  /** Done and total of every task under it, any depth. */
  done: number;
  total: number;
  /** Its parent is not in this list (filtered out, or in another section): named instead. */
  parentTitle?: string;
}

/** Deeper subtasks keep the 4th indent, so a deep tree still fits a narrow window. */
const MAX_INDENT_DEPTH = 4;

interface AgendaTaskCardProps {
  task: AgendaTask;
  now: Date;
  layout?: 'cards' | 'list';
  onEdit: (id: string) => void;
  onQueue: (id: string) => void;
  /** Opens Link session (AgendaLinkDialog). */
  onLink: (id: string) => void;
  /** Shows the ⠿ handle (AgendaReorderList moves the card). */
  draggable?: boolean;
  /** Its place in the subtask tree; absent in Focus. */
  nest?: AgendaNest;
  onToggleFold?: (id: string) => void;
  /** "+ Subtask": the add box adds under this task. */
  onAddSubtask?: (id: string) => void;
}

function AgendaTaskCard({ task, now, layout = 'cards', onEdit, onQueue, onLink, draggable = false, nest, onToggleFold, onAddSubtask }: AgendaTaskCardProps) {
  const toggleTask = useAgendaStore((s) => s.toggleTask);
  const setFocused = useAgendaStore((s) => s.setFocused);
  const setStarted = useAgendaStore((s) => s.setStarted);
  const started = !task.completed && !!task.startedAt;
  const unsaved = isUnsavedTask(task.id);
  const named = `"${task.title}"`;
  const age = task.completed ? null : ageLabel(task.updatedAt, now);
  const focused = !!task.focusedAt;
  // Rows show a subtask by its indent; cards (a grid) and a subtask whose parent is not listed name the parent instead.
  const parentTitle = useAgendaStore((st) => (task.parentId ? st.tasks.get(task.parentId)?.title : undefined));
  const parentShown = nest?.parentTitle ?? (nest && nest.depth > 0 && layout === 'cards' ? parentTitle : undefined);

  function onClick(e: MouseEvent<HTMLDivElement>): void {
    if (unsaved || !(e.target instanceof Element)) return;
    // A click in the ⋯ menu arrives here through React although the menu is in <body>.
    if (!e.currentTarget.contains(e.target) || e.target.closest('a, button, input, label')) return;
    if (window.getSelection()?.toString()) return;
    onEdit(task.id);
  }

  const className = [
    styles.card, PRIORITY_CLASS[task.priority], layout === 'list' && styles.row,
    task.completed && styles.completed, unsaved && styles.unsaved, started && styles.inProgress,
    draggable && !unsaved && styles.canDrag,
  ].filter(Boolean).join(' ');

  return (
    <div
      className={className}
      data-task-id={task.id}
      data-depth={nest?.depth || undefined}
      data-indent={nest && nest.depth > 0 ? Math.min(nest.depth, MAX_INDENT_DEPTH) : undefined}
      aria-busy={unsaved || undefined}
      onClick={onClick}
    >
      <button type="button" className={styles.open} data-agenda-open="" disabled={unsaved} aria-label={`Edit ${named}`} onClick={() => onEdit(task.id)} />
      <div className={styles.cardBody}>
        {draggable && !unsaved && (
          <button
            type="button"
            className={styles.dragHandle}
            data-drag-handle=""
            aria-label={`Move ${named}`}
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
            title="Drag to move, or use the arrow keys"
          >
            <GripIcon />
          </button>
        )}
        {nest?.hasChildren ? (
          <button
            type="button"
            className={styles.foldBtn}
            aria-expanded={!nest.folded}
            aria-label={`${nest.folded ? 'Show' : 'Fold'} the subtasks of ${named}`}
            title={nest.folded ? 'Show subtasks' : 'Fold subtasks'}
            onClick={() => onToggleFold?.(task.id)}
          >
            <span className={nest.folded ? styles.foldChevronShut : styles.foldChevron} aria-hidden="true">▾</span>
          </button>
        ) : nest && nest.depth > 0 ? <span className={styles.foldSpacer} aria-hidden="true" /> : null}
        <label className={styles.check}>
          <input
            type="checkbox"
            className={styles.checkbox}
            checked={task.completed}
            disabled={unsaved}
            onChange={() => { focusAfterRemoval(task.id); void toggleTask(task.id); }}
            aria-label={`Mark ${named} as ${task.completed ? 'incomplete' : 'complete'}`}
          />
        </label>
        <div className={styles.text}>
          <div className={styles.title}><TaskText text={task.title} /></div>
          {parentShown && <div className={styles.parentLine} title={`Subtask of “${parentShown}”`}>{`↳ in “${parentShown}”`}</div>}
          {task.description && detailsSnippet(task.description) && <div className={styles.description}><TaskText text={detailsSnippet(task.description)} /></div>}
          <AgendaCardMedia taskId={task.id} />
          {!unsaved && <AgendaSessionChips task={task} />}
        </div>
      </div>
      <div className={styles.cardFoot}>
        <div className={styles.meta} data-task-meta="">
          {started && task.startedAt && <ProgressChip startedAt={task.startedAt} now={now} />}
          {nest && nest.total > 0 && (
            <span className={styles.subtaskCount} title={`${nest.done} of ${nest.total} subtasks done`} aria-label={`${nest.done} of ${nest.total} subtasks done`}>
              {`${nest.done}/${nest.total}`}
            </span>
          )}
          <span className={styles.srOnly}>{`${PRIORITY_LABELS[task.priority]} priority`}</span>
          <DueChip task={task} now={now} />
          {task.tags.map((tag) => <span key={tag} className={styles.tag}>#{tag}</span>)}
          <RoomLabel task={task} />
          {age && <span className={styles.age} title={`Unchanged for ${age}`}>{age}</span>}
        </div>
        {!unsaved && (
          <div className={styles.cardActions}>
            {!task.completed && (
              <>
                <IconButton
                  label={started ? 'Stop: no longer in progress' : 'In progress'}
                  ariaLabel={`${started ? 'Stop' : 'Start'}: ${task.title}`}
                  pressed={started}
                  onClick={() => void setStarted(task.id, !started)}
                >
                  {started ? <StopIcon /> : <StartIcon />}
                </IconButton>
                <IconButton
                  label={focused ? 'Remove from Focus' : 'Focus'}
                  ariaLabel={`${focused ? 'Remove from Focus' : 'Focus'}: ${task.title}`}
                  shortcut="F"
                  pressed={focused}
                  onClick={() => { focusAfterRemoval(task.id); void setFocused(task.id, !focused); }}
                >
                  <FocusIcon filled={focused} />
                </IconButton>
                <IconButton label="Queue in session" ariaLabel={`Queue in session: ${task.title}`} shortcut="Q" onClick={() => onQueue(task.id)}>
                  <QueueInIcon />
                </IconButton>
                {onAddSubtask && (
                  <IconButton label="Add subtask" ariaLabel={`Add a subtask of ${named}`} onClick={() => onAddSubtask(task.id)}>
                    <SubtaskIcon />
                  </IconButton>
                )}
              </>
            )}
            <Menu label={`Actions for ${named}`} triggerLabel="More" triggerIcon={<MoreActionsIcon />} size="md" align="end" sections={menuSections(task, now, onLink)} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Cut short in a narrow card: the words give way first ("In prog…"), the time never. */
function ProgressChip({ startedAt, now }: { startedAt: string; now: Date }) {
  const { label, time } = inProgressParts(startedAt, now);
  const full = inProgressLabel(startedAt, now);
  return (
    <span className={styles.progressChip} title={full} aria-label={full}>
      <span className={styles.progressLabel} aria-hidden="true">{label}</span>
      {time && <span className={styles.progressTime} aria-hidden="true">{`· ${time}`}</span>}
    </span>
  );
}

export default memo(AgendaTaskCard);

/** The room it is filed under (Dec 18 2026), as it is now; nothing for Ungrouped, or when the board groups by room. */
function RoomLabel({ task }: { task: AgendaTask }) {
  const label = useRoomStore((s) => agendaRoomLabel(s.rooms, task.room));
  const byRoom = useAgendaViewStore((s) => s.groupBy === 'room');
  if (!label || byRoom) return null;
  return <span className={styles.roomLabel} title={`Room: ${label}`}>{label}</span>;
}
