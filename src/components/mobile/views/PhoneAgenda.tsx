/**
 * PhoneAgenda — the AGENDA tab on a phone (AASC-20, feature 6; the desktop's features since Dec 9 2026).
 * Each task is one row with a 44px checkbox; tapping it opens the task full screen (PhoneAgendaTaskSheet) to
 * edit, move, focus, link, queue or delete. "+" adds a task from the same form.
 *
 *   [Search…              ] [Filters] [+]
 *   (All 9) (Today 2) (Overdue 1) (Stale 4)       ← the desktop's quick filters, with counts, for this column
 *   [ Pending 9 | Working 12 | Reviewing 3 | Shipped ]   ← the board's columns, one at a time (Dec 29 2026)
 *   ★ FOCUS · 2                             ▾      ← folds; its own dragged order
 *   [☐] Request a new ANZ card
 *       In progress · 12m · Today · Dec 9
 *   URGENT · 3                                     ← grouped by priority, due, tag or none (Filters)
 *   [☐] github.com/…/career-ops                    ← addresses shortened, as on the desktop card
 *       7 mo
 *
 * The tasks come from the Mac (`/api/agenda`, open to a paired phone), in the same agendaStore and the
 * same board (lib/agendaBoard.ts) as the desktop. Column, quick filter, grouping and the Focus fold are this
 * phone's own (agendaViewStore, this device's storage).
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { isUnsavedTask, useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import {
  AGENDA_PRIORITY_FILTER_OPTIONS,
  AGENDA_SORT_OPTIONS,
  agendaTagOptions,
} from '@/lib/agendaTasks';
import { AGENDA_QUICK_FILTERS, STALE_DAYS, buildAgendaBoard, localDate, superfocusAge, type AgendaGrouping, type AgendaQuickFilter } from '@/lib/agendaBoard';
import { AGENDA_COLUMNS, COLUMN_LABELS, buildAgendaColumns, cardTasks, columnOf, linkedStatus, type AgendaColumnsBoard } from '@/lib/agendaColumns';
import { agendaRowMeta, shortTitle } from '@/lib/agendaRowMeta';
import { useClock } from '@/lib/chat/clock';
import Button from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import Field from '@/components/ui/Field';
import IconButton from '@/components/ui/IconButton';
import NativeSelect from '@/components/ui/NativeSelect';
import { NewSessionIcon } from '@/components/ui/icons';
import type { AgendaPriority, AgendaTask } from '@/types';
import SegmentedControl from '../kit/SegmentedControl';
import PhoneViewBar from './PhoneViewBar';
import PhoneAgendaTaskSheet, { type MoveContext } from './PhoneAgendaTaskSheet';
import PhoneAgendaSyncLine from './PhoneAgendaSyncLine';
import { useRoomStore } from '@/stores/roomStore';
import { useSessionStore } from '@/stores/sessionStore';
import { agendaRoomLabel, agendaRoomOptions } from '@/lib/agendaRooms';
import { childrenIndex, nestRows, subtreeProgress, type NestedRow } from '@/lib/agendaTree';
import styles from '@/styles/modules/PhoneViews.module.css';
import own from '@/styles/modules/PhoneAgenda.module.css';

const PRIORITY_ACCENT: Record<AgendaPriority, string> = {
  urgent: 'var(--accent-red)',
  high: 'var(--accent-orange)',
  medium: 'var(--accent-yellow)',
  low: 'var(--accent-green)',
};

const QUICK_LABELS: Record<AgendaQuickFilter, string> = { all: 'All', today: 'Today', overdue: 'Overdue', stale: 'Stale' };
const GROUP_OPTIONS: Array<{ value: AgendaGrouping; label: string }> = [
  { value: 'priority', label: 'Priority' },
  { value: 'due', label: 'Due date' },
  { value: 'tag', label: 'Tag' },
  { value: 'room', label: 'Room' },
  { value: 'none', label: 'None' },
];

const LIST_ID = 'phone-agenda-list';
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

export default function PhoneAgenda() {
  const tasks = useAgendaStore((s) => s.tasks);
  const loading = useAgendaStore((s) => s.loading);
  const filter = useAgendaStore((s) => s.filter);
  const fetchTasks = useAgendaStore((s) => s.fetchTasks);
  const setFilter = useAgendaStore((s) => s.setFilter);
  const toggleTask = useAgendaStore((s) => s.toggleTask);
  const quick = useAgendaViewStore((s) => s.quick);
  const groupBy = useAgendaViewStore((s) => s.groupBy);
  const room = useAgendaViewStore((s) => s.room);
  const column = useAgendaViewStore((s) => s.column);
  const sessions = useSessionStore((s) => s.sessions);
  const rooms = useRoomStore((s) => s.rooms);
  const focusCollapsed = useAgendaViewStore((s) => s.focusCollapsed);
  const setPrefs = useAgendaViewStore((s) => s.setPrefs);
  // A task id, 'new' for the add form, or null.
  const [editing, setEditing] = useState<string | null>(null);
  const nowMs = useClock();
  const now = useMemo(() => new Date(nowMs), [nowMs]);
  const today = localDate(now);

  useEffect(() => {
    void fetchTasks();
  }, [fetchTasks]);

  // The desktop board under each quick filter: the tabs, the chips and the list all come from its cards, so a count and
  // the rows under it always agree.
  const boards = useMemo(() => Object.fromEntries(AGENDA_QUICK_FILTERS.map((q) => [
    q, buildAgendaColumns(tasks.values(), filter, { quick: q, focusOnly: false, room, rooms }, now),
  ])) as Record<AgendaQuickFilter, AgendaColumnsBoard>, [tasks, filter, room, rooms, now]);
  const { sortBy, tag: activeTag } = filter;
  const shown = useMemo(() => cardTasks(boards[quick].columns[column]), [boards, quick, column]);
  // Already filtered, card by card: only the order and the groups are left to do.
  const board = useMemo(
    () => buildAgendaBoard(shown, { search: '', priority: 'all', tag: 'all', showCompleted: false, sortBy }, { quick: 'all', groupBy, room: 'all', rooms, activeTag }, now),
    [shown, sortBy, activeTag, groupBy, rooms, now],
  );
  const older = boards[quick].older;
  /** Finished subtasks of this column's open tasks, folded under the list. */
  const doneInside = column === 'shipped' ? [] : shown.filter((t) => t.completed);
  const [showDone, setShowDone] = useState(false);
  const [showOlder, setShowOlder] = useState(false);
  // Dec 18 2026: filter by room (its sub-rooms included); a filtered room that is gone stays listed so it can be cleared.
  const roomOptions = useMemo(() => {
    const known = agendaRoomOptions(rooms);
    const stale = room !== 'all' && !known.some((o) => o.value === room) ? [{ value: room, label: 'Deleted room' }] : [];
    return [{ value: 'all', label: 'All' }, ...known, ...stale];
  }, [rooms, room]);
  const tagOptions = useMemo(
    () => [{ value: 'all', label: 'All' }, ...agendaTagOptions(tasks.values(), filter.tag).map((t) => ({ value: t, label: `#${t}` }))],
    [tasks, filter.tag],
  );

  const active = [filter.priority !== 'all', filter.tag !== 'all', room !== 'all'].filter(Boolean).length;
  const clearFilters = useCallback(
    () => { setFilter({ priority: 'all', tag: 'all' }); setPrefs({ room: 'all' }); },
    [setFilter, setPrefs],
  );
  const [opened, setOpened] = useState<AgendaTask | null>(null);
  // Dec 19 2026 (plan D5): subtasks sit under their parent; a parent folds them away (this phone's own, not saved).
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFold = useCallback((id: string) => setFolded((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }), []);
  const childIndex = useMemo(() => childrenIndex(tasks.values()), [tasks]);
  const openTask = useCallback((id: string) => {
    const t = useAgendaStore.getState().tasks.get(id);
    if (t && !isUnsavedTask(id)) { setEditing(id); setOpened(t); }
  }, []);
  const closeSheet = useCallback(() => setEditing(null), []);
  // As it was when opened: a live update that deletes it must not close the sheet mid-typing.
  const editingTask = editing && editing !== 'new' ? tasks.get(editing) ?? (opened?.id === editing ? opened : undefined) : undefined;
  const nothingVisible = shown.length === 0 && (column !== 'shipped' || older.length === 0);

  /** Where Move up / down step for this task: Focus always, the list only in the Manual sort (as the desktop drags). */
  const moveFor = (task: AgendaTask | undefined): MoveContext | null => {
    if (!task || task.completed) return null;
    if (board.focused.some((t) => t.id === task.id)) return { section: 'focus', shown: board.focused };
    if (filter.sortBy !== 'manual') return null;
    const group = board.groups.find((g) => g.tasks.some((t) => t.id === task.id));
    return group ? { section: 'list', shown: group.tasks } : null;
  };

  const row = (task: AgendaTask, outsideGroups = false, nest?: NestedRow<AgendaTask>) => {
    const progress = subtreeProgress(childIndex, tasks, task.id);
    const roomLabel = groupBy === 'room' ? null : agendaRoomLabel(rooms, task.room);
    const meta = [
      ...(progress.total > 0 ? [{ text: `${progress.done}/${progress.total} subtasks` }] : []),
      ...(roomLabel ? [{ text: roomLabel }] : []),
      ...agendaRowMeta(task, { today, now, groupBy, outsideGroups, liveStatus: linkedStatus(task, (id) => sessions.get(id)?.status) }),
    ];
    const title = shortTitle(task.title);
    const depth = nest?.depth ?? 0;
    const isFolded = folded.has(task.id);
    return (
      <li key={task.id} className={styles.row} style={depth > 0 ? ({ '--depth': depth } as CSSProperties) : undefined} data-depth={depth || undefined}>
        {nest?.hasChildren && (
          <button
            type="button"
            className={own.fold}
            aria-expanded={!isFolded}
            aria-label={`${isFolded ? 'Show' : 'Hide'} the subtasks of "${title}"`}
            onClick={() => toggleFold(task.id)}
          >
            <span aria-hidden="true">{isFolded ? '▸' : '▾'}</span>
          </button>
        )}
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={task.completed}
            onChange={() => void toggleTask(task.id)}
            aria-label={`Mark "${title}" as ${task.completed ? 'not done' : 'done'}`}
          />
        </label>
        <button
          type="button"
          className={`${styles.rowButton} ${styles.rowAccent}${columnOf(task) === 'working' ? ` ${own.started}` : ''}`}
          style={{ '--row-accent': PRIORITY_ACCENT[task.priority] } as CSSProperties}
          onClick={() => openTask(task.id)}
          data-task-id={task.id}
        >
          <span className={`${styles.rowTitle}${task.completed ? ` ${styles.done}` : ''}`}>{title}</span>
          {meta.length > 0 && (
            <span className={styles.rowMeta}>
              {meta.map((part, i) => (
                <span key={i} className={'tone' in part && part.tone ? own[part.tone] : undefined}>{i > 0 ? ' · ' : ''}{part.text}</span>
              ))}
            </span>
          )}
        </button>
      </li>
    );
  };

  const quickChips = (
    <span className={own.quick} role="group" aria-label="Show">
      {AGENDA_QUICK_FILTERS.map((id) => (
        <button
          key={id}
          type="button"
          className={own.quickChip}
          aria-pressed={quick === id}
          title={id === 'stale' ? `Unchanged for ${STALE_DAYS} days or more` : undefined}
          onClick={() => setPrefs({ quick: id })}
        >
          {QUICK_LABELS[id]} <span className={own.quickCount}>{boards[id].columns[column].length}</span>
        </button>
      ))}
    </span>
  );

  const fold = (label: string, count: number, open: boolean, setOpen: (open: boolean) => void, list: () => ReactNode) => (
    <section aria-label={`${label}, ${plural(count, 'task')}`}>
      <button type="button" className={`${styles.groupHeading} ${own.focusHeading}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{label} · {count}</span>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open && list()}
    </section>
  );

  const body = () => {
    if (loading && tasks.size === 0) return <EmptyState busy fill title="Loading tasks…" />;
    if (tasks.size === 0) {
      return (
        <EmptyState
          fill
          title="No tasks yet"
          action={<Button variant="primary" onClick={() => setEditing('new')}>Add a task</Button>}
        />
      );
    }
    if (nothingVisible) {
      return active > 0 || filter.search || (quick !== 'all' && column !== 'shipped')
        ? <EmptyState fill title="No tasks match" hint="Try another search, or clear the filters." />
        : <EmptyState fill title={`Nothing in ${COLUMN_LABELS[column]}`} />;
    }
    if (column === 'shipped') {
      const list = (items: AgendaTask[]) => <ul className={styles.list} role="list">{nestRows(items, (id) => folded.has(id)).map((r) => row(r.task, true, r))}</ul>;
      return (
        <>
          {shown.length > 0 && list(shown)}
          {older.length > 0 && fold('Older', older.length, showOlder, setShowOlder, () => list(cardTasks(older)))}
        </>
      );
    }
    return (
      <>
        {board.superfocused && (
          // Superfocus (Dec 15 2026): the one task now, above Focus.
          <section aria-label="Superfocus">
            <p className={`${styles.groupHeading} ${own.superfocusHeading}`}>
              <span>◉ Superfocus{board.superfocused.superfocusedAt ? ` · ${superfocusAge(board.superfocused.superfocusedAt, now)}` : ''}</span>
            </p>
            <ul className={styles.list} role="list">{row(board.superfocused, true)}</ul>
          </section>
        )}
        {board.focused.length > 0 && (
          <section aria-label={`Focus, ${plural(board.focused.length, 'task')}`}>
            <button
              type="button"
              className={`${styles.groupHeading} ${own.focusHeading}`}
              aria-expanded={!focusCollapsed}
              onClick={() => setPrefs({ focusCollapsed: !focusCollapsed })}
            >
              <span>★ Focus · {board.focused.length}</span>
              <span aria-hidden="true">{focusCollapsed ? '▸' : '▾'}</span>
            </button>
            {!focusCollapsed && <ul className={styles.list} role="list">{board.focused.map((t) => row(t, true))}</ul>}
          </section>
        )}
        {board.groups.map((g) => (
          <section key={g.id} aria-label={`${g.label}, ${plural(g.tasks.length, 'task')}`}>
            <h2 className={styles.groupHeading}>{g.label} · {g.tasks.length}</h2>
            <ul className={styles.list} role="list">{nestRows(g.tasks, (id) => folded.has(id)).map((r) => row(r.task, false, r))}</ul>
          </section>
        ))}
        {doneInside.length > 0 && fold('Done subtasks', doneInside.length, showDone, setShowDone, () => (
          <ul className={styles.list} role="list">{doneInside.map((t) => row(t, true))}</ul>
        ))}
      </>
    );
  };

  return (
    <div className={styles.view} data-testid="phone-agenda">
      <PhoneViewBar
        searchLabel="Search tasks"
        searchPlaceholder="Search…"
        search={filter.search}
        onSearch={(search) => setFilter({ search })}
        searchDebounceMs={200}
        activeFilters={active}
        onClearFilters={clearFilters}
        summary={column === 'shipped' ? undefined : quickChips}
        action={(
          <IconButton label="New task" tooltip={false} onClick={() => setEditing('new')} aria-haspopup="dialog">
            <NewSessionIcon />
          </IconButton>
        )}
        filters={(
          <>
            <Field label="Group by" className={styles.sheetField}>
              <NativeSelect value={groupBy} onChange={(g) => setPrefs({ groupBy: g })} options={GROUP_OPTIONS} />
            </Field>
            <Field label="Priority" className={styles.sheetField}>
              <NativeSelect value={filter.priority} onChange={(priority) => setFilter({ priority })} options={AGENDA_PRIORITY_FILTER_OPTIONS} />
            </Field>
            {roomOptions.length > 1 && (
              <Field label="Room" className={styles.sheetField}>
                <NativeSelect value={room} onChange={(next) => setPrefs({ room: next })} options={roomOptions} />
              </Field>
            )}
            {tagOptions.length > 1 && (
              <Field label="Tag" className={styles.sheetField}>
                <NativeSelect value={filter.tag} onChange={(tag) => setFilter({ tag })} options={tagOptions} />
              </Field>
            )}
            <Field label="Sort by" className={styles.sheetField}>
              <NativeSelect value={filter.sortBy} onChange={(sortBy) => setFilter({ sortBy })} options={AGENDA_SORT_OPTIONS} />
            </Field>
          </>
        )}
      />
      <div className={own.columns}>
        <SegmentedControl
          label="Column"
          size="compact"
          value={column}
          onChange={(next) => setPrefs({ column: next })}
          panelId={LIST_ID}
          idPrefix="agenda-column"
          segments={AGENDA_COLUMNS.map((c) => ({ value: c, label: COLUMN_LABELS[c], badge: c === 'shipped' ? undefined : boards[quick].columns[c].length }))}
        />
      </div>
      <div className={styles.scroll} id={LIST_ID} role="tabpanel" aria-labelledby={`agenda-column-${column}`}>
        {body()}
        <PhoneAgendaSyncLine />
      </div>
      {(editing === 'new' || editingTask) && (
        <PhoneAgendaTaskSheet key={editing ?? 'new'} task={editingTask} move={moveFor(editingTask)} onClose={closeSheet} onOpenTask={openTask} />
      )}
    </div>
  );
}
