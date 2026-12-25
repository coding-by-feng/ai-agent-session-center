/**
 * RemotePromptPeek — what hovering another computer's card shows (Dec 25 2026), in SessionPromptPeek's dress: where it
 * runs and its state, its remark, and the last prompt typed there. That computer tells only the newest prompt, and it
 * is asked for when the hover opens, never by the list.
 */
import { useEffect, useState } from 'react';
import { loadComputerSession } from '@/lib/computersApi';
import { promptAge } from '@/lib/promptPeek';
import { displayStatus, statusLabel } from '@/lib/sessionStatusStyle';
import type { Session } from '@/types';
import styles from '@/styles/modules/SessionPromptPeek.module.css';

type Prompt = { text: string; at: number } | null;

export default function RemotePromptPeek({ computerId, computerName, session, readable }: {
  computerId: string;
  computerName: string;
  session: Session;
  /** That computer answers this window's reads (its level and a safe connection). */
  readable: boolean;
}) {
  const [now] = useState(() => Date.now());
  const [prompt, setPrompt] = useState<Prompt | 'loading' | 'failed'>(readable ? 'loading' : null);
  const { sessionId } = session;
  useEffect(() => {
    if (!readable) return undefined;
    let alive = true;
    loadComputerSession(computerId, sessionId)
      .then((detail) => { if (alive) setPrompt(detail.lastPrompt); })
      .catch(() => { if (alive) setPrompt('failed'); });
    return () => { alive = false; };
  }, [readable, computerId, sessionId]);

  const meta = [computerName, session.projectName, statusLabel(displayStatus(session))].filter(Boolean).join(' · ');
  return (
    <div className={styles.peek}>
      <p className={styles.meta}>{meta}</p>
      {session.remark && <p className={styles.remark}>{session.remark}</p>}
      {readable && (typeof prompt === 'string' || prompt === null ? (
        <p className={styles.empty}>
          {prompt === 'loading' ? 'Reading its last prompt…' : prompt === 'failed' ? `${computerName} didn’t answer.` : 'No prompts typed yet.'}
        </p>
      ) : (
        <ol className={styles.list} aria-label="Last prompt">
          <li className={styles.item}>
            <span className={styles.age}>{promptAge(prompt.at, now)}</span>
            <span className={styles.text}>{prompt.text}</span>
          </li>
        </ol>
      ))}
    </div>
  );
}
