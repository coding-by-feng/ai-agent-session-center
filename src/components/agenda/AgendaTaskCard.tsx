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
import IconButton from '@/components/ui/IconButton';
import Menu from '@/components/ui/Menu';
import { MoreActionsIcon } from '@/components/ui/icons';
import AgendaSessionChips from '@/components/agenda/AgendaSessionChips';
import TaskText from '@/components/agenda/TaskText';
import AgendaCardMedia from '@/components/agenda/AgendaCardMedia';
import { detailsSnippet } from '@/lib/agendaMarkdown';
import { FocusIcon, GripIcon, QueueInIcon, StartIcon, StopIcon, SubtaskIcon } from '@/components/agenda/agendaIcons';
import AgendaDueChip from '@/components/agenda/AgendaDueChip';
import AgendaStepLine from '@/components/agenda/AgendaStepLine';
import { ageLabel, elapsedLabel } from '@/lib/agendaBoard';
import { PRIORITY_CLASS, agendaMenuSections } from '@/lib/agendaTaskMenu';
import { focusAfterRemoval } from '@/lib/agendaCards';
import { PRIORITY_LABELS } from '@/lib/agendaTasks';
import { isUnsavedTask, useAgendaStore } from '@/stores/agendaStore';
import AgendaRoomLabel from '@/components/agenda/AgendaRoomLabel';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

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
    styles.card, styles[PRIORITY_CLASS[task.priority]], layout === 'list' && styles.row,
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
          {task.statusNote && <AgendaStepLine task={task} now={now} />}
          <AgendaCardMedia taskId={task.id} />
          {!unsaved && <AgendaSessionChips task={task} />}
        </div>
      </div>
      <div className={styles.cardFoot}>
        <div className={styles.meta} data-task-meta="">
          {started && <ProgressChip task={task} now={now} />}
          {nest && nest.total > 0 && (
            <span className={styles.subtaskCount} title={`${nest.done} of ${nest.total} subtasks done`} aria-label={`${nest.done} of ${nest.total} subtasks done`}>
              {`${nest.done}/${nest.total}`}
            </span>
          )}
          <span className={styles.srOnly}>{`${PRIORITY_LABELS[task.priority]} priority`}</span>
          <AgendaDueChip task={task} now={now} />
          {task.tags.map((tag) => <span key={tag} className={styles.tag}>#{tag}</span>)}
          <AgendaRoomLabel task={task} />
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
            <Menu label={`Actions for ${named}`} triggerLabel="More" triggerIcon={<MoreActionsIcon />} size="md" align="end" sections={agendaMenuSections(task, now, { onLink })} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Cut short in a narrow card: the words give way first ("In prog…"), the time never. */
function ProgressChip({ task, now }: { task: AgendaTask; now: Date }) {
  const label = task.reviewAt ? 'Reviewing' : 'In progress';
  const time = elapsedLabel(task.reviewAt ?? task.startedAt, now);
  const full = time ? `${label} · ${time}` : label;
  return (
    <span className={`${styles.progressChip}${task.reviewAt ? ` ${styles.reviewChip}` : ''}`} title={full} aria-label={full}>
      <span className={styles.progressLabel} aria-hidden="true">{label}</span>
      {time && <span className={styles.progressTime} aria-hidden="true">{`· ${time}`}</span>}
    </span>
  );
}

export default memo(AgendaTaskCard);
