/**
 * A task card's attachments (Dec 19 2026): up to three thumbnails and how many files in all. Nothing when the
 * task has none, so cards without attachments keep their height.
 */
import { AttachmentThumb } from '@/components/agenda/AgendaDetailsField';
import { useAgendaMediaStore, type AgendaMediaItem } from '@/stores/agendaMediaStore';
import styles from '@/styles/modules/Agenda.module.css';

const NONE: readonly AgendaMediaItem[] = [];
const SHOWN = 3;

export default function AgendaCardMedia({ taskId }: { taskId: string }) {
  const items = useAgendaMediaStore((s) => s.byTask.get(taskId) ?? NONE);
  if (items.length === 0) return null;
  const label = items.length === 1 ? '1 attachment' : `${items.length} attachments`;
  return (
    <div className={styles.cardMedia} role="img" aria-label={label}>
      {items.slice(0, SHOWN).map((item) => <AttachmentThumb key={item.id} item={item} />)}
      <span className={styles.cardMediaCount} aria-hidden="true">{`📎 ${items.length}`}</span>
    </div>
  );
}
