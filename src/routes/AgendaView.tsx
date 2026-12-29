/**
 * AgendaView — the AGENDA tab: quick add, the filters, then the board of four columns (Dec 29 2026, AgendaBoardColumns),
 * or, as Cards or List, the Focus section, the open tasks in groups and the completed ones. What is drawn is
 * lib/agendaColumns and lib/agendaBoard; the dialogs and the page's keys are opened from here.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAgendaStore } from '@/stores/agendaStore';
import { readAgendaPrefs, useAgendaViewStore } from '@/stores/agendaViewStore';
import { useUiStore } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import { useAgendaKeys } from '@/hooks/useAgendaKeys';
import AgendaFilterBar from '@/components/agenda/AgendaFilterBar';
import AgendaFocusSection from '@/components/agenda/AgendaFocusSection';
import AgendaSuperfocus from '@/components/agenda/AgendaSuperfocus';
import AgendaQueueDialog, { AGENDA_QUEUE_MODAL } from '@/components/agenda/AgendaQueueDialog';
import AgendaLinkDialog, { AGENDA_LINK_MODAL } from '@/components/agenda/AgendaLinkDialog';
import AgendaTaskCard, { type AgendaNest } from '@/components/agenda/AgendaTaskCard';
import AgendaReorderList from '@/components/agenda/AgendaReorderList';
import type { AgendaOrderSection } from '@/lib/agendaOrder';
import AgendaTaskEditor, { AGENDA_EDITOR_MODAL } from '@/components/agenda/AgendaTaskEditor';
import AddTaskForm from '@/components/agenda/AddTaskForm';
import SectionHeader from '@/components/ui/SectionHeader';
import EmptyState from '@/components/ui/EmptyState';
import Button from '@/components/ui/Button';
import { buildAgendaBoard, type AgendaBoardGroup } from '@/lib/agendaBoard';
import AgendaBoardColumns from '@/components/agenda/AgendaBoardColumns';
import { buildAgendaColumns } from '@/lib/agendaColumns';
import { childrenIndex, nestRows, subtreeProgress } from '@/lib/agendaTree';
import { IS_LITE } from '@/lib/edition';
import { useAgendaMediaStore } from '@/stores/agendaMediaStore';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

/** Dates and ages are read against this; midnight arrives within a minute. */
const NOW_TICK_MS = 60_000;
const COMPLETED_GROUP = 'completed';

/** The AGENDA tab. A phone has its own, in the phone app (More → Agenda). */
export default function AgendaView() {
  const tasks = useAgendaStore((s) => s.tasks);
  const loading = useAgendaStore((s) => s.loading);
  const loadError = useAgendaStore((s) => s.loadError);
  const filter = useAgendaStore((s) => s.filter);
  const fetchTasks = useAgendaStore((s) => s.fetchTasks);
  const setFilter = useAgendaStore((s) => s.setFilter);
  const { board: onBoard, focusOnly, quick, groupBy, room, layout, dialogTaskId, superfocusMode, setPrefs, setDialogTask } = useAgendaViewStore();
  const foldedTasks = useAgendaViewStore((s) => s.foldedTasks);
  const toggleTaskFold = useAgendaViewStore((s) => s.toggleTaskFold);
  const rooms = useRoomStore((s) => s.rooms);
  const activeModal = useUiStore((s) => s.activeModal);
  const openModal = useUiStore((s) => s.openModal);

  const [now, setNow] = useState(() => new Date());
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const addRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // The task as it was when its dialog opened, so a delete elsewhere does not take the dialog's text with it.
  const [dialogTask, setDialogTaskCopy] = useState<AgendaTask | null>(null);

  useEffect(() => {
    const { sortBy, tag, showCompleted } = readAgendaPrefs();
    setFilter({ sortBy, tag, showCompleted });
    void fetchTasks();
    // The cards' attachments (Dec 19 2026): one list for all tasks.
    if (!IS_LITE) void useAgendaMediaStore.getState().load();
  }, [fetchTasks, setFilter]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), NOW_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  // Left by Back or by a narrow window: a dialog nobody draws would keep every key dead.
  useEffect(() => () => {
    const ui = useUiStore.getState();
    if (ui.activeModal === AGENDA_EDITOR_MODAL || ui.activeModal === AGENDA_QUEUE_MODAL || ui.activeModal === AGENDA_LINK_MODAL) ui.closeModal();
  }, []);

  const board = useMemo(
    () => buildAgendaBoard(tasks.values(), filter, { quick, groupBy, room, rooms }, now),
    [tasks, filter, quick, groupBy, room, rooms, now],
  );

  const columns = useMemo(
    () => (onBoard ? buildAgendaColumns(tasks.values(), filter, { quick, focusOnly, room, rooms }, now) : null),
    [onBoard, tasks, filter, quick, focusOnly, room, rooms, now],
  );

  // Subtasks (Dec 19 2026, agendaTree.ts): done/total under each task counts every task, not just the shown ones.
  const tree = useMemo(() => {
    const index = childrenIndex(tasks.values());
    return { index, progress: (id: string) => subtreeProgress(index, tasks, id) };
  }, [tasks]);
  const onAddSubtask = useCallback((id: string) => {
    useAgendaViewStore.getState().setSubtaskOf(id);
    addRef.current?.focus();
  }, []);

  const openDialog = useCallback((modal: string, id: string) => {
    const task = useAgendaStore.getState().tasks.get(id);
    if (!task) return;
    setDialogTaskCopy(task);
    setDialogTask(id);
    openModal(modal);
  }, [openModal, setDialogTask]);
  const onEdit = useCallback((id: string) => openDialog(AGENDA_EDITOR_MODAL, id), [openDialog]);
  const onQueue = useCallback((id: string) => openDialog(AGENDA_QUEUE_MODAL, id), [openDialog]);
  const onLink = useCallback((id: string) => openDialog(AGENDA_LINK_MODAL, id), [openDialog]);
  const onAdd = useCallback(() => addRef.current?.focus(), []);
  const onSearch = useCallback(() => searchRef.current?.focus(), []);
  useAgendaKeys({ onAdd, onSearch, onEdit, onQueue });

  const toggleGroup = (id: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const clearFilters = () => {
    setFilter({ search: '', priority: 'all', tag: 'all' });
    setPrefs({ quick: 'all', tag: 'all', room: 'all', focusOnly: false });
  };

  // Dec 8 2026: FOCUS is always in the dragged order; the list only in the Manual sort (else the sort would undo a drop).
  // Dec 19 2026: the list nests each task's subtasks under it (Focus stays flat: single tasks to act on now).
  const list = (items: AgendaTask[], id?: string, section?: AgendaOrderSection) => {
    const rows = section === 'focus' ? null : nestRows(items, (taskId) => foldedTasks.has(taskId));
    const rowOf = new Map((rows ?? []).map((r) => [r.task.id, r]));
    return (
      <AgendaReorderList
        id={id}
        tasks={rows ? rows.map((r) => r.task) : items}
        section={section}
        layout={layout}
        className={layout === 'list' ? styles.taskRows : styles.taskList}
        renderTask={(task, draggable) => {
          const row = rowOf.get(task.id);
          const progress = tree.progress(task.id);
          const nest: AgendaNest | undefined = row ? {
            depth: row.depth,
            hasChildren: (tree.index.get(task.id)?.length ?? 0) > 0,
            folded: foldedTasks.has(task.id),
            done: progress.done,
            total: progress.total,
            parentTitle: row.detached && task.parentId ? tasks.get(task.parentId)?.title : undefined,
          } : undefined;
          return (
            <AgendaTaskCard
              task={task} now={now} layout={layout} draggable={draggable} onEdit={onEdit} onQueue={onQueue} onLink={onLink}
              nest={nest} onToggleFold={toggleTaskFold} onAddSubtask={onAddSubtask}
            />
          );
        }}
      />
    );
  };

  const section = ({ id, label, tasks: items }: AgendaBoardGroup) => {
    const isCollapsed = collapsed.has(id);
    const regionId = `agenda-group-${encodeURIComponent(id)}`;
    return (
      <section key={id} className={styles.group}>
        {/* aria-controls only while the list it names is mounted. */}
        <SectionHeader
          level={2}
          label={label}
          count={items.length}
          countLabel={items.length === 1 ? '1 task' : `${items.length} tasks`}
          collapsed={isCollapsed}
          onToggle={() => toggleGroup(id)}
          controls={isCollapsed ? undefined : regionId}
        />
        {!isCollapsed && list(items, regionId, id !== COMPLETED_GROUP && filter.sortBy === 'manual' ? 'list' : undefined)}
      </section>
    );
  };

  const filtersActive = filter.search !== '' || filter.priority !== 'all' || filter.tag !== 'all' || quick !== 'all' || room !== 'all' || (onBoard && focusOnly);
  const showCompleted = filter.showCompleted && board.completedTasks.length > 0;
  const nothingBelow = columns
    ? columns.older.length === 0 && Object.values(columns.columns).every((c) => c.length === 0)
    : board.groups.length === 0 && !showCompleted;

  function renderEmpty() {
    if (tasks.size === 0 && loading) return <EmptyState busy fill title="Loading tasks…" />;
    if (tasks.size === 0 && loadError) {
      return <EmptyState fill title="Tasks could not be loaded" action={<Button onClick={() => void fetchTasks()}>Retry</Button>} />;
    }
    if (tasks.size === 0) return <EmptyState fill title="No tasks yet" hint="Add your first task above." />;
    if (filtersActive) {
      return <EmptyState fill title="No tasks match these filters" action={<Button variant="quiet" onClick={clearFilters}>Clear filters</Button>} />;
    }
    // Everything open is in Focus or Superfocus: the sections above already say what is left.
    if (board.focused.length > 0 || board.superfocused) return null;
    return (
      <EmptyState
        fill
        title="All done"
        action={(
          <Button onClick={() => { setFilter({ showCompleted: true }); setPrefs({ showCompleted: true }); }}>
            {`Show ${board.completedTasks.length} completed`}
          </Button>
        )}
      />
    );
  }

  const superfocus = board.superfocused ? (
    <AgendaSuperfocus task={board.superfocused} now={now}>
      <AgendaTaskCard task={board.superfocused} now={now} layout="cards" onEdit={onEdit} onQueue={onQueue} onLink={onLink} />
    </AgendaSuperfocus>
  ) : null;
  // Superfocus mode (Dec 15 2026, this device only): the one task and nothing else, until left.
  const onlySuperfocus = superfocusMode && superfocus !== null;

  return (
    <div className={styles.view} data-testid="agenda-view">
      {!onlySuperfocus && <AddTaskForm inputRef={addRef} now={now} />}
      {/* One scroller for Cards and List (each of the board's columns has its own): a tall Focus section must not squeeze the list out of a short window. */}
      <div className={styles.scroll} data-board={columns && !onlySuperfocus ? '' : undefined}>
        {(!columns || onlySuperfocus) && superfocus}
        {!onlySuperfocus && !columns && board.focused.length > 0 && (
          <AgendaFocusSection count={board.focused.length}>{list(board.focused, undefined, 'focus')}</AgendaFocusSection>
        )}
        {!onlySuperfocus && <AgendaFilterBar counts={columns?.counts ?? board.counts} done={board.completedTasks.length} searchRef={searchRef} />}
        {!onlySuperfocus && (
          <div className={styles.body}>
            {nothingBelow ? renderEmpty() : columns ? (
              <AgendaBoardColumns board={columns} now={now} onEdit={onEdit} onQueue={onQueue} onLink={onLink} onAddSubtask={onAddSubtask} />
            ) : (
              <>
                {board.groups.map(section)}
                {showCompleted && section({ id: COMPLETED_GROUP, label: 'Completed', tasks: board.completedTasks })}
              </>
            )}
          </div>
        )}
      </div>
      {dialogTask && dialogTask.id === dialogTaskId && activeModal === AGENDA_EDITOR_MODAL && <AgendaTaskEditor key={dialogTask.id} task={dialogTask} />}
      {dialogTask && dialogTask.id === dialogTaskId && activeModal === AGENDA_QUEUE_MODAL && <AgendaQueueDialog key={dialogTask.id} task={dialogTask} />}
      {dialogTask && dialogTask.id === dialogTaskId && activeModal === AGENDA_LINK_MODAL && <AgendaLinkDialog key={dialogTask.id} task={dialogTask} />}
    </div>
  );
}
