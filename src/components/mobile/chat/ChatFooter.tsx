/**
 * ChatFooter — the bottom of a session's Chat (AASC-42/43): the waiting card,
 * when the session waits on you, above the composer. A note Claude shows above
 * its own input box (NoteCard) takes that place while nothing waits.
 *
 * It sits under the chat in the session screen's column, so it rides the
 * keyboard: the phone app's WebView shrinks for it (Keyboard.resize 'native'),
 * and while the keyboard is up the home-indicator inset isn't added under it.
 * The card is server state (`session.pendingRequest`), so after a reconnect it
 * comes back by itself.
 */
import { useCallback, useMemo, useRef, type CSSProperties } from 'react';
import type { Session } from '@/types';
import { useSoftKeyboardOpen } from '../app/useSoftKeyboardOpen';
import { waitingCardModel } from '@/lib/chat/waitingCardModel';
import { useVisibleHeight } from './useVisibleHeight';
import NoteCard from './NoteCard';
import WaitingCard from './WaitingCard';
import Composer, { type ComposerDesktop } from './Composer';
import styles from '@/styles/modules/mobile/Composer.module.css';

export interface ChatFooterProps {
  session: Session;
  /** Open the session's terminal (a screen pushed over the chat, AASC-56). */
  onTerminal: () => void;
  /** The desktop Formatted view's composer extras (Composer `desktop`). */
  desktop?: ComposerDesktop;
}

export default function ChatFooter({ session, onTerminal, desktop }: ChatFooterProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const keyboardOpen = useSoftKeyboardOpen();
  const card = useMemo(() => waitingCardModel(session), [session]);
  const note = session.status === 'ended' ? null : session.terminalNote ?? null;
  const focusComposer = useCallback(() => inputRef.current?.focus(), []);
  // The card's cap (55% of it) follows the screen and the keyboard.
  const visibleHeight = useVisibleHeight();
  const vars = visibleHeight > 0 ? ({ '--visible-h': `${visibleHeight}px` } as CSSProperties) : undefined;

  return (
    <div className={styles.footer} data-keyboard={keyboardOpen ? '' : undefined} style={vars} data-testid="chat-footer">
      {card && (
        <div className={styles.cardSlot}>
          <WaitingCard
            key={`${session.sessionId}:${card.requestId ?? 'guess'}`}
            session={session}
            card={card}
            onTerminal={onTerminal}
            onTell={focusComposer}
          />
        </div>
      )}
      {/* An approval or a question comes first; the note is back once it is answered. */}
      {!card && note && (
        <div className={styles.cardSlot}>
          <NoteCard
            key={`${session.sessionId}:${note.id}`}
            sessionId={session.sessionId}
            note={note}
            onTerminal={onTerminal}
            onChat={focusComposer}
          />
        </div>
      )}
      <Composer key={session.sessionId} session={session} card={card} inputRef={inputRef} desktop={desktop} />
    </div>
  );
}
