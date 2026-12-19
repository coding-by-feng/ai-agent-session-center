/**
 * RemoteSessionTabs — another computer's session in this window's panel, beyond its terminal (plan Part B, Dec 19
 * 2026), read and changed through that computer's Peer Control as a person here:
 *
 *   [Terminal] [Conversation] [Queue 3]
 *   ┌ Allow Bash(npm test)? ─────────────────────┐   the open dialog, answered by its id (act)
 *   │ [Yes] [Yes, always] [No]                   │
 *   └────────────────────────────────────────────┘
 *
 * Conversation shows the last prompt and answer; Queue lists its prompts with pause, remove and add (act). What that
 * computer's level for people doesn't allow isn't drawn. A dialog with several questions is answered there (⧉).
 */
import { useCallback, useEffect, useState } from 'react';
import Button from '@/components/ui/Button';
import TextArea from '@/components/ui/TextArea';
import {
  levelAllows, loadComputerSession,
  type ComputerLevel, type ComputerQueueItem, type ComputerRequest,
} from '@/lib/computersApi';
import { runRemoteAct } from './runRemoteAct';
import styles from '@/styles/modules/RemoteSessionPanel.module.css';

export type RemoteTab = 'terminal' | 'conversation' | 'queue' | 'files';

const DETAIL_POLL_MS = 5_000;

interface Detail {
  lastPrompt: { text: string; at: number } | null;
  lastAnswer: { text: string; at: number } | null;
  queue: ComputerQueueItem[];
}

/** The session's detail while a tab that shows it is open. */
function useDetail(computerId: string, sessionId: string, active: boolean): [Detail | null, () => void] {
  const [detail, setDetail] = useState<{ key: string; value: Detail } | null>(null);
  const key = `${computerId}:${sessionId}`;
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const read = () => {
      loadComputerSession(computerId, sessionId)
        .then((s) => {
          const raw = s as unknown as { lastPrompt?: Detail['lastPrompt']; lastAnswer?: Detail['lastAnswer'] };
          if (live) setDetail({ key, value: { lastPrompt: raw.lastPrompt ?? null, lastAnswer: raw.lastAnswer ?? null, queue: s.queue } });
        })
        .catch(() => { /* the panel's notice and the strip already say when that computer is out of reach */ });
    };
    read();
    const timer = setInterval(read, DETAIL_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [computerId, sessionId, key, active, tick]);
  return [detail?.key === key ? detail.value : null, reload];
}

export function RemoteTabBar({ tab, onTab, queueCount, files = false }: {
  tab: RemoteTab; onTab: (t: RemoteTab) => void; queueCount: number;
  /** A team computer whose grant lets this member read the session's files (plan Part E). */
  files?: boolean;
}) {
  const item = (id: RemoteTab, label: string) => (
    <button key={id} type="button" role="tab" aria-selected={tab === id} className={styles.tab} onClick={() => onTab(id)}>
      {label}
    </button>
  );
  return (
    <div className={styles.tabs} role="tablist" aria-label="Session views">
      {item('terminal', 'Terminal')}
      {item('conversation', 'Conversation')}
      {item('queue', queueCount > 0 ? `Queue ${queueCount}` : 'Queue')}
      {files && item('files', 'Files')}
    </div>
  );
}

export function RemoteDialogCard({ computerId, sessionId, request, level }: {
  computerId: string; sessionId: string; request: ComputerRequest; level: ComputerLevel;
}) {
  const [busy, setBusy] = useState(false);
  if (!levelAllows(level, 'act')) return null;
  const answer = async (args: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    await runRemoteAct(computerId, sessionId, 'answer', { requestId: request.id, ...args });
    setBusy(false);
  };
  const single = request.questions.length <= 1 ? request.options : [];
  return (
    <div className={styles.dialog} role="group" aria-label="Its open dialog">
      <p className={styles.dialogText}>{request.text ?? request.tool}</p>
      <span className={styles.dialogActions}>
        {request.kind === 'permission' ? (
          <>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void answer({ choice: 'allow_once' })}>Yes</Button>
            {request.canAlwaysAllow && <Button size="sm" disabled={busy} onClick={() => void answer({ choice: 'allow_always' })}>Yes, always</Button>}
            <Button size="sm" variant="quiet" disabled={busy} onClick={() => void answer({ choice: 'deny' })}>No</Button>
          </>
        ) : single.length > 0 ? (
          single.map((label, i) => (
            <Button key={`${i}:${label}`} size="sm" disabled={busy} onClick={() => void answer({ choice: 'option', optionIndex: i })}>{label}</Button>
          ))
        ) : (
          <span className={styles.dialogNote}>Answer this one on that computer (⧉).</span>
        )}
      </span>
    </div>
  );
}

function when(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function RemoteConversation({ computerId, sessionId }: { computerId: string; sessionId: string }) {
  const [detail] = useDetail(computerId, sessionId, true);
  if (!detail) return <p className={styles.tabNote} role="status">Reading…</p>;
  if (!detail.lastPrompt && !detail.lastAnswer) return <p className={styles.tabNote}>Nothing said yet.</p>;
  return (
    <div className={styles.conversation}>
      {detail.lastPrompt && (
        <section className={styles.turn} aria-label="Last prompt">
          <span className={styles.turnHead}>You · {when(detail.lastPrompt.at)}</span>
          <p className={styles.turnText}>{detail.lastPrompt.text}</p>
        </section>
      )}
      {detail.lastAnswer && (
        <section className={styles.turn} aria-label="Last answer">
          <span className={styles.turnHead}>Agent · {when(detail.lastAnswer.at)}</span>
          <p className={styles.turnText}>{detail.lastAnswer.text}</p>
        </section>
      )}
    </div>
  );
}

export function RemoteQueue({ computerId, sessionId, level }: { computerId: string; sessionId: string; level: ComputerLevel }) {
  const [detail, reload] = useDetail(computerId, sessionId, true);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const canChange = levelAllows(level, 'act');
  const act = async (action: 'queue_add' | 'queue_pause' | 'queue_remove', args: Record<string, unknown>) => {
    if (busy) return false;
    setBusy(true);
    const ok = await runRemoteAct(computerId, sessionId, action, args);
    setBusy(false);
    reload();
    return ok;
  };
  if (!detail) return <p className={styles.tabNote} role="status">Reading…</p>;
  return (
    <div className={styles.queue}>
      {detail.queue.length === 0 && <p className={styles.tabNote}>No prompts waiting.</p>}
      <ol className={styles.queueList}>
        {detail.queue.map((item) => (
          <li key={item.id} className={`${styles.queueItem}${item.paused ? ` ${styles.queuePaused}` : ''}`}>
            <span className={styles.queueText}>{item.text}</span>
            {canChange && (
              <span className={styles.queueActions}>
                <Button size="sm" variant="quiet" disabled={busy} onClick={() => void act('queue_pause', { itemId: item.id, paused: !item.paused })}>
                  {item.paused ? 'Resume' : 'Pause'}
                </Button>
                <Button size="sm" variant="quiet" disabled={busy} aria-label={`Remove “${item.text.slice(0, 40)}”`} onClick={() => void act('queue_remove', { itemId: item.id })}>
                  Remove
                </Button>
              </span>
            )}
          </li>
        ))}
      </ol>
      {canChange && (
        <form
          className={styles.queueAdd}
          onSubmit={(e) => {
            e.preventDefault();
            const text = draft.trim();
            if (!text) return;
            void act('queue_add', { text }).then((ok) => { if (ok) setDraft(''); });
          }}
        >
          <TextArea value={draft} onChange={(e) => setDraft(e.currentTarget.value)} rows={2} aria-label="Add a prompt to its queue" placeholder="Add a prompt (it arrives paused there)" />
          <Button size="sm" type="submit" disabled={busy || draft.trim() === ''}>Add</Button>
        </form>
      )}
    </div>
  );
}
