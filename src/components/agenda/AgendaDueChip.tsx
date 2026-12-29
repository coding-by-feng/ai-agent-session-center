/** AgendaDueChip — a task's due date on its card: red once overdue, amber today. */
import Chip from '@/components/ui/Chip';
import { formatDueDate, localDate } from '@/lib/agendaBoard';
import type { AgendaTask } from '@/types';

export default function AgendaDueChip({ task, now }: { task: AgendaTask; now: Date }) {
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
