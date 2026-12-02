/**
 * AgendaTaskEditor — every field of one task. Saves only the fields changed
 * here, so an edit made elsewhere meanwhile is not overwritten; closing with
 * unsaved edits asks first.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import NativeSelect from '@/components/ui/NativeSelect';
import TextArea from '@/components/ui/TextArea';
import TextInput from '@/components/ui/TextInput';
import AgendaSessionChips from '@/components/agenda/AgendaSessionChips';
import { useAgendaLinkTargets } from '@/hooks/useAgendaLinkTargets';
import { focusAfterRemoval, focusCard } from '@/lib/agendaCards';
import { AGENDA_PRIORITY_OPTIONS, parseTags } from '@/lib/agendaTasks';
import { useAgendaStore, type AgendaTaskEdit } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import { useUiStore } from '@/stores/uiStore';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

export const AGENDA_EDITOR_MODAL = 'agenda-task';

const draftOf = (t: AgendaTask) => ({
  title: t.title, priority: t.priority, dueDate: t.dueDate ?? '', tags: t.tags.join(', '), details: t.description ?? '',
});
type Draft = ReturnType<typeof draftOf>;

function editOf(from: Draft, to: Draft): AgendaTaskEdit {
  return {
    ...(to.title !== from.title && { title: to.title.trim() }),
    ...(to.priority !== from.priority && { priority: to.priority }),
    ...(to.dueDate !== from.dueDate && { dueDate: to.dueDate || null }),
    ...(to.tags !== from.tags && { tags: [...new Set(parseTags(to.tags))] }),
    ...(to.details !== from.details && { description: to.details.trim() }),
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

  const edit = editOf(draftOf(opened), draft);
  /** The fields edited here, as typed. */
  const typed = Object.fromEntries(Object.entries(draft).filter(([k, v]) => v !== draftOf(opened)[k as keyof Draft])) as Partial<Draft>;
  const dirty = Object.keys(edit).length > 0;
  const changedElsewhere = !saving && !!current && current.updatedAt !== opened.updatedAt;
  const tagsProblem = parseTags(draft.tags).length > 20 || parseTags(draft.tags).some((t) => t.length > 100);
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
    if (saving || !draft.title.trim() || tagsProblem || !current) return;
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
          {current && <EditorSessions task={current} />}
          <label className={styles.formField}>
            <span>Details</span>
            <TextArea rows={6} value={draft.details} maxLength={5000} onChange={(e) => change({ details: e.target.value })} />
          </label>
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
            <Button type="submit" variant="primary" disabled={!draft.title.trim() || tagsProblem || !current || saving}>{saving ? 'Saving…' : 'Save'}</Button>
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
  if (!task.sessions?.length && targets.length === 0) return null;
  return (
    <div className={`${styles.formField} ${styles.editorLinks}`} role="group" aria-label="Sessions">
      <span>Sessions</span>
      <AgendaSessionChips task={task} />
      {targets.length > 0 && (
        <NativeSelect
          aria-label="Link a session"
          value=""
          onChange={(id) => {
            const t = targets.find((x) => x.id === id);
            if (t) void linkSession(task.id, { sessionId: t.id, title: t.name });
          }}
          options={[{ value: '', label: 'Link a session…', disabled: true }, ...targets.map((t) => ({ value: t.id, label: t.project ? `${t.name} · ${t.project}` : t.name }))]}
        />
      )}
    </div>
  );
}
