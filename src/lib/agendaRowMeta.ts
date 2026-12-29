/**
 * agendaRowMeta — the phone Agenda row's second line (Dec 9 2026), the desktop card's facts in words:
 * in progress, priority (only when the list isn't already grouped by it), due, tags, linked sessions,
 * details, and the stale age. Pure.
 */
import type { AgendaTask } from '@/types';
import { PRIORITY_LABELS } from '@/lib/agendaTasks';
import { agendaStep } from '@/lib/agendaColumns';
import type { SessionStatus } from '@/types/session';
import { ageLabel, inProgressLabel, splitLinks, type AgendaGrouping } from '@/lib/agendaBoard';

export interface MetaPart {
  text: string;
  tone?: 'progress' | 'overdue' | 'muted' | 'attention';
}

/** "Overdue · Oct 7", "Today", "Oct 30": the date with what it means today, worded as the desktop card. */
export function dueLabel(task: AgendaTask, today: string): string {
  if (!task.dueDate) return '';
  const d = new Date(`${task.dueDate}T00:00:00`);
  if (Number.isNaN(d.getTime())) return task.dueDate;
  const sameYear = d.getFullYear() === new Date(`${today}T00:00:00`).getFullYear();
  const date = d.toLocaleDateString('en-US', sameYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
  if (task.completed) return date;
  if (task.dueDate < today) return `Overdue · ${date}`;
  if (task.dueDate === today) return 'Today';
  return date;
}

export interface RowMetaOptions {
  today: string;
  now: Date;
  /** The list's grouping; a priority group already names the priority. Absent: name it. */
  groupBy?: AgendaGrouping;
  /** The row sits in Focus or Completed, which don't say the priority. */
  outsideGroups?: boolean;
  /** A linked session's status here (agendaColumns `linkedStatus`). */
  liveStatus?: SessionStatus;
}

export function agendaRowMeta(task: AgendaTask, opts: RowMetaOptions): MetaPart[] {
  const parts: MetaPart[] = [];
  const step = agendaStep(task, opts.now, { liveStatus: opts.liveStatus });
  if (step?.tone === 'attention') parts.push({ text: `⚠ ${step.text}`, tone: 'attention' });
  else if (step && step.tone !== 'muted') parts.push({ text: step.text, tone: 'progress' });
  else if (task.startedAt && !task.completed) parts.push({ text: inProgressLabel(task.startedAt, opts.now), tone: 'progress' });
  if (opts.outsideGroups || opts.groupBy !== 'priority') parts.push({ text: PRIORITY_LABELS[task.priority] });
  const due = dueLabel(task, opts.today);
  if (due) parts.push({ text: due, tone: !task.completed && !!task.dueDate && task.dueDate < opts.today ? 'overdue' : undefined });
  if (task.tags.length > 0) parts.push({ text: task.tags.map((t) => `#${t}`).join(' ') });
  if (task.sessions && task.sessions.length > 0) parts.push({ text: task.sessions.map((l) => `⌁ ${l.title}`).join(', ') });
  if (task.description) parts.push({ text: 'Details' });
  const age = task.completed ? null : ageLabel(task.updatedAt, opts.now);
  if (age) parts.push({ text: age, tone: 'muted' });
  return parts;
}

/** Pure: a title with its addresses shortened ("github.com/…/career-ops"), as the desktop card shows it. */
export function shortTitle(title: string): string {
  return splitLinks(title).map((p) => p.text).join('');
}

/** Pure: every http(s) address in the task's title and details, once each, in order. */
export function taskLinks(task: Pick<AgendaTask, 'title' | 'description'>): Array<{ href: string; text: string }> {
  const seen = new Set<string>();
  const out: Array<{ href: string; text: string }> = [];
  for (const part of [...splitLinks(task.title), ...splitLinks(task.description ?? '')]) {
    if (!part.href || seen.has(part.href)) continue;
    seen.add(part.href);
    out.push({ href: part.href, text: part.text });
  }
  return out;
}
