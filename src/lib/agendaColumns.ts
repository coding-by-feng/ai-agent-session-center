/**
 * agendaColumns — the AGENDA board's four columns (Dec 29 2026) and the one rule for which a task is in:
 *
 *   PENDING ──▶ WORKING ──▶ REVIEWING ──▶ SHIPPED
 *   open        startedAt    + reviewAt     completed
 *
 * A subtask is drawn inside its parent's card, wherever that card is. An open subtask of a shipped parent gets a card
 * of its own, so shipping the parent never hides work that is left. Pure: the desktop board and the phone's tabs share it.
 */
import type { AgendaFilter, AgendaTask } from '@/types';
import type { Room } from '@/types/room';
import type { SessionStatus } from '@/types/session';
import {
  AGENDA_QUICK_FILTERS, elapsedLabel, localDate, matchesQuick, type AgendaQuickFilter,
} from '@/lib/agendaBoard';
import { agendaOrderKey } from '@/lib/agendaOrder';
import { taskInRoomTree } from '@/lib/agendaRooms';
import { matchesFilter, sortTasks } from '@/lib/agendaTasks';

export const AGENDA_COLUMNS = ['pending', 'working', 'reviewing', 'shipped'] as const;
export type AgendaColumn = (typeof AGENDA_COLUMNS)[number];
export const COLUMN_LABELS: Record<AgendaColumn, string> = {
  pending: 'Pending', working: 'Working', reviewing: 'Reviewing', shipped: 'Shipped',
};

/** Shipped shows this many days; older tasks fold away. */
export const SHIPPED_DAYS = 7;
const DAY_MS = 86_400_000;

export function columnOf(task: Pick<AgendaTask, 'completed' | 'startedAt' | 'reviewAt'>): AgendaColumn {
  if (task.completed) return 'shipped';
  if (!task.startedAt) return 'pending';
  return task.reviewAt ? 'reviewing' : 'working';
}

/** The column beside this one, or null at either end. */
export function neighbourColumn(column: AgendaColumn, step: -1 | 1): AgendaColumn | null {
  return AGENDA_COLUMNS[AGENDA_COLUMNS.indexOf(column) + step] ?? null;
}

/** Task id → the id of the card it is drawn in (its own, or an ancestor's). */
export function cardIndex(tasks: Iterable<AgendaTask>): Map<string, string> {
  const byId = new Map([...tasks].map((t) => [t.id, t]));
  const cards = new Map<string, string>();
  for (const task of byId.values()) {
    const seen = new Set<string>([task.id]);
    let at = task;
    for (;;) {
      const parent = at.parentId ? byId.get(at.parentId) : undefined;
      if (!parent || (parent.completed && !at.completed)) break;
      // A loop that slipped in has no top: each of its tasks keeps a card rather than vanish.
      if (seen.has(parent.id)) { at = task; break; }
      seen.add(parent.id);
      at = parent;
    }
    cards.set(task.id, at.id);
  }
  return cards;
}

/** The tasks of one column as a flat list (the phone's tabs): each task goes with the card it sits in. */
export function tasksInColumn(tasks: Iterable<AgendaTask>, column: AgendaColumn): AgendaTask[] {
  const all = [...tasks];
  const byId = new Map(all.map((t) => [t.id, t]));
  const cards = cardIndex(all);
  return all.filter((t) => columnOf(byId.get(cards.get(t.id) ?? t.id) ?? t) === column);
}

export interface AgendaCard {
  task: AgendaTask;
  /** The subtasks drawn inside it, any depth. */
  inside: AgendaTask[];
}

export interface AgendaColumnsView {
  quick: AgendaQuickFilter;
  focusOnly: boolean;
  room?: string;
  rooms?: readonly Room[];
}

export interface AgendaColumnsBoard {
  columns: Record<AgendaColumn, AgendaCard[]>;
  /** Shipped more than SHIPPED_DAYS ago, newest first. */
  older: AgendaCard[];
  /** Open cards each quick filter would show. */
  counts: Record<AgendaQuickFilter, number>;
  superfocused: AgendaTask | null;
}

const shippedAt = (task: AgendaTask): number => Date.parse(task.completedAt ?? task.updatedAt) || 0;

/** Shipped within the last SHIPPED_DAYS. */
export const shippedLately = (task: AgendaTask, now: Date): boolean => shippedAt(task) >= now.getTime() - SHIPPED_DAYS * DAY_MS;

/** Newest first. */
export const sortShipped = (tasks: readonly AgendaTask[]): AgendaTask[] => [...tasks].sort((a, b) => shippedAt(b) - shippedAt(a));

/** Superfocus first, then Focus in its dragged order, then the chosen sort. */
function sortCards(cards: AgendaCard[], sortBy: AgendaFilter['sortBy']): AgendaCard[] {
  const byId = new Map(cards.map((c) => [c.task.id, c]));
  const lead = (c: AgendaCard) => [c.task, ...c.inside].filter((t) => !t.completed && t.focusedAt);
  const focusKey = (c: AgendaCard) => (lead(c).some((t) => t.superfocusedAt) ? -Infinity : Math.min(...lead(c).map((t) => agendaOrderKey(t, 'focus'))));
  const focused = cards.filter((c) => lead(c).length > 0).sort((a, b) => focusKey(a) - focusKey(b));
  const rest = sortTasks(cards.filter((c) => lead(c).length === 0).map((c) => c.task), sortBy);
  return [...focused, ...rest.flatMap((t) => byId.get(t.id) ?? [])];
}

export function buildAgendaColumns(all: Iterable<AgendaTask>, filter: AgendaFilter, view: AgendaColumnsView, now: Date): AgendaColumnsBoard {
  const tasks = [...all];
  const today = localDate(now);
  const rooms = view.rooms ?? [];
  const cardOf = cardIndex(tasks);
  const insideOf = new Map<string, AgendaTask[]>();
  for (const t of tasks) {
    const card = cardOf.get(t.id) ?? t.id;
    if (card !== t.id) insideOf.set(card, [...(insideOf.get(card) ?? []), t]);
  }
  // A card stays when it, or a subtask inside it, matches.
  const matches = (t: AgendaTask) => matchesFilter(t, filter.search, filter.priority, filter.tag)
    && (!view.room || view.room === 'all' || taskInRoomTree(rooms, t, view.room))
    && (!view.focusOnly || (!t.completed && !!t.focusedAt));
  const cards = tasks
    .filter((t) => cardOf.get(t.id) === t.id)
    .map((task): AgendaCard => ({ task, inside: insideOf.get(task.id) ?? [] }))
    .filter((c) => [c.task, ...c.inside].some(matches));
  const open = cards.filter((c) => !c.task.completed);
  const inQuick = (c: AgendaCard, quick: AgendaQuickFilter) => [c.task, ...c.inside].some((t) => !t.completed && matchesQuick(t, quick, today, now));
  const shown = open.filter((c) => inQuick(c, view.quick));
  const shipped = cards.filter((c) => c.task.completed).sort((a, b) => shippedAt(b.task) - shippedAt(a.task));
  const column = (id: AgendaColumn) => sortCards(shown.filter((c) => columnOf(c.task) === id), filter.sortBy);
  return {
    columns: {
      pending: column('pending'),
      working: column('working'),
      reviewing: column('reviewing'),
      shipped: shipped.filter((c) => shippedLately(c.task, now)),
    },
    older: shipped.filter((c) => !shippedLately(c.task, now)),
    counts: Object.fromEntries(AGENDA_QUICK_FILTERS.map((q) => [q, open.filter((c) => inQuick(c, q)).length])) as Record<AgendaQuickFilter, number>,
    superfocused: tasks.filter((t) => !t.completed && t.focusedAt && t.superfocusedAt)
      .sort((a, b) => (b.superfocusedAt ?? '').localeCompare(a.superfocusedAt ?? ''))[0] ?? null,
  };
}

/** "today", "yesterday", "Dec 24", "Dec 24, 2025": when a task shipped. */
export function shippedDay(task: AgendaTask, now: Date): string {
  const at = new Date(shippedAt(task));
  const day = localDate(at);
  if (day === localDate(now)) return 'today';
  if (day === localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return 'yesterday';
  return at.toLocaleDateString('en-US', at.getFullYear() === now.getFullYear()
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
}

export interface AgendaStep {
  text: string;
  tone: 'live' | 'attention' | 'check' | 'muted';
}

/**
 * The one line about a started task's step, or null for the other columns:
 *   Working    "Needs you: which plan?" · "Needs approval" · "Working · 12m" · "18 d, no session on it" · "2h 5m"
 *   Reviewing  "Check: try the drag" · "Ready to check · 2h"
 * `liveStatus` is a linked session's status here (undefined: none is running). `seesAll` is false on a device that may
 * not be told of every link, which then never claims that no session is on the task.
 */
export function agendaStep(task: AgendaTask, now: Date, opts: { liveStatus?: SessionStatus; seesAll?: boolean } = {}): AgendaStep | null {
  const column = columnOf(task);
  if (column === 'reviewing') {
    if (task.statusNote) return { text: `Check: ${task.statusNote}`, tone: 'check' };
    const age = elapsedLabel(task.reviewAt, now);
    return { text: age ? `Ready to check · ${age}` : 'Ready to check', tone: 'check' };
  }
  if (column !== 'working') return null;
  if (task.statusNote) return { text: `Needs you: ${task.statusNote}`, tone: 'attention' };
  if (opts.liveStatus === 'approval') return { text: 'Needs you: approval', tone: 'attention' };
  if (opts.liveStatus === 'input') return { text: 'Needs you: an answer', tone: 'attention' };
  const age = elapsedLabel(task.startedAt, now);
  if (opts.liveStatus === 'working' || opts.liveStatus === 'prompting') return { text: age ? `Working · ${age}` : 'Working', tone: 'live' };
  const linkedElsewhere = task.sessions?.some((l) => l.computerId);
  if (opts.liveStatus || linkedElsewhere || !opts.seesAll) return age ? { text: age, tone: 'muted' } : null;
  return { text: age ? `${age}, no session on it` : 'No session on it', tone: 'muted' };
}

const STATUS_RANK: Partial<Record<SessionStatus, number>> = { approval: 0, input: 1, working: 2, prompting: 3 };

/** The most telling status among a task's linked sessions running here; ended and unknown ones don't count. */
export function linkedStatus(task: AgendaTask, statusOf: (sessionId: string) => SessionStatus | undefined): SessionStatus | undefined {
  return (task.sessions ?? [])
    .flatMap((l) => (l.computerId ? [] : statusOf(l.sessionId) ?? []))
    .filter((s) => s !== 'ended')
    .sort((a, b) => (STATUS_RANK[a] ?? 9) - (STATUS_RANK[b] ?? 9))[0];
}
