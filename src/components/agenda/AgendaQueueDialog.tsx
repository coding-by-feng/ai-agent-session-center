/**
 * AgendaQueueDialog — put a task at the end of a session's prompt queue, as an
 * editable prompt. The task stays open: queueing it is not finishing it.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import NativeSelect from '@/components/ui/NativeSelect';
import TextArea from '@/components/ui/TextArea';
import { showToast } from '@/components/ui/ToastContainer';
import { focusCard } from '@/lib/agendaCards';
import { openSessionPanel } from '@/lib/liveSession';
import { appendPromptToQueue, canQueuePromptFor } from '@/lib/queueAppend';
import { queueMoveTargets } from '@/lib/queueMoveTargets';
import { useAgendaStore } from '@/stores/agendaStore';
import { useAgendaViewStore } from '@/stores/agendaViewStore';
import { DEFAULT_AUTOMATION, useQueueStore } from '@/stores/queueStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

export const AGENDA_QUEUE_MODAL = 'agenda-queue';

export default function AgendaQueueDialog({ task }: { task: AgendaTask }) {
  const sessions = useSessionStore((s) => s.sessions);
  const lastId = useSessionStore((s) => s.lastSelectedSessionId);
  const targets = useMemo(() => queueMoveTargets(sessions.values(), '').filter((t) => canQueuePromptFor(sessions.get(t.id))), [sessions]);
  const [picked, setPicked] = useState(() => (targets.some((t) => t.id === lastId) ? lastId ?? '' : ''));
  const key = `queue:${task.id}`;
  const original = [task.title, task.description].filter(Boolean).join('\n\n');
  // Closing keeps a rewritten prompt for next time; Cancel and Add to queue let it go.
  const [text, setText] = useState(() => (useAgendaViewStore.getState().drafts.get(key) as string | undefined) ?? original);
  const dropDraft = useAgendaViewStore((s) => s.dropDraft);
  const saveDraft = useAgendaViewStore((s) => s.saveDraft);
  // A session that ended while the dialog was open is no longer offered.
  const target = targets.find((t) => t.id === picked);
  const automation = useQueueStore((s) => (target ? s.automation.get(target.id) : undefined)) ?? DEFAULT_AUTOMATION;
  const sends = automation.autoSend && !automation.paused;

  const formRef = useRef<HTMLFormElement>(null);
  // After Modal's own first focus, which is its corner button: the session if there is one to choose.
  useEffect(() => formRef.current?.querySelector<HTMLElement>('select, textarea')?.focus(), []);

  const refocus = () => requestAnimationFrame(() => focusCard(task.id));

  function submit(e: FormEvent): void {
    e.preventDefault();
    if (!target || !text.trim()) return;
    appendPromptToQueue(target.id, text.trim());
    // Queueing hands the task to that session: link it, so the card says where it went (Dec 2 2026).
    void useAgendaStore.getState().linkSession(task.id, { sessionId: target.id, title: target.name });
    dropDraft(key);
    useUiStore.getState().closeModal();
    showToast(`Queued in ${target.name}`, 'success', 6000, { label: 'Open', onClick: () => openSessionPanel(target.id) });
    refocus();
  }

  return (
    <Modal modalId={AGENDA_QUEUE_MODAL} title="Queue in session" panelClassName={styles.dialog} onClose={refocus}>
      <form ref={formRef} className={styles.form} onSubmit={submit}>
        <div className={styles.formBody}>
          {targets.length === 0 ? <p className={styles.notice}>No session is running. Start one, then queue this task.</p> : (
            <label className={styles.formField}>
              <span>Session</span>
              <NativeSelect
                className={styles.wide}
                value={target?.id ?? ''}
                onChange={setPicked}
                options={[
                  ...(target ? [] : [{ value: '', label: 'Choose a session', disabled: true }]),
                  ...targets.map((t) => ({ value: t.id, label: t.project ? `${t.name} · ${t.project}` : t.name })),
                ]}
              />
            </label>
          )}
          <label className={styles.formField}>
            <span>Prompt</span>
            <TextArea rows={8} value={text} onChange={(e) => { setText(e.target.value); saveDraft(key, e.target.value); }} />
          </label>
          {target && (
            <p className={styles.created}>
              {sends ? 'Sends automatically when the session is free.' : 'Waits in the queue: this session does not send automatically.'}
            </p>
          )}
        </div>
        <div className={styles.formActions}>
          <Button variant="quiet" onClick={() => { dropDraft(key); useUiStore.getState().closeModal(); refocus(); }}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!target || !text.trim()}>Add to queue</Button>
        </div>
      </form>
    </Modal>
  );
}
