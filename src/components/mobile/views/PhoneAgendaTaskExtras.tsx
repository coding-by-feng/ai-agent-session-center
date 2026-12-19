/**
 * The phone task sheet's desktop parity parts (plan D4–D6, Dec 19 2026):
 *
 *   Room           [ Mobile › Phone        ▾ ]      ← filed under a room or sub-room (agendaRooms), Ungrouped = none
 *   Part of        Release v2.10.117 ›              ← its parent task, tap to open it
 *   Subtasks · 2/5 [☐] Write notes  [☑] Build …     ← its children, done at a tap; "＋ Subtask" adds one under it
 *   Formatted      **bold**, lists, links, images   ← the details as the desktop shows them, read-only
 *   Attachments    [▣ name ✕] [＋ Add file]          ← open, remove or add a file (plan D10, the phone's upload budget)
 *
 * Every change goes through agendaStore, the desktop's own path (room and parent are not edits of the task).
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useAgendaStore } from '@/stores/agendaStore';
import { useRoomStore } from '@/stores/roomStore';
import { useAgendaMediaStore } from '@/stores/agendaMediaStore';
import { agendaRoomOptions, agendaRoomRef, resolveAgendaRoom } from '@/lib/agendaRooms';
import { childrenIndex, subtreeProgress } from '@/lib/agendaTree';
import { shortTitle } from '@/lib/agendaRowMeta';
import { AttachmentThumb } from '@/components/agenda/AgendaDetailsField';
import { showToast } from '@/components/ui/ToastContainer';
import IconButton from '@/components/ui/IconButton';
import { formatBytes } from '@/lib/agendaMarkdown';
import type { AgendaMediaItem } from '@/stores/agendaMediaStore';
import Button from '@/components/ui/Button';
import Field from '@/components/ui/Field';
import NativeSelect from '@/components/ui/NativeSelect';
import TextInput from '@/components/ui/TextInput';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/PhoneViews.module.css';
import own from '@/styles/modules/PhoneAgenda.module.css';

const NoteMarkdown = lazy(() => import('@/components/session/NoteMarkdown'));
const UNGROUPED = '';

/** The room it is filed under, picked from this Mac's rooms and sub-rooms. */
export function TaskRoomField({ task }: { task: AgendaTask }) {
  const rooms = useRoomStore((s) => s.rooms);
  const updateTask = useAgendaStore((s) => s.updateTask);
  const current = resolveAgendaRoom(rooms, task.room)?.id ?? UNGROUPED;
  const options = useMemo(() => [{ value: UNGROUPED, label: 'Ungrouped' }, ...agendaRoomOptions(rooms)], [rooms]);
  if (options.length < 2 && current === UNGROUPED) return null;
  return (
    <Field label="Room" className={styles.sheetField}>
      <NativeSelect
        value={current}
        options={options}
        onChange={(next) => void updateTask(task.id, { room: next === UNGROUPED ? null : agendaRoomRef(rooms, next) })}
      />
    </Field>
  );
}

/** Its parent, its children with done boxes, and "＋ Subtask". */
export function TaskSubtasks({ task, onOpenTask }: { task: AgendaTask; onOpenTask: (id: string) => void }) {
  const tasks = useAgendaStore((s) => s.tasks);
  const toggleTask = useAgendaStore((s) => s.toggleTask);
  const createTask = useAgendaStore((s) => s.createTask);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const index = useMemo(() => childrenIndex(tasks.values()), [tasks]);
  const children = index.get(task.id) ?? [];
  const progress = subtreeProgress(index, tasks, task.id);
  const parent = task.parentId ? tasks.get(task.parentId) : undefined;

  const add = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const trimmed = title.trim();
    if (!trimmed) return;
    void createTask({ title: trimmed, priority: task.priority, tags: [], parentId: task.id, ...(task.room ? { room: task.room } : {}) });
    setTitle('');
    setAdding(false);
  };

  return (
    <>
      {parent && (
        <section className={own.block} aria-label="Part of">
          <h3 className={own.blockLabel}>Part of</h3>
          <Button className={`${styles.alignStart} ${own.tall}`} onClick={() => onOpenTask(parent.id)}>{`${shortTitle(parent.title)} ›`}</Button>
        </section>
      )}
      <section className={own.block} aria-label="Subtasks">
        <h3 className={own.blockLabel}>{progress.total > 0 ? `Subtasks · ${progress.done}/${progress.total}` : 'Subtasks'}</h3>
        {children.length > 0 && (
          <ul className={own.subtasks} aria-label="Subtasks">
            {children.map((c) => (
              <li key={c.id} className={own.subtask}>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={c.completed}
                    onChange={() => void toggleTask(c.id)}
                    aria-label={`Mark "${shortTitle(c.title)}" as ${c.completed ? 'not done' : 'done'}`}
                  />
                </label>
                <button type="button" className={own.subtaskOpen} onClick={() => onOpenTask(c.id)}>
                  <span className={c.completed ? styles.done : undefined}>{shortTitle(c.title)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {adding ? (
          // A sibling form would submit the sheet's own form: this one is its own element, outside it in the DOM order.
          <div className={own.subtaskAdd} role="group" aria-label="New subtask">
            <TextInput
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') add(e as unknown as FormEvent); }}
              placeholder="Subtask title"
              aria-label="Subtask title"
              maxLength={500}
              autoFocus
              enterKeyHint="done"
            />
            <Button variant="primary" className={own.tall} onClick={(e) => add(e as unknown as FormEvent)} disabled={!title.trim()}>Add</Button>
            <Button variant="quiet" className={own.tall} onClick={() => { setAdding(false); setTitle(''); }}>Cancel</Button>
          </div>
        ) : (
          !task.completed && <Button className={`${styles.alignStart} ${own.tall}`} onClick={() => setAdding(true)}>＋ Subtask</Button>
        )}
      </section>
    </>
  );
}

/** The details formatted as the desktop shows them (read-only), and its attachments. */
export function TaskFormatted({ task }: { task: AgendaTask }) {
  const loaded = useAgendaMediaStore((s) => s.loaded);
  const load = useAgendaMediaStore((s) => s.load);
  useEffect(() => { if (!loaded) void load(); }, [loaded, load]);
  const text = task.description?.trim() ?? '';
  return (
    <>
      {text && (
        <section className={own.block} aria-label="Formatted">
          <h3 className={own.blockLabel}>Formatted</h3>
          <div className={own.formatted}>
            <Suspense fallback={<p className={own.notice}>{text}</p>}>
              <NoteMarkdown text={text} />
            </Suspense>
          </div>
        </section>
      )}
      <TaskAttachments task={task} />
    </>
  );
}

const NO_MEDIA: readonly AgendaMediaItem[] = [];

/** Its files: tap one to open it, ✕ removes it, "＋ Add file" uploads (25 MB each, the desktop's limit). */
function TaskAttachments({ task }: { task: AgendaTask }) {
  const items = useAgendaMediaStore((s) => s.byTask.get(task.id) ?? NO_MEDIA);
  const upload = useAgendaMediaStore((s) => s.upload);
  const remove = useAgendaMediaStore((s) => s.remove);
  const [busy, setBusy] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);

  const add = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    for (const file of files) {
      setBusy((n) => n + 1);
      const result = await upload(task.id, file);
      setBusy((n) => n - 1);
      if (!result.ok) showToast(result.error, 'error');
    }
  };
  const drop = async (item: AgendaMediaItem) => {
    if (!(await remove(item.id))) showToast(`${item.name} was not removed.`, 'error');
  };

  return (
    <section className={own.block} aria-label="Attachments">
      <h3 className={own.blockLabel}>{items.length > 0 ? `Attachments · ${items.length}` : 'Attachments'}</h3>
      {items.length > 0 && (
        <ul className={own.attachments} aria-label="Attachments">
          {items.map((item) => (
            <li key={item.id} className={own.attachment}>
              <a className={own.attachmentOpen} href={item.url} target="_blank" rel="noreferrer">
                <AttachmentThumb item={item} />
                <span className={own.attachmentName}>{item.name}</span>
                <span className={own.attachmentSize}>{formatBytes(item.bytes)}</span>
              </a>
              <IconButton label="Remove" ariaLabel={`Remove ${item.name}`} tooltip={false} className={own.unlink} onClick={() => void drop(item)}>✕</IconButton>
            </li>
          ))}
        </ul>
      )}
      {!task.completed && (
        <>
          <input ref={input} type="file" multiple hidden onChange={(e) => void add(e)} data-testid="agenda-attach-input" />
          <Button className={`${styles.alignStart} ${own.tall}`} disabled={busy > 0} onClick={() => input.current?.click()}>
            {busy > 0 ? 'Uploading…' : '＋ Add file'}
          </Button>
        </>
      )}
    </section>
  );
}
