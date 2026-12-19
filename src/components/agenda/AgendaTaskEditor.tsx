/**
 * AgendaTaskEditor — every field of one task. Saves only the fields changed
 * here, so an edit made elsewhere meanwhile is not overwritten; closing with
 * unsaved edits asks first.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import NativeSelect from '@/components/ui/NativeSelect';
import TextArea from '@/components/ui/TextArea';
import TextInput from '@/components/ui/TextInput';
import AgendaSessionChips from '@/components/agenda/AgendaSessionChips';
import AgendaDetailsField, { AGENDA_DETAILS_MAX } from '@/components/agenda/AgendaDetailsField';
import { IS_LITE } from '@/lib/edition';
import { hasLinkTargets, linkOptions, linkTargetFor, useAgendaLinkTargets } from '@/hooks/useAgendaLinkTargets';
import { focusAfterRemoval, focusCard } from '@/lib/agendaCards';
import { AGENDA_PRIORITY_OPTIONS, parseTags } from '@/lib/agendaTasks';
import { isUnsavedTask, useAgendaStore, type AgendaTaskEdit } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import { useUiStore } from '@/stores/uiStore';
import { useRoomStore } from '@/stores/roomStore';
import { agendaRoomOptions, agendaRoomRef, resolveAgendaRoom } from '@/lib/agendaRooms';
import { childrenIndex, descendantIds } from '@/lib/agendaTree';
import type { Room } from '@/types/room';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

export const AGENDA_EDITOR_MODAL = 'agenda-task';

/** `roomId` is the room picked here, or undefined while untouched (a draft from before Dec 18 2026 has none). */
const draftOf = (t: AgendaTask, roomId?: string) => ({
  title: t.title, priority: t.priority, dueDate: t.dueDate ?? '', tags: t.tags.join(', '), details: t.description ?? '',
  roomId,
  // Dec 19 2026: '' = the top level.
  parentId: t.parentId ?? '',
});
type Draft = ReturnType<typeof draftOf>;

/** The room change, if any: only a pick made here, and never a room deleted while the dialog was open. */
function roomEditOf(from: string, to: string | undefined, rooms: readonly Room[]): Pick<AgendaTaskEdit, 'room'> {
  if (to === undefined || to === from) return {};
  if (to === '') return { room: null };
  const ref = agendaRoomRef(rooms, to);
  return ref ? { room: ref } : {};
}

function editOf(from: Draft, to: Draft, rooms: readonly Room[], roomBase: string): AgendaTaskEdit {
  return {
    ...roomEditOf(roomBase, to.roomId, rooms),
    ...(to.title !== from.title && { title: to.title.trim() }),
    ...(to.priority !== from.priority && { priority: to.priority }),
    ...(to.dueDate !== from.dueDate && { dueDate: to.dueDate || null }),
    ...(to.tags !== from.tags && { tags: [...new Set(parseTags(to.tags))] }),
    ...(to.details !== from.details && { description: to.details.trim() }),
    ...(to.parentId !== from.parentId && { parentId: to.parentId || null }),
  };
}

export default function AgendaTaskEditor({ task }: { task: AgendaTask }) {
  const current = useAgendaStore((s) => s.tasks.get(task.id));
  const updateTask = useAgendaStore((s) => s.updateTask);
  const deleteTask = useAgendaStore((s) => s.deleteTask);
  const key = `edit:${task.id}`;
  // Left unfinished earlier (another dialog, Back, a phone-width window): carry on from there.
  const [kept] = useState(() => useAgendaViewStore.getState().drafts.get(key) as { opened: AgendaTask; draft: Draft } | undefined);
  const [opened, setOpened] = useState(kept?.opened ?? task);
  const [draft, setDraft] = useState(() => kept?.draft ?? draftOf(task));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const keepRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLTextAreaElement>(null);

  const rooms = useRoomStore((s) => s.rooms);
  const roomOptions = [{ value: '', label: 'Ungrouped' }, ...agendaRoomOptions(rooms)];
  // The room it shows under now. Only a pick made here is a change, so rooms that load late never move it (review, Dec 18 2026).
  const roomBase = resolveAgendaRoom(rooms, opened.room)?.id ?? '';
  const edit = editOf(draftOf(opened), draft, rooms, roomBase);
  // Subtask of (Dec 19 2026): any task but this one and those under it, which would make a loop.
  const allTasks = useAgendaStore((s) => s.tasks);
  const parentOptions = useMemo(() => {
    const under = descendantIds(childrenIndex(allTasks.values()), task.id);
    const picks = [...allTasks.values()]
      .filter((t) => t.id !== task.id && !under.has(t.id) && !isUnsavedTask(t.id))
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((t) => ({ value: t.id, label: t.completed ? `${t.title} (done)` : t.title }));
    return [{ value: '', label: 'None (top level)' }, ...picks];
  }, [allTasks, task.id]);
  /** The fields edited here, as typed. */
  const typed = Object.fromEntries(Object.entries(draft).filter(([k, v]) => v !== draftOf(opened)[k as keyof Draft])) as Partial<Draft>;
  const dirty = Object.keys(edit).length > 0;
  const changedElsewhere = !saving && !!current && current.updatedAt !== opened.updatedAt;
  const tagsProblem = parseTags(draft.tags).length > 20 || parseTags(draft.tags).some((t) => t.length > 100);
  const detailsTooLong = draft.details.length > AGENDA_DETAILS_MAX;
  const change = (partial: Partial<Draft>) => setDraft((d) => ({ ...d, ...partial }));

  useEffect(() => {
    const view = useAgendaViewStore.getState();
    if (dirty) view.saveDraft(key, { opened, draft });
    else view.dropDraft(key);
  }, [dirty, draft, key, opened]);

  const beforeClose = useCallback(() => {
    if (saving) return false;
    if (!dirty) return true;
    setConfirming(true);
    return false;
  }, [dirty, saving]);

  const close = useCallback(() => {
    useAgendaViewStore.getState().dropDraft(`edit:${task.id}`);
    useUiStore.getState().closeModal();
    // The board is back by then; the card may have moved to another group.
    requestAnimationFrame(() => focusCard(task.id));
  }, [task.id]);

  // Capture: the app's own Escape would close the dialog without asking.
  useEffect(() => {
    function onEscape(e: KeyboardEvent): void {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return; // it cancels an input-method candidate
      e.preventDefault();
      if (confirming) setConfirming(false);
      else if (beforeClose()) close();
    }
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, [beforeClose, close, confirming]);

  // After Modal's own first focus, which is its corner button.
  useEffect(() => titleRef.current?.focus(), []);
  useEffect(() => { if (confirming) keepRef.current?.focus(); }, [confirming]);

  async function save(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (saving || !draft.title.trim() || tagsProblem || detailsTooLong || !current) return;
    if (dirty) {
      setSaving(true);
      setFailed(false);
      const saved = await updateTask(task.id, edit, { quiet: true });
      setSaving(false);
      if (!saved) {
        setFailed(true);
        return;
      }
    }
    close();
  }

  function remove(): void {
    focusAfterRemoval(task.id);
    useAgendaViewStore.getState().dropDraft(key);
    useUiStore.getState().closeModal();
    void deleteTask(task.id);
  }

  return (
    <Modal modalId={AGENDA_EDITOR_MODAL} title="Task" panelClassName={styles.dialog} beforeClose={beforeClose} onClose={() => requestAnimationFrame(() => focusCard(task.id))}>
      <form
        className={styles.form}
        onSubmit={(e) => void save(e)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save(e); }}
      >
        <div className={styles.formBody}>
          {!current && <p className={styles.notice} role="status">This task was deleted elsewhere.</p>}
          {changedElsewhere && (
            <p className={styles.notice} role="status">
              <span>Changed elsewhere. Saving keeps those changes, except in fields you edited.</span>
              <Button size="sm" onClick={() => { setOpened(current); setDraft({ ...draftOf(current), ...typed }); }}>Load them</Button>
            </p>
          )}
          <label className={styles.formField}>
            <span>Title</span>
            <TextArea ref={titleRef} rows={2} value={draft.title} maxLength={500} required onChange={(e) => change({ title: e.target.value.replace(/\n/g, ' ') })}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing && e.keyCode !== 229) void save(e); }} />
          </label>
          <div className={styles.formPair}>
            <label className={styles.formField}>
              <span>Priority</span>
              <NativeSelect value={draft.priority} onChange={(priority) => change({ priority })} options={AGENDA_PRIORITY_OPTIONS} />
            </label>
            <div className={styles.formField}>
              <label htmlFor="agenda-edit-due">Due</label>
              <div className={styles.due}>
                <TextInput id="agenda-edit-due" type="date" value={draft.dueDate} onChange={(e) => change({ dueDate: e.target.value })} />
                {draft.dueDate && <Button variant="quiet" onClick={() => change({ dueDate: '' })}>Clear</Button>}
              </div>
            </div>
          </div>
          <label className={styles.formField}>
            <span>Tags, comma-separated</span>
            <TextInput value={draft.tags} aria-invalid={tagsProblem || undefined} onChange={(e) => change({ tags: e.target.value })} />
            {tagsProblem && <span className={styles.problem}>At most 20 tags, 100 characters each.</span>}
          </label>
          {roomOptions.length > 1 && (
            <label className={styles.formField}>
              <span>Room</span>
              <NativeSelect value={draft.roomId ?? roomBase} onChange={(roomId) => change({ roomId })} options={roomOptions} />
            </label>
          )}
          {parentOptions.length > 1 && (
            <label className={styles.formField}>
              <span>Subtask of</span>
              <NativeSelect value={draft.parentId} onChange={(parentId) => change({ parentId })} options={parentOptions} />
            </label>
          )}
          {current && <EditorSessions task={current} />}
          {IS_LITE ? (
            <label className={styles.formField}>
              <span>Details</span>
              <TextArea rows={6} value={draft.details} maxLength={5000} onChange={(e) => change({ details: e.target.value })} />
            </label>
          ) : (
            // Formatting, pictures, video and files (Dec 19 2026). Files save at once; the text saves with Save.
            <AgendaDetailsField taskId={task.id} value={draft.details} onChange={(details) => change({ details })} />
          )}
          {failed && <p className={styles.problem} role="alert">Not saved. Your edits are still here: try again.</p>}
          <p className={styles.created}>{`Created ${new Date(task.createdAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}`}</p>
        </div>
        {confirming ? (
          <div className={styles.formActions} role="group" aria-label="Discard changes?">
            <span className={styles.formQuestion}>Discard your changes?</span>
            <Button ref={keepRef} onClick={() => setConfirming(false)}>Keep editing</Button>
            <Button variant="danger" onClick={close}>Discard</Button>
          </div>
        ) : (
          <div className={styles.formActions}>
            <Button variant="danger" className={styles.formDelete} disabled={!current} onClick={remove}>Delete</Button>
            <Button variant="quiet" onClick={() => { if (beforeClose()) close(); }}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={!draft.title.trim() || tagsProblem || detailsTooLong || !current || saving}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
        )}
      </form>
    </Modal>
  );
}

/** The task's linked sessions, changed at once (not with Save), and a picker that links one more. */
function EditorSessions({ task }: { task: AgendaTask }) {
  const targets = useAgendaLinkTargets(task);
  const linkSession = useAgendaStore((s) => s.linkSession);
  if (!task.sessions?.length && !hasLinkTargets(targets)) return null;
  return (
    <div className={`${styles.formField} ${styles.editorLinks}`} role="group" aria-label="Sessions">
      <span>Sessions</span>
      <AgendaSessionChips task={task} />
      {hasLinkTargets(targets) && (
        <NativeSelect
          aria-label="Link a session"
          value=""
          onChange={(value) => {
            const t = linkTargetFor(targets, value);
            if (t) void linkSession(task.id, t);
          }}
          options={[{ value: '', label: 'Link a session…', disabled: true }, ...linkOptions(targets)]}
        />
      )}
    </div>
  );
}
