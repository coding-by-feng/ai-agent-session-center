/**
 * PhoneAgendaTaskSheet — one agenda task full screen on a phone (AASC-20; desktop features Dec 9 2026).
 *
 *   Move to  [Pending] [Working] [Reviewing] [Shipped]  ← the board's columns (Dec 29 2026), applied at once
 *   [★ Focus] [↑ Move up] [↓ Move down]      ← applied at once, like the desktop card's icons
 *   Title · Priority · Due · Tags · Details             ← saved with Save
 *   Links            github.com/…/career-ops ↗          ← the addresses in the title and details, tappable
 *   Sessions         (⌁ Exmouth Dev ✕) [＋ Link a session…]
 *   [≣ Queue in a session…]
 *   [Delete]                                  [Save]
 *
 * Move up / down step through the section the row sits in (Focus, or the Manual-sorted group), as the desktop's
 * drag does (lib/agendaOrder.orderForMove → agendaStore.moveTask). A phone sees only links to sessions shared with
 * it; unlinking sends that one link (agendaStore.unlinkSession), so links it can't see are kept. A live chip opens
 * the session; an ended one only says so. Link and Queue pick from live, shared sessions.
 */
import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { showToast } from '@/components/ui/ToastContainer';
import { useAgendaStore } from '@/stores/agendaStore';
import { useSessionStore } from '@/stores/sessionStore';
import { AGENDA_PRIORITY_OPTIONS, parseTags } from '@/lib/agendaTasks';
import { AGENDA_COLUMNS, COLUMN_LABELS, columnOf } from '@/lib/agendaColumns';
import { orderForMove, type AgendaOrderSection } from '@/lib/agendaOrder';
import { taskLinks } from '@/lib/agendaRowMeta';
import { appendPromptToQueue, canQueuePromptFor } from '@/lib/queueAppend';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { sessionHasChat, sessionPath } from '@/lib/chat/phoneRoutes';
import { detectCli } from '@/lib/cliDetect';
import { useOpenScreen } from '../app/listPane';
import BottomSheet, { ConfirmSheet } from '@/components/ui/BottomSheet';
import Button from '@/components/ui/Button';
import Field from '@/components/ui/Field';
import IconButton from '@/components/ui/IconButton';
import NativeSelect from '@/components/ui/NativeSelect';
import TextArea from '@/components/ui/TextArea';
import TextInput from '@/components/ui/TextInput';
import type { AgendaPriority, AgendaTask, Session } from '@/types';
import PhoneDateInput from './PhoneDateInput';
import { TaskFormatted, TaskRoomField, TaskSubtasks } from './PhoneAgendaTaskExtras';
import styles from '@/styles/modules/PhoneViews.module.css';
import own from '@/styles/modules/PhoneAgenda.module.css';

/** Where the row sits, for Move up / down: the tasks of its section as drawn. Null: the order isn't shown. */
export interface MoveContext {
  section: AgendaOrderSection;
  shown: readonly AgendaTask[];
}

interface Props {
  task?: AgendaTask;
  move?: MoveContext | null;
  onClose: () => void;
  /** Open another task in this sheet (its parent or a subtask). */
  onOpenTask?: (id: string) => void;
}

/** Dec 19 2026 (plan D4): the status worth a word on a linked session, as the desktop's chips say it. */
const LINK_STATUS_WORDS: Partial<Record<Session['status'], string>> = {
  prompting: 'working',
  working: 'working',
  approval: 'needs approval',
  input: 'needs answer',
};

/** Live sessions a phone may queue into or link, newest work first. */
function liveTargets(sessions: Iterable<Session>): Session[] {
  return [...sessions]
    .filter((s) => canQueuePromptFor(s))
    .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0));
}

export default function PhoneAgendaTaskSheet({ task, move, onClose, onOpenTask }: Props) {
  const createTask = useAgendaStore((s) => s.createTask);
  const updateTask = useAgendaStore((s) => s.updateTask);
  const deleteTask = useAgendaStore((s) => s.deleteTask);
  const [title, setTitle] = useState(task?.title ?? '');
  const [priority, setPriority] = useState<AgendaPriority>(task?.priority ?? 'medium');
  const [dueDate, setDueDate] = useState(task?.dueDate ?? '');
  const [tags, setTags] = useState(task?.tags.join(', ') ?? '');
  const [details, setDetails] = useState(task?.description ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [picker, setPicker] = useState<'link' | 'queue' | null>(null);
  const cancelDelete = useCallback(() => setConfirmDelete(false), []);
  const closePicker = useCallback(() => setPicker(null), []);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    if (task && !useAgendaStore.getState().tasks.has(task.id)) {
      showToast('This task was deleted on another device. Your text is still here to copy.', 'error', 6000);
      return;
    }
    if (task) {
      void updateTask(task.id, {
        title: trimmed,
        priority,
        tags: parseTags(tags),
        description: details.trim(),
        // An emptied date is cleared (null), an untouched empty one left alone.
        dueDate: dueDate || (task.dueDate ? null : undefined),
      });
    } else {
      void createTask({
        title: trimmed,
        priority,
        tags: parseTags(tags),
        dueDate: dueDate || undefined,
        description: details.trim() || undefined,
      });
    }
    onClose();
  };

  return (
    <>
      <BottomSheet open onClose={onClose} title={task ? 'Task' : 'New task'} fullHeight className={styles.dress}>
        <form className={styles.detail} onSubmit={save} aria-label={task ? `Edit "${task.title}"` : 'Add a task'}>
          <div className={`${styles.detailScroll} ${styles.form}`}>
            {task && <TaskColumn task={task} />}
            {task && !task.completed && <TaskActions task={task} move={move ?? null} />}
            <Field label="Title" className={styles.sheetField}>
              <TextInput value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={500} enterKeyHint="done" />
            </Field>
            <div className={styles.sheetPair}>
              <Field label="Priority" className={styles.sheetField}>
                <NativeSelect value={priority} onChange={setPriority} options={AGENDA_PRIORITY_OPTIONS} />
              </Field>
              <Field label="Due" className={styles.sheetField}>
                <PhoneDateInput value={dueDate} onChange={setDueDate} emptyLabel="No date" />
              </Field>
            </div>
            <Field label="Tags, comma-separated" className={styles.sheetField}>
              <TextInput value={tags} onChange={(e) => setTags(e.target.value)} placeholder="work, home" />
            </Field>
            {task && <TaskRoomField task={task} />}
            <Field label="Details" className={styles.sheetField}>
              <TextArea value={details} onChange={(e) => setDetails(e.target.value)} rows={4} maxLength={5000} />
            </Field>
            {task && <TaskFormatted task={task} />}
            {task && <TaskLinks task={task} />}
            {task && onOpenTask && <TaskSubtasks task={task} onOpenTask={onOpenTask} />}
            {task && <TaskSessions task={task} onLink={() => setPicker('link')} />}
            {task && !task.completed && (
              <div className={own.sheetButtons}>
                <Button onClick={() => setPicker('queue')}>Queue in a session…</Button>
              </div>
            )}
          </div>
          <div className={styles.detailActions}>
            {task
              ? <Button variant="danger" onClick={() => setConfirmDelete(true)}>Delete</Button>
              : <Button variant="quiet" onClick={onClose}>Cancel</Button>}
            <Button type="submit" variant="primary" disabled={!title.trim()}>{task ? 'Save' : 'Add task'}</Button>
          </div>
        </form>
      </BottomSheet>
      {task && picker === 'link' && <LinkPicker task={task} onClose={closePicker} />}
      {task && picker === 'queue' && <QueuePicker task={task} onClose={closePicker} onQueued={onClose} />}
      {task && (
        <ConfirmSheet
          open={confirmDelete}
          title="Delete this task?"
          message={`"${task.title}" is removed from your agenda. This cannot be undone.`}
          confirmLabel="Delete"
          danger
          onConfirm={() => { void deleteTask(task.id, { immediate: true }); setConfirmDelete(false); onClose(); }}
          onCancel={cancelDelete}
        />
      )}
    </>
  );
}

/** Move to: the board's four columns, the task's own pressed; under it, what a session said about the step. */
function TaskColumn({ task }: { task: AgendaTask }) {
  const setColumn = useAgendaStore((s) => s.setColumn);
  const at = columnOf(task);
  return (
    <section className={own.block} aria-label="Move to">
      <h3 className={own.blockLabel}>Move to</h3>
      <div className={own.columnButtons} role="group" aria-label="Column">
        {AGENDA_COLUMNS.map((c) => (
          <Button key={c} pressed={at === c} onClick={() => void setColumn(task.id, c)}>{COLUMN_LABELS[c]}</Button>
        ))}
      </div>
      {task.statusNote && <p className={own.stepNote}>{at === 'reviewing' ? `Check: ${task.statusNote}` : `⚠ Needs you: ${task.statusNote}`}</p>}
    </section>
  );
}

/** ★ Focus, ↑ / ↓: applied at once, as on the desktop card. */
function TaskActions({ task, move }: { task: AgendaTask; move: MoveContext | null }) {
  const setFocused = useAgendaStore((s) => s.setFocused);
  const setSuperfocus = useAgendaStore((s) => s.setSuperfocus);
  const superfocused = !!task.superfocusedAt;
  const moveTask = useAgendaStore((s) => s.moveTask);
  const focused = !!task.focusedAt;
  const at = move ? move.shown.findIndex((t) => t.id === task.id) : -1;
  const step = (delta: -1 | 1) => {
    if (!move) return;
    const order = orderForMove(move.shown, task.id, at + delta, move.section);
    if (order !== null) void moveTask(task.id, order);
  };
  return (
    <div className={own.actions} role="group" aria-label="Task actions">
      <Button pressed={focused} onClick={() => void setFocused(task.id, !focused)}>{focused ? '★ In Focus' : '☆ Focus'}</Button>
      {/* Superfocus (Dec 15 2026): the one task now. */}
      <Button pressed={superfocused} onClick={() => void setSuperfocus(task.id, !superfocused)}>{superfocused ? '◉ Back to Focus' : '◉ Superfocus'}</Button>
      {move && at > 0 && <Button onClick={() => step(-1)}>↑ Move up</Button>}
      {move && at >= 0 && at < move.shown.length - 1 && <Button onClick={() => step(1)}>↓ Move down</Button>}
    </div>
  );
}

function TaskLinks({ task }: { task: AgendaTask }) {
  const links = taskLinks(task);
  if (links.length === 0) return null;
  return (
    <section className={own.block} aria-label="Links">
      <h3 className={own.blockLabel}>Links</h3>
      <ul className={own.links}>
        {links.map((l) => (
          <li key={l.href}>
            <a className={own.link} href={l.href} target="_blank" rel="noopener noreferrer">{l.text} ↗</a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TaskSessions({ task, onLink }: { task: AgendaTask; onLink: () => void }) {
  const sessions = useSessionStore((s) => s.sessions);
  const unlinkSession = useAgendaStore((s) => s.unlinkSession);
  const open = useOpenScreen();
  const links = (task.sessions ?? []).filter((l) => !l.computerId);
  return (
    <section className={own.block} aria-label="Sessions">
      <h3 className={own.blockLabel}>Sessions</h3>
      {links.length > 0 && (
        <ul className={own.chips} aria-label="Linked sessions">
          {links.map((link) => {
            const live = sessions.get(link.sessionId);
            const ended = !live || live.status === 'ended';
            const name = live ? sessionDisplayTitle(live) || link.title : link.title;
            const word = !ended && live ? LINK_STATUS_WORDS[live.status] : undefined;
            return (
              <li key={link.sessionId} className={own.chip} data-ended={ended || undefined}>
                <button
                  type="button"
                  className={own.chipOpen}
                  aria-disabled={ended || undefined}
                  onClick={() => { if (!ended && live) open(sessionPath(link.sessionId, sessionHasChat(detectCli(live)) ? 'chat' : 'terminal')); }}
                >
                  ⌁ {ended ? `${name} (ended)` : name}
                  {word && <span className={own.linkStatus} data-attention={live?.status === 'approval' || live?.status === 'input' || undefined}>{` · ${word}`}</span>}
                </button>
                <IconButton label="Unlink" ariaLabel={`Unlink ${name}`} tooltip={false} className={own.unlink} onClick={() => void unlinkSession(task.id, link.sessionId)}>✕</IconButton>
              </li>
            );
          })}
        </ul>
      )}
      {!task.completed && <Button className={`${styles.alignStart} ${own.tall}`} onClick={onLink}>＋ Link a session…</Button>}
    </section>
  );
}

function LinkPicker({ task, onClose }: { task: AgendaTask; onClose: () => void }) {
  const sessions = useSessionStore((s) => s.sessions);
  const linkSession = useAgendaStore((s) => s.linkSession);
  const linked = useMemo(() => new Set((task.sessions ?? []).map((l) => l.sessionId)), [task.sessions]);
  const targets = useMemo(() => liveTargets(sessions.values()).filter((s) => !linked.has(s.sessionId)), [sessions, linked]);
  return (
    <BottomSheet open onClose={onClose} title="Link a session" className={styles.dress}>
      {targets.length === 0
        ? <p className={own.notice}>No other session is running here. Start one, or share one from your Mac.</p>
        : (
          <ul className={own.pickList}>
            {targets.map((s) => (
              <li key={s.sessionId}>
                <button
                  type="button"
                  className={own.pick}
                  onClick={() => { void linkSession(task.id, { sessionId: s.sessionId, title: sessionDisplayTitle(s) || s.sessionId }); onClose(); }}
                >
                  <span className={own.pickName}>{sessionDisplayTitle(s) || s.sessionId}</span>
                  {s.projectName && <span className={own.pickMeta}>{s.projectName}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
    </BottomSheet>
  );
}

/** The desktop's Queue in session: an editable prompt to the end of a live session's queue, and a link to it. */
function QueuePicker({ task, onClose, onQueued }: { task: AgendaTask; onClose: () => void; onQueued: () => void }) {
  const sessions = useSessionStore((s) => s.sessions);
  const linkSession = useAgendaStore((s) => s.linkSession);
  const targets = useMemo(() => liveTargets(sessions.values()), [sessions]);
  const [picked, setPicked] = useState('');
  const [text, setText] = useState(() => [task.title, task.description].filter(Boolean).join('\n\n'));
  const target = targets.find((s) => s.sessionId === picked);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!target || !text.trim()) return;
    const name = sessionDisplayTitle(target) || target.sessionId;
    appendPromptToQueue(target.sessionId, text.trim());
    void linkSession(task.id, { sessionId: target.sessionId, title: name });
    showToast(`Queued in ${name}`, 'success');
    onClose();
    onQueued();
  };

  return (
    <BottomSheet open onClose={onClose} title="Queue in a session" fullHeight className={styles.dress}>
      <form className={styles.detail} onSubmit={submit} aria-label="Queue this task in a session">
        <div className={`${styles.detailScroll} ${styles.form}`}>
          {targets.length === 0 ? <p className={own.notice}>No session is running here. Start one, then queue this task.</p> : (
            <Field label="Session" className={styles.sheetField}>
              <NativeSelect
                value={picked}
                onChange={setPicked}
                options={[
                  ...(target ? [] : [{ value: '', label: 'Choose a session', disabled: true }]),
                  ...targets.map((s) => ({ value: s.sessionId, label: s.projectName ? `${sessionDisplayTitle(s) || s.sessionId} · ${s.projectName}` : sessionDisplayTitle(s) || s.sessionId })),
                ]}
              />
            </Field>
          )}
          <Field label="Prompt" className={styles.sheetField}>
            <TextArea rows={8} value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
        </div>
        <div className={styles.detailActions}>
          <Button variant="quiet" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!target || !text.trim()}>Add to queue</Button>
        </div>
      </form>
    </BottomSheet>
  );
}
