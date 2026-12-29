/**
 * agendaBoard — what the desktop AGENDA board draws: the Focus section, the
 * quick filters with their counts, and the groups. Filtering and sorting are
 * agendaTasks.ts, shared with the phone.
 */
import type { AgendaFilter, AgendaTask } from '@/types';
import { PRIORITY_LABELS, PRIORITY_ORDER, matchesFilter, sortTasks } from '@/lib/agendaTasks';
import { sortByAgendaOrder } from '@/lib/agendaOrder';
import { agendaRoomPath, groupTasksByRoom, taskInRoomTree } from '@/lib/agendaRooms';
import type { Room } from '@/types/room';

export const AGENDA_QUICK_FILTERS = ['all', 'today', 'overdue', 'stale'] as const;
export const AGENDA_GROUPINGS = ['priority', 'due', 'tag', 'room', 'none'] as const;
export type AgendaQuickFilter = (typeof AGENDA_QUICK_FILTERS)[number];
export type AgendaGrouping = (typeof AGENDA_GROUPINGS)[number];

export interface AgendaBoardView {
  quick: AgendaQuickFilter;
  groupBy: AgendaGrouping;
  /** Only tasks filed under this room or its sub-rooms (Dec 18 2026); absent or 'all': every task. */
  room?: string;
  /** This Mac's rooms, for the room grouping and filter. */
  rooms?: readonly Room[];
  /** Names the tag groups when the tasks were filtered already (the phone); absent: the filter's own tag. */
  activeTag?: string;
}

export interface AgendaBoardGroup {
  id: string;
  label: string;
  tasks: AgendaTask[];
}

export interface AgendaBoard {
  /** The one Superfocus task (Dec 15 2026), open; null when none. It is not in `focused`. */
  superfocused: AgendaTask | null;
  /** Open focused tasks, in the order they were dragged into, else focused (lib/agendaOrder). No filter touches them. */
  focused: AgendaTask[];
  groups: AgendaBoardGroup[];
  completedTasks: AgendaTask[];
  /** Open, unfocused tasks each quick filter would show. */
  counts: Record<AgendaQuickFilter, number>;
}

const DAY_MS = 86_400_000;
/** A task unchanged for this long is stale, and its card shows its age. */
export const STALE_DAYS = 30;
const WEEK_DAYS = 7;

/** A local calendar day as YYYY-MM-DD, which is what `dueDate` holds. */
export function localDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatDueDate(dueDate: string, now: Date): string {
  const date = new Date(`${dueDate}T00:00:00`);
  if (Number.isNaN(date.getTime())) return dueDate; // stored as free text by another client
  return date.toLocaleDateString('en-US', date.getFullYear() === now.getFullYear()
    ? { weekday: 'short', month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
}

function ageDays(iso: string, now: Date): number {
  const days = Math.floor((now.getTime() - Date.parse(iso)) / DAY_MS);
  return Number.isFinite(days) ? days : 0;
}

/** "30 d", "7 mo", "1 y"; null while the task is not stale. */
export function ageLabel(iso: string, now: Date): string | null {
  const days = ageDays(iso, now);
  if (days < STALE_DAYS) return null;
  if (days < 60) return `${days} d`;
  if (days < 365) return `${Math.floor(days / 30.44)} mo`;
  return `${Math.floor(days / 365)} y`;
}

/** "12m", "2h 5m", "3 d" since a moment; null under a minute, or for no date. */
export function elapsedLabel(since: string | undefined, now: Date): string | null {
  const minutes = since ? Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 60_000)) : NaN;
  if (!Number.isFinite(minutes) || minutes < 1) return null;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`;
  return `${Math.floor(hours / 24)} d`;
}

/** "In progress · 12m": how long it has been in progress, from the minute tick the board already redraws on. */
/** The in-progress chip's two parts: the words, which may be cut short, and the elapsed time (null under a minute). */
export function inProgressParts(startedAt: string, now: Date): { label: string; time: string | null } {
  return { label: 'In progress', time: elapsedLabel(startedAt, now) };
}

export function inProgressLabel(startedAt: string, now: Date): string {
  const { label, time } = inProgressParts(startedAt, now);
  return time ? `${label} · ${time}` : label;
}

export function matchesQuick(task: AgendaTask, quick: AgendaQuickFilter, today: string, now: Date): boolean {
  if (quick === 'today') return task.dueDate === today;
  if (quick === 'overdue') return !!task.dueDate && task.dueDate < today;
  if (quick === 'stale') return ageDays(task.updatedAt, now) >= STALE_DAYS;
  return true;
}

const DUE_LABELS = { overdue: 'Overdue', today: 'Today', week: 'Next 7 days', later: 'Later', none: 'No date' } as const;

/** By room (Dec 18 2026): each sub-room after its parent, named by its path; a task of a deleted room goes up. */
function groupByRoom(tasks: AgendaTask[], rooms: readonly Room[]): AgendaBoardGroup[] {
  return groupTasksByRoom(tasks, rooms)
    .filter((g) => g.tasks.length > 0)
    .map((g) => {
      const room = rooms.find((r) => r.id === g.key);
      return room
        ? { id: `room:${g.key}`, label: agendaRoomPath(rooms, { id: room.id, name: room.name }), tasks: g.tasks }
        : { id: 'room:none', label: 'Ungrouped', tasks: g.tasks };
    });
}

function groupTasks(tasks: AgendaTask[], by: AgendaGrouping, activeTag: string, now: Date, rooms: readonly Room[]): AgendaBoardGroup[] {
  if (by === 'room') return groupByRoom(tasks, rooms);
  if (by === 'none') return tasks.length > 0 ? [{ id: 'all', label: 'Tasks', tasks }] : [];
  if (by === 'tag') {
    // One group per task, so a card (and its keyboard place) is never drawn twice.
    const tagOf = (t: AgendaTask) => (activeTag !== 'all' ? activeTag : t.tags[0] ?? '');
    return [...new Set(tasks.map(tagOf))]
      .sort((a, b) => Number(a === '') - Number(b === '') || a.localeCompare(b))
      .map((tag) => ({ id: `tag:${tag}`, label: tag ? `#${tag}` : 'No tag', tasks: tasks.filter((t) => tagOf(t) === tag) }));
  }
  if (by === 'priority') {
    return PRIORITY_ORDER
      .map((p) => ({ id: p as string, label: PRIORITY_LABELS[p], tasks: tasks.filter((t) => t.priority === p) }))
      .filter((g) => g.tasks.length > 0);
  }
  const today = localDate(now);
  const weekEnd = localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + WEEK_DAYS));
  const dueOf = (t: AgendaTask): keyof typeof DUE_LABELS => {
    if (!t.dueDate) return 'none';
    if (t.dueDate < today) return 'overdue';
    if (t.dueDate === today) return 'today';
    return t.dueDate <= weekEnd ? 'week' : 'later';
  };
  return (Object.keys(DUE_LABELS) as Array<keyof typeof DUE_LABELS>)
    .map((id) => ({ id: id as string, label: DUE_LABELS[id], tasks: tasks.filter((t) => dueOf(t) === id) }))
    .filter((g) => g.tasks.length > 0);
}

export function buildAgendaBoard(
  all: Iterable<AgendaTask>,
  filter: AgendaFilter,
  view: AgendaBoardView,
  now: Date,
): AgendaBoard {
  const tasks = [...all];
  const isFocused = (t: AgendaTask) => !t.completed && !!t.focusedAt;
  const rooms = view.rooms ?? [];
  const inRoom = (t: AgendaTask) => !view.room || view.room === 'all' || taskInRoomTree(rooms, t, view.room);
  const matching = tasks.filter((t) => !isFocused(t) && inRoom(t) && matchesFilter(t, filter.search, filter.priority, filter.tag));
  const open = sortTasks(matching.filter((t) => !t.completed), filter.sortBy);
  const today = localDate(now);
  const count = (quick: AgendaQuickFilter) => open.filter((t) => matchesQuick(t, quick, today, now)).length;
  // At most one: should two ever arrive (an older server), the newest superfocus wins and the other shows in Focus.
  const superfocused = tasks.filter((t) => isFocused(t) && !!t.superfocusedAt)
    .sort((a, b) => (b.superfocusedAt ?? '').localeCompare(a.superfocusedAt ?? ''))[0] ?? null;
  return {
    superfocused,
    focused: sortByAgendaOrder(tasks.filter((t) => isFocused(t) && t !== superfocused), 'focus'),
    groups: groupTasks(open.filter((t) => matchesQuick(t, view.quick, today, now)), view.groupBy, view.activeTag ?? filter.tag, now, rooms),
    completedTasks: sortTasks(matching.filter((t) => t.completed), filter.sortBy),
    counts: { all: count('all'), today: count('today'), overdue: count('overdue'), stale: count('stale') },
  };
}

// ---------------------------------------------------------------------------
// Links in a task's text
// ---------------------------------------------------------------------------

export interface TextPart {
  text: string;
  href?: string;
}

const URL_RE = /https?:\/\/[^\s<>"'，。；：！？、（）「」《》【】]+/gi;
const SHORT_URL = 40;

/** Sentence punctuation, or a bracket the address never opened, is not part of it. */
function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const last = url.at(-1) ?? '';
    const unbalanced = last === ')' && url.split(')').length > url.split('(').length;
    if (!/[.,;:!?\]]/.test(last) && !unbalanced) return url;
    url = url.slice(0, -1);
  }
}

function isLocalHost(host: string): boolean {
  return host === 'localhost' || host.endsWith('.localhost') || host.startsWith('127.') || host === '0.0.0.0' || host.startsWith('[');
}

/** The path as a person reads it; left encoded if it is malformed or would hide or reorder text. */
function readablePath(path: string): string {
  try {
    const decoded = decodeURI(path);
    return /[\p{C}\p{Z}]/u.test(decoded) ? path : decoded;
  } catch {
    return path; // a lone % is valid in an address
  }
}

function shortUrl(url: URL): string {
  const host = url.host.replace(/^www\./, '');
  const path = readablePath(url.pathname.replace(/\/$/, ''));
  const whole = `${host}${path}${url.search}`;
  if (whole.length <= SHORT_URL) return whole;
  const last = path.split('/').filter(Boolean).at(-1);
  return last && last.length <= SHORT_URL ? `${host}/…/${last}` : `${host}/…`;
}

export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let at = 0;
  for (const match of text.matchAll(URL_RE)) {
    const raw = trimUrl(match[0]);
    // A local address opens inside the app, with its privileges: never from a task's text.
    if (!URL.canParse(raw) || isLocalHost(new URL(raw).hostname)) continue;
    if (match.index > at) parts.push({ text: text.slice(at, match.index) });
    parts.push({ text: shortUrl(new URL(raw)), href: raw });
    at = match.index + raw.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** "12 min", "1h 12m", "3 d": how long it has been the one task. */
export function superfocusAge(since: string | undefined, now: Date): string {
  const start = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(start)) return '';
  const min = Math.max(0, Math.floor((now.getTime() - start) / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ${min % 60}m`;
  return `${Math.floor(h / 24)} d`;
}
