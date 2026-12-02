/**
 * AgendaSessionChips — the sessions a task is linked to (Dec 2 2026), as one wrapping row of chips. A live session's
 * chip opens its panel; an ended one's opens its History entry. Each chip has its own ✕ to unlink. `readOnly` (the
 * phone) draws names only: links are changed on the computer.
 *
 * A live session shows its name now; an ended one the name it had when linked (or last linked).
 */
import { useNavigate } from 'react-router';
import IconButton from '@/components/ui/IconButton';
import { historySessionUrl } from '@/lib/agendaSessionLinks';
import { openSessionPanel } from '@/lib/liveSession';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { useAgendaStore } from '@/stores/agendaStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { AgendaTask } from '@/types';
import styles from '@/styles/modules/Agenda.module.css';

function LinkIcon() {
  return (
    <svg className={styles.sessionIcon} viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

interface AgendaSessionChipsProps {
  task: AgendaTask;
  readOnly?: boolean;
}

export default function AgendaSessionChips({ task, readOnly = false }: AgendaSessionChipsProps) {
  const sessions = useSessionStore((s) => s.sessions);
  const unlinkSession = useAgendaStore((s) => s.unlinkSession);
  const navigate = useNavigate();
  if (!task.sessions || task.sessions.length === 0) return null;

  return (
    <ul className={styles.sessionLinks} aria-label="Linked sessions">
      {task.sessions.map((link) => {
        const live = sessions.get(link.sessionId);
        const ended = !live || live.status === 'ended';
        const name = live ? sessionDisplayTitle(live) || link.title : link.title;
        const label = ended ? `${name} (ended)` : name;
        if (readOnly) {
          return (
            <li key={link.sessionId} className={`${styles.sessionLink}${ended ? ` ${styles.sessionEnded}` : ''}`}>
              <span className={styles.sessionStatic}><LinkIcon /><span className={styles.sessionName}>{label}</span></span>
            </li>
          );
        }
        return (
          <li key={link.sessionId} className={`${styles.sessionLink}${ended ? ` ${styles.sessionEnded}` : ''}`}>
            <button
              type="button"
              className={styles.sessionOpen}
              title={ended ? `Open ${name} in History` : `Open ${name}`}
              onClick={() => (ended ? navigate(historySessionUrl(link.sessionId)) : openSessionPanel(link.sessionId))}
            >
              <LinkIcon />
              <span className={styles.sessionName}>{label}</span>
            </button>
            <IconButton size="sm" label="Unlink" ariaLabel={`Unlink ${name}`} className={styles.sessionRemove} onClick={() => void unlinkSession(task.id, link.sessionId)}>
              ✕
            </IconButton>
          </li>
        );
      })}
    </ul>
  );
}
