/**
 * AgendaLinkDialog — link a task to a session (Dec 2 2026), from the card's ⋯ menu. Offers the sessions on the
 * board that the task is not linked to yet, and (Dec 8 2026, desktop Full) other paired computers' shared sessions,
 * grouped by computer; Queue in session links its session by itself.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import Modal from '@/components/ui/Modal';
import Button from '@/components/ui/Button';
import NativeSelect from '@/components/ui/NativeSelect';
import { focusCard } from '@/lib/agendaCards';
import { hasLinkTargets, linkOptions, linkOptionValue, linkTargetFor, useAgendaLinkTargets } from '@/hooks/useAgendaLinkTargets';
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
  const [picked, setPicked] = useState(() => (targets.local.some((t) => t.id === lastId) ? linkOptionValue(lastId ?? '') : ''));
  const target = linkTargetFor(targets, picked);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => formRef.current?.querySelector<HTMLElement>('select')?.focus(), []);

  const refocus = () => requestAnimationFrame(() => focusCard(task.id));

  function submit(e: FormEvent): void {
    e.preventDefault();
    if (!target) return;
    void linkSession(task.id, target);
    useUiStore.getState().closeModal();
    refocus();
  }

  return (
    <Modal modalId={AGENDA_LINK_MODAL} title="Link session" panelClassName={styles.dialog} onClose={refocus}>
      <form ref={formRef} className={styles.form} onSubmit={submit}>
        <div className={styles.formBody}>
          {!hasLinkTargets(targets) ? <p className={styles.notice}>No other session is on the board.</p> : (
            <label className={styles.formField}>
              <span>Session</span>
              <NativeSelect
                className={styles.wide}
                value={target ? picked : ''}
                onChange={setPicked}
                options={[
                  ...(target ? [] : [{ value: '', label: 'Choose a session', disabled: true }]),
                  ...linkOptions(targets),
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
