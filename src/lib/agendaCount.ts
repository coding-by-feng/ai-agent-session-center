/**
 * agendaCount — how many agenda tasks are still open: the NavBar AGENDA tab's number, the session panel's
 * Agenda button and the phone Sessions bar's Agenda button (Dec 5 2026) all show this one count.
 */
import type { AgendaTask } from '@/types/agenda';

export function countOpenTasks(tasks: Iterable<AgendaTask>): number {
  let open = 0;
  for (const task of tasks) if (!task.completed) open += 1;
  return open;
}

/** The badge's text: past 99 it reads "99+". */
export function openTaskBadge(count: number): string {
  return count > 99 ? '99+' : String(count);
}

/** The words a screen reader hears for the button. */
export function agendaButtonLabel(count: number): string {
  if (count === 0) return 'Agenda';
  return `Agenda, ${count} open task${count === 1 ? '' : 's'}`;
}
