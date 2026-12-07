/**
 * CallTranscript — a desktop voice call's whole transcript as a chat, in the session's CALL tab (Dec 3 2026).
 *
 *   Call with Content Central · Live · 4:12 · Working
 *   ─────────────────────────────────────────────────
 *   ┌ Content Central   18:21 ┐                         the session's replies: left, its on-screen
 *   │ Packaging r2 now.       │                         Markdown (`screen`) drawn under the words
 *   └─────────────────────────┘
 *                          ┌ You              18:22 ┐  you: right, accent tint
 *                          │ package EV-002 r2      │
 *                          └────────────────────────┘
 *   ┌ AASC  18:22 ┐                                      the call's voice: left, neutral
 *                                    [↓ New lines]       only once you scrolled up
 *
 * Your lines carry ✎ Fix misheard words (FixWords, Dec 8 2026): a correction later calls and dictation expect.
 *
 * Reached only through lazy() from DetailPanel: it pulls in NoteMarkdown (react-markdown), which must stay off the
 * boot path. While mounted it tells the store, so the corner panel doesn't repeat the lines.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useCallClock } from '@/hooks/useCallClock';
import { callLineTime, callStatusText } from '@/lib/voice/callStatus';
import NoteMarkdown from '@/components/session/NoteMarkdown';
import FixWords from '@/components/voice/FixWords';
import styles from '@/styles/modules/CallTranscript.module.css';

/** Within this many px of the bottom counts as "at the bottom": new lines then keep the view there. */
const STICK_PX = 48;

interface CallTranscriptProps {
  /** For clickable file paths in a reply's Markdown. */
  projectPath?: string;
}

export default function CallTranscript({ projectPath }: CallTranscriptProps) {
  const phase = useVoiceCallStore((s) => s.phase);
  const target = useVoiceCallStore((s) => s.target);
  const lines = useVoiceCallStore((s) => s.lines);
  const muted = useVoiceCallStore((s) => s.muted);
  const startedAt = useVoiceCallStore((s) => s.startedAt);
  const sessionState = useVoiceCallStore((s) => s.sessionState);
  const now = useCallClock(phase === 'live');
  const listRef = useRef<HTMLOListElement>(null);
  const stuck = useRef(true);
  // Scrolled up, and lines came since: offer the jump. Both are set from the scroll handler, never an effect.
  const [atBottom, setAtBottom] = useState(true);
  const [seenTail, setSeenTail] = useState('');

  useEffect(() => {
    const { setTranscriptShown } = useVoiceCallStore.getState();
    setTranscriptShown(true);
    return () => setTranscriptShown(false);
  }, []);

  // New or longer lines: follow them while at the bottom (that scroll fires onScroll, which marks them seen).
  const last = lines[lines.length - 1];
  const tail = `${lines.length}:${last?.text.length ?? 0}:${last?.screen?.length ?? 0}`;
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [tail]);

  const onScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX;
    setAtBottom(stuck.current);
    if (stuck.current) setSeenTail(tail);
  }, [tail]);

  const jumpToLatest = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stuck.current = true;
    setAtBottom(true);
    setSeenTail(tail);
  }, [tail]);

  const behind = !atBottom && seenTail !== tail;

  if (!target) return null;
  const status = callStatusText({ phase, muted, startedAt, sessionState, now });
  const who = (role: string): string => (role === 'you' ? 'You' : role === 'central' ? target.title : 'AASC');

  return (
    <section className={styles.root} aria-label={`Call transcript with ${target.title}`} data-phase={phase}>
      <header className={styles.head}>
        <span className={styles.title}>Call with {target.title}</span>
        <span className={styles.status} data-live={phase === 'live' || undefined} data-muted={muted || undefined}>{status}</span>
      </header>
      {lines.length === 0 ? (
        <p className={styles.empty}>
          {phase === 'live' || phase === 'starting'
            ? 'Talk now. What you ask goes to this session, as if you typed it.'
            : 'Nothing was said on this call.'}
        </p>
      ) : (
        <ol ref={listRef} className={styles.list} onScroll={onScroll} aria-label="Transcript">
          {lines.map((l, i) => (
            <li key={`${l.at}-${i}`} className={styles.row} data-role={l.role}>
              <div className={styles.bubble}>
                <div className={styles.meta}>
                  <span className={styles.who}>{who(l.role)}</span>
                  <time className={styles.time} dateTime={new Date(l.at).toISOString()}>{callLineTime(l.at)}</time>
                </div>
                {l.text.trim() && <p className={styles.text}>{l.text.trim()}</p>}
                {l.role === 'you' && l.text.trim() && <FixWords line={l.text.trim()} />}
                {l.screen && (
                  <div className={styles.screen}>
                    <NoteMarkdown text={l.screen} projectPath={projectPath} />
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      {behind && (
        <button type="button" className={styles.jump} onClick={jumpToLatest}>↓ New lines</button>
      )}
    </section>
  );
}
