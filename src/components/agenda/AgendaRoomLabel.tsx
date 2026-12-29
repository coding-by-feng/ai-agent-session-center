/** AgendaRoomLabel — the room a task is filed under (Dec 18 2026), as it is now; nothing for Ungrouped, or when the list groups by room. */
import { agendaRoomLabel } from '@/lib/agendaRooms';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import { useRoomStore } from '@/stores/roomStore';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

export default function AgendaRoomLabel({ task }: { task: AgendaTask }) {
  const label = useRoomStore((s) => agendaRoomLabel(s.rooms, task.room));
  const byRoom = useAgendaViewStore((s) => !s.board && s.groupBy === 'room');
  if (!label || byRoom) return null;
  return <span className={styles.roomLabel} title={`Room: ${label}`}>{label}</span>;
}
