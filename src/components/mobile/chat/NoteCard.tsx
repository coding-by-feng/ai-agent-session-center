/**
 * NoteCard — a note Claude shows above its input box ("Heads up", "You should know"), with the answers it offers there
 * (Jan 2 2027).
 *
 * It asks for nothing: Claude works on, so there is no warning colour, and the message box under it stays as it is. The
 * Mac presses the answer's digit itself, only on this very note and above an empty input box (server/answerNote.ts).
 *
 * "Chat in main session" is the one answer that isn't pressed: it would put the note into the terminal's box, out of
 * sight here. The note goes into this device's message box instead, and the terminal's note is closed.
 */
import { useState } from 'react';
import type { TerminalNote } from '@/types';
import { answerTerminalNote } from '@/lib/chat/answerApi';
import { closingKey, goesToChat, inlineParts, noteLines, noteQuote } from '@/lib/chat/noteText';
import { useComposerDraftStore } from '@/stores/composerDraftStore';
import { Button } from '../kit';
import { CloseIcon, InfoIcon } from '../kit/kitIcons';
import styles from '@/styles/modules/mobile/NoteCard.module.css';

/** The digit that dismisses a note: the ✕. */
const DISMISS = '0';

function Inline({ text }: { text: string }) {
  return <>{inlineParts(text).map((part, i) => (part.code ? <code key={i} className={styles.code}>{part.text}</code> : part.text))}</>;
}

export interface NoteCardProps {
  sessionId: string;
  note: TerminalNote;
  onTerminal: () => void;
  /** Put the cursor in the message box. */
  onChat: () => void;
}

export default function NoteCard({ sessionId, note, onTerminal, onChat }: NoteCardProps) {
  const appendToDraft = useComposerDraftStore((s) => s.appendToDraft);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const answer = async (key: string, toChat = false): Promise<void> => {
    if (busy) return;
    setBusy(toChat ? 'chat' : key);
    setError(null);
    const result = await answerTerminalNote(sessionId, note.id, toChat ? closingKey(note) : key);
    setBusy(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    if (!toChat) return;
    appendToDraft(sessionId, noteQuote(note));
    onChat();
  };

  const choices = note.options.filter((o) => o.key !== DISMISS);
  const dismiss = note.options.find((o) => o.key === DISMISS);

  return (
    <section className={styles.card} aria-label={note.label} data-testid="note-card">
      <div className={styles.header}>
        <InfoIcon className={styles.icon} />
        <h3 className={styles.title}>{note.label}</h3>
        {dismiss && (
          <button
            type="button"
            className={styles.close}
            aria-label={dismiss.label}
            aria-busy={busy === DISMISS || undefined}
            disabled={busy !== null}
            onClick={() => void answer(DISMISS)}
          >
            <CloseIcon />
          </button>
        )}
      </div>
      {/* Focusable, so a long note scrolls from a keyboard too. */}
      <div className={styles.scroll} tabIndex={0} role="group" aria-label={`${note.label}: text`}>
        <p className={styles.text}><Inline text={note.text} /></p>
        {note.more && noteLines(note.more).map((line, i) => (
          <p key={i} className={line.bullet ? styles.bullet : styles.lead}><Inline text={line.text} /></p>
        ))}
      </div>
      {error && (
        <div className={styles.failed}>
          <p className={styles.error} role="alert">{error}</p>
          <button type="button" className={styles.link} onClick={onTerminal}>Open terminal</button>
        </div>
      )}
      <div className={styles.choices}>
        {choices.map((o) => {
          const toChat = goesToChat(o.label);
          return (
            <Button key={o.key} small loading={busy === (toChat ? 'chat' : o.key)} onClick={() => void answer(o.key, toChat)}>
              {o.label}
            </Button>
          );
        })}
      </div>
    </section>
  );
}
