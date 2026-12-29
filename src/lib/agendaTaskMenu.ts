/** agendaTaskMenu — a task's ⋯ menu, shared by the board's cards and the Cards / List ones, and its priority's class. */
import type { MenuSection } from '@/components/ui/Menu';
import { AGENDA_COLUMNS, COLUMN_LABELS, columnOf, type AgendaColumn } from '@/lib/agendaColumns';
import { localDate } from '@/lib/agendaBoard';
import { focusAfterRemoval } from '@/lib/agendaCards';
import { PRIORITY_LABELS, PRIORITY_ORDER } from '@/lib/agendaTasks';
import { useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import type { AgendaPriority, AgendaTask } from '@/types';

/** Names in Agenda.module.css. */
export const PRIORITY_CLASS: Record<AgendaPriority, string> = {
  urgent: 'priorityUrgent', high: 'priorityHigh', medium: 'priorityMedium', low: 'priorityLow',
};

export interface AgendaMenuActions {
  onLink: (id: string) => void;
  /** The board's shorter card keeps these here; the full card has a button for each. */
  board?: { onQueue: (id: string) => void; onAddSubtask: (id: string) => void };
}

export function agendaMenuSections(task: AgendaTask, now: Date, { onLink, board }: AgendaMenuActions): MenuSection[] {
  const { updateTask, deleteTask, setColumn, setFocused, setSuperfocus } = useAgendaStore.getState();
  const day = (offset: number) => localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
  const due = (id: string, label: string, dueDate: string | null) => ({
    id, label, kind: 'radio' as const, checked: (task.dueDate ?? null) === dueDate, onSelect: () => void updateTask(task.id, { dueDate }),
  });
  const action = (id: string, label: string, onSelect: () => void) => ({ id, label, kind: 'action' as const, onSelect });
  // In Cards and List a started task keeps its place; only shipping (or reopening) takes it away.
  const goes = (c: AgendaColumn) => c !== columnOf(task) && (!!board || c === 'shipped' || task.completed);
  const leave = (then: () => void) => () => { focusAfterRemoval(task.id); then(); };
  return [
    {
      id: 'column',
      title: 'Move to',
      items: AGENDA_COLUMNS.map((c) => ({
        id: c, label: COLUMN_LABELS[c], kind: 'radio' as const, checked: columnOf(task) === c,
        onSelect: goes(c) ? leave(() => void setColumn(task.id, c)) : () => void setColumn(task.id, c),
      })),
    },
    {
      id: 'actions',
      items: [
        ...(task.completed ? [] : [
          ...(board ? [
            action('focus', task.focusedAt ? 'Remove from Focus' : 'Focus', () => void setFocused(task.id, !task.focusedAt)),
          ] : []),
          // Superfocus (Dec 15 2026): the one task now; "Back to Focus" lets it go, keeping Focus.
          action('superfocus', task.superfocusedAt ? 'Back to Focus' : 'Superfocus', () => void setSuperfocus(task.id, !task.superfocusedAt)),
          ...(board && task.superfocusedAt ? [
            action('superfocus-mode', 'Show only this task', () => useAgendaViewStore.getState().setPrefs({ superfocusMode: true })),
          ] : []),
          ...(board ? [
            action('queue', 'Queue in session…', () => board.onQueue(task.id)),
            action('subtask', 'Add subtask', () => board.onAddSubtask(task.id)),
          ] : []),
        ]),
        action('link', 'Link session…', () => onLink(task.id)),
      ],
    },
    {
      id: 'priority',
      title: 'Priority',
      items: PRIORITY_ORDER.map((p) => ({
        id: p, label: PRIORITY_LABELS[p], kind: 'radio' as const, checked: task.priority === p, onSelect: () => void updateTask(task.id, { priority: p }),
      })),
    },
    { id: 'due', title: 'Due', items: [due('today', 'Today', day(0)), due('tomorrow', 'Tomorrow', day(1)), due('week', 'In a week', day(7)), due('none', 'No date', null)] },
    { id: 'delete', items: [action('delete', 'Delete', leave(() => void deleteTask(task.id)))] },
  ];
}
