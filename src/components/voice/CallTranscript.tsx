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
 * While live, ＋ Add (CallAddStrip, Dec 8 2026) sits under the header, and the whole tab takes a pasted screenshot or
 * dropped files (useCallAddTarget) for the next question.
 *
 * Dec 9 2026: while the session works on what was asked (callThinking), the status dot pulses and a "… is working"
 * bubble with three bouncing dots is the newest row; it goes the moment the state changes, or on mute, pause or end.
 *
 * Dec 27 2026: while the line to Google is down the status says Reconnecting and one notice under the header says what
 * happens to what you say; both go when it is back.
 *
 * Jan 2 2027: what the busy session has not got is a list of rows under the header (CallRows): edit, reorder, delete,
 * Queue all, Send now. A pasted picture is taken anywhere on the page while this tab shows (useCallAddTarget `page`).
 *
 * Dec 8 2026: the transcript stays after the call ends (the corner panel's ✕ hides only that panel); **Close** here,
 * once the call is over, drops it and the tab (`clearCall`). A new call replaces it.
 *
 * Dec 24 2026 (several calls): it shows its own session's call (`sessionId`, useSessionCallView), never another
 * call's lines; ＋ Add and the corner panel's "transcript shown" apply only while that call is the current one.
 *
 * Reached only through lazy() from DetailPanel: it pulls in NoteMarkdown (react-markdown), which must stay off the
 * boot path. While mounted it tells the store, so the corner panel doesn't repeat the lines.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useSessionCallView } from '@/hooks/useSessionCallView';
import { useCallClock } from '@/hooks/useCallClock';
import { callLineTime, callStatusText, callThinking } from '@/lib/voice/callStatus';
import { LINE_DOWN_NOTICE } from '../../../mobile/shell/src/voiceCall';
import NoteMarkdown from '@/components/session/NoteMarkdown';
import FixWords from '@/components/voice/FixWords';
import CallRows from '@/components/voice/CallRows';
import CallAddStrip from '@/components/voice/CallAddStrip';
import { useCallAddTarget } from '@/hooks/useCallAddTarget';
import Button from '@/components/ui/Button';
import styles from '@/styles/modules/CallTranscript.module.css';
import addStyles from '@/styles/modules/CallAdd.module.css';

/** Within this many px of the bottom counts as "at the bottom": new lines then keep the view there. */
const STICK_PX = 48;

interface CallTranscriptProps {
  /** For clickable file paths in a reply's Markdown. */
  projectPath?: string;
  /** The session whose call this tab shows; omitted: the current call. */
  sessionId?: string;
}

export default function CallTranscript({ projectPath, sessionId }: CallTranscriptProps) {
  const { key, phase, target, lines, muted, paused, lineDown, unsent, rows, rowsNotice, rowsSending, startedAt, sessionState, isCurrent } = useSessionCallView(sessionId);
  const now = useCallClock(phase === 'live');
  const addTarget = useCallAddTarget({ page: isCurrent });
  const listRef = useRef<HTMLOListElement>(null);
  const stuck = useRef(true);
  // Scrolled up, and lines came since: offer the jump. Both are set from the scroll handler, never an effect.
  const [atBottom, setAtBottom] = useState(true);
  const [seenTail, setSeenTail] = useState('');

  useEffect(() => {
    if (!isCurrent) return undefined;
    const { setTranscriptShown } = useVoiceCallStore.getState();
    setTranscriptShown(true);
    return () => setTranscriptShown(false);
  }, [isCurrent]);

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

  const thinking = callThinking({ phase, muted, paused, lineDown, sessionState });
  // The thinking bubble comes and goes as the last row: follow it like a new line while at the bottom.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [thinking]);

  const behind = !atBottom && seenTail !== tail;

  if (!target) return null;
  const status = callStatusText({ phase, muted, paused, lineDown, startedAt, sessionState, now });
  const reconnecting = phase === 'live' && lineDown && !paused;
  const over = phase === 'ended' || phase === 'failed';
  const who = (role: string): string => (role === 'you' ? 'You' : role === 'central' ? target.title : 'AASC');

  return (
    <section
      className={`${styles.root} ${addStyles.dropTarget}`}
      aria-label={`Call transcript with ${target.title}`}
      data-phase={phase}
      data-dragging={addTarget.dragging || undefined}
      {...(isCurrent ? addTarget.handlers : {})}
    >
      <header className={styles.head}>
        <span className={styles.title}>Call with {target.title}</span>
        <span className={styles.status} data-live={phase === 'live' || undefined} data-muted={muted || paused || undefined} data-reconnecting={reconnecting || undefined} data-thinking={thinking || undefined}>{status}</span>
        {over && (
          <Button size="sm" variant="quiet" className={styles.close} onClick={() => useVoiceCallStore.getState().clearCall(key ?? undefined)}>
            Close
          </Button>
        )}
      </header>
      {reconnecting && <p className={styles.lineDown} role="status">{LINE_DOWN_NOTICE}</p>}
      {/* A server from before the rows says them as one line. */}
      {phase === 'live' && unsent && rows.length === 0 && <p className={styles.unsent} role="status">Not sent yet: {unsent}</p>}
      {phase === 'live' && (rows.length > 0 || rowsNotice) && (
        <CallRows key={key} rows={rows} notice={rowsNotice} sending={rowsSending} callKey={key} canAdd={isCurrent} />
      )}
      {addTarget.live && isCurrent && <CallAddStrip bare={rows.length > 0 || rowsNotice !== null} />}
      {lines.length === 0 && !thinking ? (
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
          {thinking && <ThinkingRow name={target.title} />}
        </ol>
      )}
      {behind && (
        <button type="button" className={styles.jump} onClick={jumpToLatest}>↓ New lines</button>
      )}
    </section>
  );
}

/** The session at work (Dec 9 2026): the newest row, three dots bouncing in turn. Said once, not per bounce. */
function ThinkingRow({ name }: { name: string }) {
  return (
    <li className={styles.row} data-role="aasc" data-thinking="true">
      <div className={`${styles.bubble} ${styles.thinking}`} role="status">
        <span className={styles.dots} aria-hidden="true"><span /><span /><span /></span>
        <span className={styles.thinkingText}>{name} is working…</span>
      </div>
    </li>
  );
}
