/** AddTaskForm — one line becomes a task (lib/agendaQuickAdd); what it was read as shows while typing. */
import { useMemo, type FormEvent, type KeyboardEvent, type RefObject } from 'react';
import Button from '@/components/ui/Button';
import AskAgendaButton from './AskAgendaButton';
import AgendaCloudButton from './AgendaCloudButton';
import TextInput from '@/components/ui/TextInput';
import { showToast } from '@/components/ui/ToastContainer';
import { PlusIcon } from '@/components/agenda/agendaIcons';
import { formatDueDate } from '@/lib/agendaBoard';
import { parseQuickAdd } from '@/lib/agendaQuickAdd';
import { PRIORITY_LABELS } from '@/lib/agendaTasks';
import { newAgendaId, useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import { useRoomStore } from '@/stores/roomStore';
import { agendaRoomRef } from '@/lib/agendaRooms';
import styles from '@/styles/modules/Agenda.module.css';

const TITLE_MAX = 500;
const PREVIEW_ID = 'agenda-add-preview';

export default function AddTaskForm({ inputRef, now }: { inputRef: RefObject<HTMLInputElement | null>; now: Date }) {
  const draft = useAgendaViewStore((s) => s.draft);
  const setDraft = useAgendaViewStore((s) => s.setDraft);
  const failedAdds = useAgendaViewStore((s) => s.failedAdds);
  const setFailedAdds = useAgendaViewStore((s) => s.setFailedAdds);
  const createTask = useAgendaStore((s) => s.createTask);
  const parsed = useMemo(() => parseQuickAdd(draft, now), [draft, now]);
  const tooLong = parsed.title.length > TITLE_MAX;

  async function send(line: string, id: string): Promise<void> {
    // Filtering on a room (Dec 18 2026): a task added here goes in that room, or it would vanish from the list.
    const filtered = useAgendaViewStore.getState().room;
    const room = filtered === 'all' ? null : agendaRoomRef(useRoomStore.getState().rooms, filtered);
    if (await createTask({ ...parseQuickAdd(line, now), ...(room ? { room } : {}) }, { quiet: true, id })) return;
    const view = useAgendaViewStore.getState();
    // Give the words back, unless the next task is already being typed over them.
    if (view.draft === '') {
      useAgendaViewStore.setState({ draft: line, draftId: id });
      showToast('Not added. Your text is back in the box.', 'error', 6000);
    } else {
      view.setFailedAdds([...view.failedAdds, { id, line }]);
    }
  }

  function submit(e: FormEvent): void {
    e.preventDefault();
    if (!parsed.title || tooLong) return;
    const id = useAgendaViewStore.getState().draftId ?? newAgendaId();
    setDraft('');
    void send(draft, id);
  }

  const forget = (id: string) => setFailedAdds(useAgendaViewStore.getState().failedAdds.filter((f) => f.id !== id));

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    // The Enter that picks a Chinese or Japanese candidate must not add the task (WebKit: keyCode 229).
    if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
    if (e.key === 'Escape') e.currentTarget.blur();
  }

  const preview = [
    PRIORITY_LABELS[parsed.priority],
    ...parsed.tags.map((t) => `#${t}`),
    ...(parsed.dueDate ? [formatDueDate(parsed.dueDate, now)] : []),
  ].join(' · ');

  return (
    <form className={styles.addForm} onSubmit={submit} aria-label="Add a task">
      <div className={styles.addLine}>
        <TextInput
          ref={inputRef}
          className={styles.addInput}
          placeholder="Add a task…   !high  #tag  ^fri"
          aria-label="New task"
          aria-describedby={draft ? PREVIEW_ID : undefined}
          aria-invalid={tooLong || undefined}
          data-agenda-add=""
          autoComplete="off"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <Button type="submit" variant="primary" icon={<PlusIcon />} disabled={!parsed.title || tooLong}>Add</Button>
        <AskAgendaButton />
        <AgendaCloudButton />
      </div>
      {draft && (
        <p id={PREVIEW_ID} className={styles.addPreview}>
          {tooLong ? `The title is ${parsed.title.length - TITLE_MAX} characters too long.` : preview}
        </p>
      )}
      {failedAdds.map(({ id, line }) => (
        <p key={id} className={styles.failedAdd} role="status">
          <span>{`Not added: ${line}`}</span>
          <Button size="sm" onClick={() => { forget(id); void send(line, id); }}>Retry</Button>
          <Button size="sm" variant="quiet" onClick={() => forget(id)}>Discard</Button>
        </p>
      ))}
    </form>
  );
}
