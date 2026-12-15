/**
 * CallHistory — a session's saved calls, under the live call in its CALL tab (Dec 15 2026, server/voice/callRecords.ts):
 *
 *   Earlier calls
 *   • Today 14:05 · 6 min · phone              ›     a dot: not reviewed yet
 *     Yesterday 18:22 · 11 min · this Mac      ›
 *
 * A row opens the call read-only (You / AASC / the session's lines) and marks it reviewed; Delete asks once, inline.
 */
import { useCallback, useState } from 'react';
import Button from '@/components/ui/Button';
import { deleteSavedCall, markCallReviewed, readSavedCall, savedCallSummary, type SavedCall, type SavedCallLine } from '@/lib/voice/callHistoryApi';
import styles from '@/styles/modules/CallHistory.module.css';
import chat from '@/styles/modules/CallTranscript.module.css';

interface CallHistoryProps {
  calls: readonly SavedCall[];
  /** Read the list again (after a review or a delete). */
  onChanged: () => void;
  /** Who the session's own lines are from ("build-fix", or the Voice central's title). */
  sessionTitle: string;
}

type Opened = SavedCall & { lines: SavedCallLine[] };

export default function CallHistory({ calls, onChanged, sessionTitle }: CallHistoryProps) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const open = useCallback(async (call: SavedCall) => {
    setFailed(false);
    setConfirming(false);
    const full = await readSavedCall(call.id);
    if (!full) {
      setFailed(true);
      return;
    }
    setOpened(full);
    if (full.reviewedAt === null && (await markCallReviewed(full.id))) onChanged();
  }, [onChanged]);

  const remove = useCallback(async () => {
    if (!opened) return;
    if (await deleteSavedCall(opened.id)) {
      setOpened(null);
      setConfirming(false);
      onChanged();
    } else {
      setFailed(true);
    }
  }, [opened, onChanged]);

  if (opened) {
    const who = (role: SavedCallLine['role']): string => (role === 'you' ? 'You' : role === 'central' ? sessionTitle : 'AASC');
    return (
      <section className={styles.root} aria-label="Saved call">
        <header className={styles.head}>
          <Button size="sm" variant="quiet" onClick={() => { setOpened(null); setConfirming(false); }}>‹ Calls</Button>
          <span className={styles.when}>{savedCallSummary(opened)}</span>
          {confirming ? (
            <span className={styles.confirm}>
              Delete this call?
              <Button size="sm" variant="danger" onClick={() => void remove()}>Delete</Button>
              <Button size="sm" variant="quiet" onClick={() => setConfirming(false)}>Keep</Button>
            </span>
          ) : (
            <Button size="sm" variant="quiet" className={styles.delete} onClick={() => setConfirming(true)}>Delete</Button>
          )}
        </header>
        {failed && <p className={styles.note} role="alert">That didn’t work. Try again.</p>}
        <ol className={`${chat.list} ${styles.lines}`}>
          {opened.lines.map((line, i) => (
            <li key={i} className={chat.row} data-role={line.role}>
              <div className={chat.bubble}>
                <span className={chat.who}>{who(line.role)}</span>
                <p className={chat.text}>{line.text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    );
  }

  if (calls.length === 0) return null;
  return (
    <section className={styles.root} aria-label="Earlier calls">
      <h3 className={styles.heading}>Earlier calls</h3>
      {failed && <p className={styles.note} role="alert">That call couldn’t be opened. Try again.</p>}
      <ul className={styles.rows}>
        {calls.map((call) => (
          <li key={call.id}>
            <button type="button" className={styles.row} onClick={() => void open(call)} data-unreviewed={call.reviewedAt === null || undefined}>
              <span className={styles.dot} aria-label={call.reviewedAt === null ? 'Not reviewed yet' : undefined} />
              <span className={styles.summary}>{savedCallSummary(call)}</span>
              <span className={styles.chevron} aria-hidden="true">›</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
