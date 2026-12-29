/**
 * AgendaStepLine — the one line about a started task's step (Dec 29 2026, lib/agendaColumns `agendaStep`):
 * "Needs you: which plan?", "Working · 12m", "18 d, no session on it", "Check: try the drag". Its words come from a
 * session or the person, so they are drawn as plain text.
 */
import { agendaStep, linkedStatus } from '@/lib/agendaColumns';
import { connectionPath } from '@/lib/chat/sessionsModel';
import { useSessionStore } from '@/stores/sessionStore';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

const TONE = { live: styles.stepLive, attention: styles.stepAttention, check: styles.stepCheck, muted: styles.stepMuted };

export default function AgendaStepLine({ task, now }: { task: AgendaTask; now: Date }) {
  const liveStatus = useSessionStore((s) => linkedStatus(task, (id) => s.sessions.get(id)?.status));
  // Another device is told only of shared sessions, so it can't know that none is on the task.
  const step = agendaStep(task, now, { liveStatus, seesAll: connectionPath(window.location.hostname) === 'this-mac' });
  if (!step) return null;
  return (
    <div className={`${styles.step} ${TONE[step.tone]}`} data-step={step.tone} title={step.text}>
      {step.tone === 'attention' && <span aria-hidden="true">⚠</span>}
      {step.tone === 'live' && <span className={styles.stepDot} aria-hidden="true" />}
      <span className={styles.stepText}>{step.text}</span>
    </div>
  );
}
