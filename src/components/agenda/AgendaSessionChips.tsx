/**
 * AgendaSessionChips — the sessions a task is linked to (Dec 2 2026), as one wrapping row of chips. A live session's
 * chip opens its panel; an ended one's opens its History entry. Each chip has its own ✕ to unlink. `readOnly` (the
 * phone) draws names only: links are changed on the computer.
 *
 * A live session shows its name now; an ended one the name it had when linked (or last linked).
 *
 * Another paired computer's session (Dec 8 2026, `link.computerId`) is named with its computer, and opens in this
 * window's panel (showRemoteSession) while that computer's last check lists it; otherwise it reads
 * "(not reachable)", muted, and opens nothing.
 */
import { useNavigate } from 'react-router';
import IconButton from '@/components/ui/IconButton';
import { historySessionUrl } from '@/lib/agendaSessionLinks';
import { useClock } from '@/lib/chat/clock';
import { openSessionPanel } from '@/lib/liveSession';
import { remoteLinkedSession } from '@/hooks/useAgendaLinkTargets';
import { showRemoteSession } from '@/components/session/showRemoteSession';
import { useRemoteChecksStore } from '@/stores/remoteChecksStore';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { useAgendaStore } from '@/stores/agendaStore';
import { useSessionStore } from '@/stores/sessionStore';
import type { AgendaTask } from '@/types';
import type { AgendaSessionLink } from '@/types/agenda';
import type { SessionStatus } from '@/types/session';
import styles from '@/styles/modules/Agenda.module.css';

function LinkIcon() {
  return (
    <svg className={styles.sessionIcon} viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Dec 18 2026: the status worth a word on a chip; idle and done sessions stay plain. */
const STATUS_WORDS: Partial<Record<SessionStatus, string>> = {
  prompting: 'working',
  working: 'working',
  approval: 'needs approval',
  input: 'needs answer',
};

function StatusWord({ status }: { status: SessionStatus | undefined }) {
  const word = status ? STATUS_WORDS[status] : undefined;
  if (!word) return null;
  const attention = status === 'approval' || status === 'input';
  return <span data-session-status={status} className={`${styles.sessionStatus}${attention ? ` ${styles.sessionStatusAttention}` : ''}`}>{word}</span>;
}

interface AgendaSessionChipsProps {
  task: AgendaTask;
  readOnly?: boolean;
  /** The board's card: names only to open, no ✕ (Edit unlinks), and no status word (AgendaStepLine says it). */
  compact?: boolean;
}

export default function AgendaSessionChips({ task, readOnly = false, compact = false }: AgendaSessionChipsProps) {
  const sessions = useSessionStore((s) => s.sessions);
  const unlinkSession = useAgendaStore((s) => s.unlinkSession);
  const computers = useRemoteChecksStore((s) => s.computers);
  const checks = useRemoteChecksStore((s) => s.checks);
  const now = useClock();
  const navigate = useNavigate();
  if (!task.sessions || task.sessions.length === 0) return null;

  const remoteChip = (link: AgendaSessionLink & { computerId: string }) => {
    const there = remoteLinkedSession(computers, checks, now, link.computerId, link.sessionId);
    const computerName = there?.computerName ?? link.computer ?? 'another computer';
    const name = there?.title || link.title;
    const label = there ? `${name} · ${computerName}` : `${name} · ${computerName} (not reachable)`;
    const key = `${link.computerId}:${link.sessionId}`;
    if (readOnly) {
      return (
        <li key={key} className={`${styles.sessionLink}${there ? '' : ` ${styles.sessionEnded}`}`}>
          <span className={styles.sessionStatic}><LinkIcon /><span className={styles.sessionName}>{label}</span></span>
        </li>
      );
    }
    return (
      <li key={key} className={`${styles.sessionLink}${there ? '' : ` ${styles.sessionEnded}`}`}>
        <button
          type="button"
          className={styles.sessionOpen}
          title={there ? `Open ${name} on ${computerName}` : `${computerName} isn't reachable from here right now`}
          aria-disabled={there ? undefined : true}
          onClick={() => { if (there) showRemoteSession(link.computerId, computerName, link.sessionId); }}
        >
          <LinkIcon />
          <span className={styles.sessionName}>{label}</span>
        </button>
        {!compact && (
          <IconButton size="sm" label="Unlink" ariaLabel={`Unlink ${name}`} className={styles.sessionRemove} onClick={() => void unlinkSession(task.id, link.sessionId, link.computerId)}>
            ✕
          </IconButton>
        )}
      </li>
    );
  };

  return (
    <ul className={styles.sessionLinks} aria-label="Linked sessions">
      {task.sessions.map((link) => {
        if (link.computerId) return remoteChip({ ...link, computerId: link.computerId });
        const live = sessions.get(link.sessionId);
        const ended = !live || live.status === 'ended';
        const name = live ? sessionDisplayTitle(live) || link.title : link.title;
        const label = ended ? `${name} (ended)` : name;
        if (readOnly) {
          return (
            <li key={link.sessionId} className={`${styles.sessionLink}${ended ? ` ${styles.sessionEnded}` : ''}`}>
              <span className={styles.sessionStatic}><LinkIcon /><span className={styles.sessionName}>{label}</span></span>
              {!ended && <StatusWord status={live?.status} />}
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
            {!compact && !ended && <StatusWord status={live?.status} />}
            {!compact && (
              <IconButton size="sm" label="Unlink" ariaLabel={`Unlink ${name}`} className={styles.sessionRemove} onClick={() => void unlinkSession(task.id, link.sessionId)}>
                ✕
              </IconButton>
            )}
          </li>
        );
      })}
    </ul>
  );
}
