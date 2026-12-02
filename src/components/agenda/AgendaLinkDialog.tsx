/**
 * AgendaLinkDialog — link a task to a session (Dec 2 2026), from the card's ⋯ menu. Offers the sessions on the
 * board that the task is not linked to yet; Queue in session links its session by itself.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import NativeSelect from '@/components/ui/NativeSelect';
import { focusCard } from '@/lib/agendaCards';
import { useAgendaLinkTargets } from '@/hooks/useAgendaLinkTargets';
import { useAgendaStore } from '@/stores/agendaStore';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

export const AGENDA_LINK_MODAL = 'agenda-link';

export default function AgendaLinkDialog({ task }: { task: AgendaTask }) {
  const targets = useAgendaLinkTargets(task);
  const lastId = useSessionStore((s) => s.lastSelectedSessionId);
  const linkSession = useAgendaStore((s) => s.linkSession);
  const [picked, setPicked] = useState(() => (targets.some((t) => t.id === lastId) ? lastId ?? '' : ''));
  const target = targets.find((t) => t.id === picked);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => formRef.current?.querySelector<HTMLElement>('select')?.focus(), []);

  const refocus = () => requestAnimationFrame(() => focusCard(task.id));

  function submit(e: FormEvent): void {
    e.preventDefault();
    if (!target) return;
    void linkSession(task.id, { sessionId: target.id, title: target.name });
    useUiStore.getState().closeModal();
    refocus();
  }

  return (
    <Modal modalId={AGENDA_LINK_MODAL} title="Link session" panelClassName={styles.dialog} onClose={refocus}>
      <form ref={formRef} className={styles.form} onSubmit={submit}>
        <div className={styles.formBody}>
          {targets.length === 0 ? <p className={styles.notice}>No other session is on the board.</p> : (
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
        </div>
        <div className={styles.formActions}>
          <Button variant="quiet" onClick={() => { useUiStore.getState().closeModal(); refocus(); }}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!target}>Link</Button>
        </div>
      </form>
    </Modal>
  );
}
