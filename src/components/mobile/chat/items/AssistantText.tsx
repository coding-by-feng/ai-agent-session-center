/**
 * AssistantText — the agent's text (AASC-41), whole and formatted. Never
 * shortened or summarised: if the Mac's 16 KB cap cut it, the row says so and
 * points at the Terminal. The last reply of a turn (the answer) gets Copy, Read
 * aloud (once Voice is set up on this phone) and "Ask AI" (AASC-57) while AI
 * popups are on for this chat: the whole answer as the selection (explain it,
 * translate it, your own prompt), since selecting a long answer with the handles
 * is slow on a phone.
 *
 * Only the newest answer shows them without asking (Oct 20 2026): a row under
 * every answer took a line each. An older one shows them when tapped, or from its
 * "Actions for this answer" button (hidden until focused) for keyboards and
 * screen readers. A tap on a link, a button or selected text is not that tap.
 *
 * The Markdown renderer loads lazily; until it has, the same text shows plain, so
 * nothing is ever hidden while it loads.
 */
import { lazy, Suspense, useState, type MouseEvent } from 'react';
import { fetchFullReply } from '@/lib/chat/chatApi';
import type { AssistantItem } from '@/lib/chat/buildChatItems';
import CopyButton from '../CopyButton';
import { ThoughtMark } from './ThinkingRow';
import { SparkIcon } from '../../phoneIcons';
import { usePhoneAiScopeOn, usePhoneAiStore } from '@/stores/phoneAiStore';
import styles from '@/styles/modules/mobile/ChatItems.module.css';

const ChatMarkdown = lazy(() => import('./ChatMarkdown'));

export interface AssistantTextProps {
  item: AssistantItem;
  sessionId: string;
}

/** Taps that mean something else: a link, a control, or the end of a text selection. */
function isOwnTap(e: MouseEvent<HTMLElement>): boolean {
  if ((e.target as HTMLElement).closest('a, button, input, summary, [data-file-link]')) return false;
  const selection = window.getSelection?.();
  return !selection || selection.isCollapsed;
}

export default function AssistantText({ item, sessionId }: AssistantTextProps) {
  const canAsk = usePhoneAiScopeOn(sessionId);
  const [revealed, setRevealed] = useState(false);
  // A reply the page cut (16K characters), read whole on request (Dec 16 2026).
  const [whole, setWhole] = useState<string | null>(null);
  const text = whole ?? item.text;
  const showActions = item.isAnswer && (item.latestAnswer || revealed);
  const reveal = item.isAnswer && !item.latestAnswer
    ? (e: MouseEvent<HTMLElement>) => { if (isOwnTap(e)) setRevealed((v) => !v); }
    : undefined;
  return (
    <div className={styles.assistant} data-ai-context="" onClick={reveal}>
      {/* Floats at the start of the first line (Dec 11 2026): the thinking before this reply, without a row. */}
      <ThoughtMark thought={item.thought} className={styles.thoughtFloat} />
      <Suspense fallback={<p className={styles.plainText}>{text}</p>}>
        <ChatMarkdown text={text} />
      </Suspense>
      {item.truncated && <WholeReply sessionId={sessionId} entryKey={item.key} onLoaded={setWhole} loaded={whole !== null} />}
      {item.isAnswer && !item.latestAnswer && !revealed && (
        <button type="button" className={styles.revealActions} onClick={() => setRevealed(true)}>
          Actions for this answer
        </button>
      )}
      {showActions && (
        // Icon buttons (Dec 11 2026): a row of labelled buttons under every answer was heavy. Each keeps its name
        // as aria-label and tooltip, and its 44px target on touch.
        <div className={`${styles.answerActions} ${styles.answerActionsCompact}`}>
          <CopyButton text={text} className={`${styles.answerBtn} ${styles.answerIcon}`} label="Copy this answer" iconOnly />
          {canAsk && (
            <button
              type="button"
              className={`${styles.answerBtn} ${styles.answerIcon}`}
              aria-label="Ask AI about this answer"
              title="Ask AI about this answer"
              onClick={() => usePhoneAiStore.getState().ask(sessionId, { text: item.text })}
            >
              <SparkIcon width={16} height={16} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Under a reply the page cut (Dec 16 2026): "Show the whole reply" reads it whole from the Mac and puts it in place;
 * while it loads the button says so, and a failure says why and can be tried again.
 */
function WholeReply({ sessionId, entryKey, onLoaded, loaded }: {
  sessionId: string;
  entryKey: string;
  onLoaded: (text: string) => void;
  loaded: boolean;
}) {
  const [state, setState] = useState<'idle' | 'loading' | 'cut'>('idle');
  const [error, setError] = useState<string | null>(null);
  if (loaded && state !== 'cut') return null;
  if (state === 'cut') return <p className={styles.note}>Even the whole reply is cut here (1 million characters). The rest is in the Terminal.</p>;
  const load = async () => {
    setState('loading');
    setError(null);
    const result = await fetchFullReply(sessionId, entryKey);
    if (!result.ok) {
      setState('idle');
      setError(result.message);
      return;
    }
    onLoaded(result.data.text);
    setState(result.data.truncated ? 'cut' : 'idle');
  };
  return (
    <p className={styles.note}>
      <button type="button" className={styles.smallBtn} onClick={() => void load()} disabled={state === 'loading'}>
        {state === 'loading' ? 'Loading the whole reply…' : 'Show the whole reply'}
      </button>
      {error && <span role="alert"> {error}</span>}
    </p>
  );
}

