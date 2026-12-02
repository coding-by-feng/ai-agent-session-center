// agendaTaskChanges.ts — what a write to one agenda task changes (PUT /agenda/:id and the toggle), and the
// `focused_at` column's migration. Completing a task always releases Focus, whoever completed it.
import type { Database } from 'better-sqlite3';
import type { AgendaTask } from '../src/types/agenda.js';

export interface AgendaChanges extends Partial<Pick<AgendaTask, 'title' | 'description' | 'priority' | 'tags' | 'completed'>> {
  /** null clears the date. */
  dueDate?: string | null;
  focused?: boolean;
}

export function applyAgendaUpdate(existing: AgendaTask, changes: AgendaChanges, now: string): AgendaTask {
  const { focused, dueDate, ...fields } = changes;
  const completed = fields.completed ?? existing.completed;
  const focusedAt = focused === undefined ? existing.focusedAt : focused ? existing.focusedAt ?? now : undefined;
  // Focusing is not a change to the task: a stale task stays stale.
  const edited = Object.keys(fields).length > 0 || dueDate !== undefined;
  return {
    ...existing,
    ...fields,
    dueDate: dueDate === null ? undefined : dueDate ?? existing.dueDate,
    completedAt: !completed ? undefined : existing.completed ? existing.completedAt : now,
    focusedAt: completed ? undefined : focusedAt,
    updatedAt: edited ? now : existing.updatedAt,
  };
}

export function applyAgendaToggle(existing: AgendaTask, now: string): AgendaTask {
  return applyAgendaUpdate(existing, { completed: !existing.completed, focused: false }, now);
}

/** Safe on every boot: an older database gains the column, a newer one is left alone. */
export function addAgendaFocusColumn(db: Database): void {
  const columns = db.prepare('PRAGMA table_info(agenda_tasks)').all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === 'focused_at')) db.exec('ALTER TABLE agenda_tasks ADD COLUMN focused_at TEXT');
}
