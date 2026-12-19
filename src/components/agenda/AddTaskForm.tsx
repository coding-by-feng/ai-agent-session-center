/**
 * AddTaskForm — one line becomes a task (lib/agendaQuickAdd); what it was read as shows while typing.
 * ⤢ (Dec 19 2026, Full only) opens a composer under the line for details with formatting, pictures, video and
 * files (AgendaDetailsField); pasting or dropping a file on the line opens it too. The line stays the title.
 */
import { useMemo, useState, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent, type RefObject } from 'react';
import IconButton from '@/components/ui/IconButton';
import AgendaDetailsField, { AGENDA_DETAILS_MAX } from './AgendaDetailsField';
import { IS_LITE } from '@/lib/edition';
import { insertAtCaret, mediaMarkdown } from '@/lib/noteMedia';
import { useAgendaMediaStore } from '@/stores/agendaMediaStore';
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
  const subtaskOf = useAgendaViewStore((s) => s.subtaskOf);
  const setSubtaskOf = useAgendaViewStore((s) => s.setSubtaskOf);
  const parentTitle = useAgendaStore((s) => (subtaskOf ? s.tasks.get(subtaskOf)?.title ?? null : null));
  const parsed = useMemo(() => parseQuickAdd(draft, now), [draft, now]);
  const tooLong = parsed.title.length > TITLE_MAX;
  const [expanded, setExpanded] = useState(false);
  const [details, setDetails] = useState('');
  /** The id the composed task will have: its files are uploaded against it before it exists. */
  const [composeId, setComposeId] = useState(newAgendaId);
  const [adding, setAdding] = useState(false);
  const detailsTooLong = details.length > AGENDA_DETAILS_MAX;

  /** "+ Subtask" (Dec 19 2026): added under that task while it still exists. */
  function underParent(): { parentId?: string } {
    const parent = useAgendaViewStore.getState().subtaskOf;
    return parent && useAgendaStore.getState().tasks.has(parent) ? { parentId: parent } : {};
  }

  async function send(line: string, id: string): Promise<void> {
    // Filtering on a room (Dec 18 2026): a task added here goes in that room, or it would vanish from the list.
    const filtered = useAgendaViewStore.getState().room;
    const room = filtered === 'all' ? null : agendaRoomRef(useRoomStore.getState().rooms, filtered);
    if (await createTask({ ...parseQuickAdd(line, now), ...(room ? { room } : {}), ...underParent() }, { quiet: true, id })) return;
    const view = useAgendaViewStore.getState();
    // Give the words back, unless the next task is already being typed over them.
    if (view.draft === '') {
      useAgendaViewStore.setState({ draft: line, draftId: id });
      showToast('Not added. Your text is back in the box.', 'error', 6000);
    } else {
      view.setFailedAdds([...view.failedAdds, { id, line }]);
    }
  }

  /** The composer's add: everything stays until the task is saved. */
  async function addComposed(): Promise<void> {
    if (!parsed.title || tooLong || detailsTooLong || adding) return;
    const filtered = useAgendaViewStore.getState().room;
    const room = filtered === 'all' ? null : agendaRoomRef(useRoomStore.getState().rooms, filtered);
    const description = details.trim();
    setAdding(true);
    const ok = await createTask({ ...parseQuickAdd(draft, now), ...(description ? { description } : {}), ...(room ? { room } : {}), ...underParent() }, { quiet: true, id: composeId });
    setAdding(false);
    if (!ok) {
      showToast('Not added. Everything you wrote is still here.', 'error', 6000);
      return;
    }
    setDraft('');
    setDetails('');
    setExpanded(false);
    setComposeId(newAgendaId());
    void useAgendaMediaStore.getState().load();
  }

  /** Files pasted or dropped on the line: open the composer and attach them there. */
  async function attachFromLine(files: readonly File[]): Promise<void> {
    setExpanded(true);
    let text = details;
    for (const file of files) {
      const result = await useAgendaMediaStore.getState().upload(composeId, file);
      if (!result.ok) {
        showToast(result.error, 'error');
        continue;
      }
      if (result.item.inline) {
        text = insertAtCaret(text, text.length, mediaMarkdown(file.name, result.item.url)).text;
        setDetails(text);
      }
    }
  }

  function onLinePaste(e: ClipboardEvent<HTMLInputElement>): void {
    if (IS_LITE || e.clipboardData.files.length === 0) return;
    e.preventDefault();
    void attachFromLine(Array.from(e.clipboardData.files));
  }

  function onLineDrop(e: DragEvent<HTMLInputElement>): void {
    if (IS_LITE || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    void attachFromLine(Array.from(e.dataTransfer.files));
  }

  function submit(e: FormEvent): void {
    e.preventDefault();
    if (expanded) {
      void addComposed();
      return;
    }
    if (!parsed.title || tooLong) return;
    const id = useAgendaViewStore.getState().draftId ?? newAgendaId();
    setDraft('');
    void send(draft, id);
  }

  const forget = (id: string) => setFailedAdds(useAgendaViewStore.getState().failedAdds.filter((f) => f.id !== id));

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    // The Enter that picks a Chinese or Japanese candidate must not add the task (WebKit: keyCode 229).
    if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
    if (e.key === 'Escape') {
      if (subtaskOf && !draft) setSubtaskOf(null);
      else e.currentTarget.blur();
    }
  }

  const preview = [
    PRIORITY_LABELS[parsed.priority],
    ...parsed.tags.map((t) => `#${t}`),
    ...(parsed.dueDate ? [formatDueDate(parsed.dueDate, now)] : []),
  ].join(' · ');

  return (
    <form className={styles.addForm} onSubmit={submit} aria-label={parentTitle ? `Add a subtask of "${parentTitle}"` : 'Add a task'}>
      {subtaskOf && parentTitle && (
        <p className={styles.subtaskOf} role="status">
          <span className={styles.subtaskOfText}>{`Subtask of “${parentTitle}”`}</span>
          <Button size="sm" variant="quiet" onClick={() => { setSubtaskOf(null); inputRef.current?.focus(); }}>Top level</Button>
        </p>
      )}
      <div className={styles.addLine}>
        <TextInput
          ref={inputRef}
          className={styles.addInput}
          placeholder={parentTitle ? 'Add a subtask…   !high  #tag  ^fri' : 'Add a task…   !high  #tag  ^fri'}
          aria-label="New task"
          aria-describedby={draft ? PREVIEW_ID : undefined}
          aria-invalid={tooLong || undefined}
          data-agenda-add=""
          autoComplete="off"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onLinePaste}
          onDrop={onLineDrop}
        />
        {!IS_LITE && (
          <IconButton
            label={expanded ? 'Fewer details' : 'More details'}
            description="Formatting, pictures, video and files"
            aria-expanded={expanded}
            aria-controls="agenda-composer"
            onClick={() => setExpanded((x) => !x)}
          >
            <span className={styles.composerToggle} aria-hidden="true">{expanded ? '⤡' : '⤢'}</span>
          </IconButton>
        )}
        <Button type="submit" variant="primary" icon={<PlusIcon />} disabled={!parsed.title || tooLong || (expanded && (detailsTooLong || adding))}>Add</Button>
        <AskAgendaButton />
        <AgendaCloudButton />
      </div>
      {draft && (
        <p id={PREVIEW_ID} className={styles.addPreview}>
          {tooLong ? `The title is ${parsed.title.length - TITLE_MAX} characters too long.` : preview}
        </p>
      )}
      {expanded && (
        <div
          id="agenda-composer"
          className={styles.composer}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void addComposed(); }
            if (e.key === 'Escape') { e.stopPropagation(); setExpanded(false); inputRef.current?.focus(); }
          }}
        >
          <AgendaDetailsField taskId={composeId} value={details} onChange={setDetails} autoFocus={Boolean(draft)} rows={5} />
          <div className={styles.composerActions}>
            <Button variant="quiet" onClick={() => { setExpanded(false); inputRef.current?.focus(); }}>Close</Button>
            <Button variant="primary" icon={<PlusIcon />} disabled={!parsed.title || tooLong || detailsTooLong || adding} onClick={() => void addComposed()}>
              {adding ? 'Adding…' : 'Add task'}
            </Button>
          </div>
          {!parsed.title && <p className={styles.detailsHint}>Type the task’s title in the box above.</p>}
        </div>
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
