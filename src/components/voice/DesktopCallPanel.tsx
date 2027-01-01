/**
 * DesktopCallPanel — the desktop's voice call to one session (Dec 2 2026, phase 2 of session calls).
 *
 *   ┌ Call with KTS review ─────────── ✕ ┐   (✕ only once the call is over)
 *   │ Live · 1:08 · Working               │
 *   │ KTS review  All 12 tests pass.      │   the latest line only (Dec 3 2026); the whole call is the
 *   │                   Open transcript › │   session's CALL tab (CallTranscript), and while that tab is
 *   │                    [Mute] [End call]│   open the line goes, so the two never repeat each other
 *   └─────────────────────────────────────┘
 *
 * – folds it into a titled pill in the same corner (Dec 24 2026; a bare 48px round bot before): the bot (BotLogo, the app's
 * logo) with a ring that pulses while live, red while muted, then the call's title and "● m:ss" or "⏸"; a click opens it
 * again (Dec 3 2026). An end or failure opens it too.
 *
 * Several calls (Dec 24 2026): the panel shows only the store's current call (the live one, or the one just paused or
 * ended here); the other paused calls wait in the rail's CALLS and the calls focus panel.
 *
 * The called session's agent mark (Claude, Codex, OpenCode, Antigravity: the rail card's) leads the title and
 * its own lines (Dec 5 2026); none while the session is gone or its agent unknown.
 *
 * ＋ Add (Dec 8 2026): while live it takes a pasted screenshot (click it first) or dropped files for the next question,
 * and, while the CALL tab isn't showing (that tab has its own strip), says how many wait and offers ＋ Add.
 *
 * Dec 8 2026: the bot can be dragged anywhere in the window (useDragPosition; a short press still opens the panel, the
 * spot is kept, arrow keys move it too). **Pause** / Resume beside Mute: mic off and AASC's voice silent, the call
 * still connected. A finished call's ✕ hides this panel only: the CALL tab keeps the transcript until its own Close.
 *
 * Dec 9 2026: while the session works (callThinking) the status dot pulses and three dots bounce beside it; a soft tick
 * plays every few seconds and a chime when it stops (useCallThinkingSound, mounted here: this panel exists for every
 * call). 🔔 turns the call's sounds off and on (callSoundsStore).
 *
 * Dec 29 2026: a muted Mac says so, with a button that turns its sound on (useMacSoundOff): captions with no voice read
 * as a broken call.
 *
 * Fixed in the bottom-right corner and portaled to <body>, so no column or panel paints over it. Mounted (lazily)
 * only while a call exists; the store (voiceCallStore.ts) runs the call.
 */
import { createPortal } from 'react-dom';
import Button from '@/components/ui/Button';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useCallClock } from '@/hooks/useCallClock';
import { callStatusText, callThinking } from '@/lib/voice/callStatus';
import { useMacSoundOff } from '@/hooks/useMacSoundOff';
import { useCallThinkingSound } from '@/hooks/useCallThinkingSound';
import { useCallSoundsStore } from '@/stores/callSoundsStore';
import { openCallSession } from '@/lib/voice/openCallSession';
import { isPopoutWindow } from '@/lib/windowRole';
import { formatDuration, LINE_DOWN_NOTICE } from '../../../mobile/shell/src/voiceCall';
import BotLogo from '@/components/ui/BotLogo';
import { useSessionStore } from '@/stores/sessionStore';
import { detectAgentKind } from '@/lib/cliDetect';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import type { AgentKind } from '@/lib/agentKinds';
import { CallAddButton } from '@/components/voice/CallAddStrip';
import { addedSummary } from '@/lib/voice/callAdd';
import { useCallAddTarget } from '@/hooks/useCallAddTarget';
import { useDragPosition } from '@/hooks/useDragPosition';

/** Where the dragged call bot was left (localStorage). */
export const CALL_BOT_POSITION_KEY = 'call-bot-position';
import styles from '@/styles/modules/DesktopCallPanel.module.css';
import addStyles from '@/styles/modules/CallAdd.module.css';

interface CallBotProps {
  phase: string;
  muted: boolean;
  paused: boolean;
  title: string;
  time: string | null;
  label: string;
  onOpen: () => void;
}

/** The minimized call: a pill of the bot, the call's title and its time, dragged anywhere (a short press opens it). */
function CallBot({ phase, muted, paused, title, time, label, onOpen }: CallBotProps) {
  const { attach, handlers } = useDragPosition<HTMLButtonElement>(CALL_BOT_POSITION_KEY);
  return (
    <button
      type="button"
      ref={attach}
      className={styles.bot}
      data-phase={phase}
      data-muted={muted || undefined}
      data-paused={paused || undefined}
      onClick={onOpen}
      {...handlers}
      aria-label={`${label} · Open call panel`}
      title={`${label} · drag (or arrow keys) to move`}
    >
      <span className={styles.botFace}>
        <BotLogo />
        {paused ? <span className={styles.botPaused} aria-hidden="true" /> : muted && <span className={styles.botMuted} aria-hidden="true" />}
      </span>
      <span className={styles.botTitle} aria-hidden="true">{title}</span>
      {(time || paused) && <span className={styles.botTime} aria-hidden="true">{paused ? '⏸' : `● ${time}`}</span>}
    </button>
  );
}

/** The agent's mark, as the session rail's cards draw it. */
function AgentMark({ kind, size, className }: { kind: AgentKind | null; size: number; className: string }) {
  const mark = launcherForKind(kind);
  if (!mark) return null;
  return (
    <span className={className} role="img" aria-label={mark.label} title={mark.label}>
      <mark.Icon size={size} />
    </span>
  );
}

export default function DesktopCallPanel() {
  const phase = useVoiceCallStore((s) => s.phase);
  const target = useVoiceCallStore((s) => s.target);
  const message = useVoiceCallStore((s) => s.message);
  const muted = useVoiceCallStore((s) => s.muted);
  const paused = useVoiceCallStore((s) => s.paused);
  const lineDown = useVoiceCallStore((s) => s.lineDown);
  const unsent = useVoiceCallStore((s) => s.unsent);
  const rowCount = useVoiceCallStore((s) => s.rows.length);
  const panelClosed = useVoiceCallStore((s) => s.panelClosed);
  const startedAt = useVoiceCallStore((s) => s.startedAt);
  const lines = useVoiceCallStore((s) => s.lines);
  const sessionState = useVoiceCallStore((s) => s.sessionState);
  const transcriptShown = useVoiceCallStore((s) => s.transcriptShown);
  const minimized = useVoiceCallStore((s) => s.minimized);
  const added = useVoiceCallStore((s) => s.added);
  const addTarget = useCallAddTarget();
  const { end, toggleMute, togglePause, dismiss, start, setMinimized } = useVoiceCallStore.getState();
  // A string or null: re-renders when the session's agent changes, not on every session update.
  const agentKind = useSessionStore((s) => {
    const session = target?.sessionId ? s.sessions.get(target.sessionId) : undefined;
    return session ? detectAgentKind(session) : null;
  });
  const live = phase === 'live';
  const now = useCallClock(live);
  const soundsOn = useCallSoundsStore((s) => s.on);
  useCallThinkingSound();
  const macSound = useMacSoundOff(live && !paused);

  if (phase === 'idle' || !target) return null;
  const over = phase === 'ended' || phase === 'failed';
  // Closed after the call ended: the CALL tab still holds the transcript.
  if (over && panelClosed) return null;
  const status = callStatusText({ phase, muted, paused, lineDown, startedAt, sessionState, now });
  // A pop-out window has no session tabs, so no CALL tab to open; nor has a Call AASC (no session, Dec 9 2026).
  const sessionId = target.sessionId;
  const canOpenSession = !isPopoutWindow() && sessionId !== null;
  const canOpenTranscript = canOpenSession && !transcriptShown;
  const latest = transcriptShown ? undefined : lines[lines.length - 1];
  const reconnecting = live && lineDown && !paused;
  const addsLine = addedSummary(added);
  const thinking = callThinking({ phase, muted, paused, lineDown, sessionState });

  if (minimized && !over) {
    return createPortal(
      <CallBot
        phase={phase}
        muted={muted}
        paused={paused}
        title={target.title}
        time={live ? formatDuration(now - (startedAt ?? now)) : null}
        label={`Call with ${target.title} · ${status}`}
        onOpen={() => setMinimized(false)}
      />,
      document.body,
    );
  }

  return createPortal(
    <section
      className={`${styles.panel} ${addStyles.dropTarget}`}
      aria-label={`Call with ${target.title}`}
      data-phase={phase}
      data-dragging={addTarget.dragging || undefined}
      tabIndex={-1}
      {...addTarget.handlers}
    >
      <header className={styles.head}>
        <AgentMark kind={agentKind} size={16} className={styles.titleMark} />
        <h2 className={styles.title}>Call with {target.title}</h2>
        {over ? (
          <button type="button" className={styles.close} onClick={() => dismiss()} aria-label="Close call panel">✕</button>
        ) : (
          <button type="button" className={styles.close} onClick={() => setMinimized(true)} aria-label="Minimize call panel" title="Minimize">–</button>
        )}
      </header>
      {/* Not a live region while live: the clock changes every second. */}
      {/* A failure with a reason says only the reason: one message for one state. */}
      {!(phase === 'failed' && message) && (
        <p className={styles.status} aria-live={over ? 'polite' : undefined} data-live={live || undefined} data-muted={(live && (muted || paused)) || undefined} data-reconnecting={reconnecting || undefined} data-thinking={thinking || undefined}>
          {status}
          {thinking && <span className={styles.dots} aria-hidden="true"><span /><span /><span /></span>}
        </p>
      )}
      {message && <p className={styles.message} role="alert">{message}</p>}
      {macSound.off && (
        <div className={styles.soundOff} role="status">
          <span className={styles.soundOffText}>This Mac’s sound is off, so you can’t hear the call.</span>
          <button type="button" className={styles.openLink} onClick={macSound.turnOn}>Turn on sound</button>
        </div>
      )}
      {/* The CALL tab says it too, so only one of them does. */}
      {reconnecting && !transcriptShown && <p className={styles.hint} role="status">{LINE_DOWN_NOTICE}</p>}
      {/* The rows, and what to do with them, are in the CALL tab. */}
      {live && rowCount > 0 && !transcriptShown && (canOpenTranscript ? (
        <button type="button" className={styles.openLink} onClick={() => { if (sessionId) openCallSession(sessionId, 'call'); }}>Not sent yet · {rowCount} ›</button>
      ) : (
        <p className={styles.hint} role="status">Not sent yet · {rowCount}</p>
      ))}
      {live && unsent && rowCount === 0 && !transcriptShown && <p className={styles.line} role="status"><span className={styles.text}>Not sent yet: {unsent}</span></p>}
      {live && lines.length === 0 && !transcriptShown && !reconnecting && <p className={styles.hint}>Talk now. What you ask goes to this session, as if you typed it.</p>}
      {latest && (
        <p className={styles.line} data-role={latest.role} aria-label="Latest line">
          <span className={styles.who}>
            {latest.role === 'central' && <AgentMark kind={agentKind} size={11} className={styles.whoMark} />}
            <span className={styles.whoName}>{latest.role === 'you' ? 'You' : latest.role === 'central' ? target.title : 'AASC'}</span>
          </span>
          <span className={styles.text}>{latest.text.trim()}</span>
        </p>
      )}
      {/* The list (and each ✕, and why one failed) is in the CALL tab: the line opens it where it can. */}
      {live && !transcriptShown && addsLine && (canOpenTranscript ? (
        <button type="button" className={styles.openLink} onClick={() => { if (sessionId) openCallSession(sessionId, 'call'); }}>{addsLine} ›</button>
      ) : (
        <p className={styles.hint}>{addsLine}</p>
      ))}
      {live && !transcriptShown && <p className={addStyles.srOnly} aria-live="polite">{addsLine}</p>}
      {canOpenSession && (
        <div className={styles.links}>
          <button type="button" className={styles.openLink} onClick={() => openCallSession(sessionId, 'terminal')}>Terminal ›</button>
          {canOpenTranscript && lines.length > 0 && (
            <button type="button" className={styles.openLink} onClick={() => openCallSession(sessionId, 'call')}>Open transcript ›</button>
          )}
        </div>
      )}
      <div className={styles.actions}>
        {live && (
          <Button
            pressed={soundsOn}
            className={styles.soundToggle}
            onClick={() => useCallSoundsStore.getState().toggle()}
            aria-label="Call sounds"
            title={soundsOn ? 'Call sounds on: a soft tick while the session works' : 'Call sounds off'}
          >
            <span aria-hidden="true">{soundsOn ? '🔔' : '🔕'}</span>
          </Button>
        )}
        {live && !transcriptShown && <CallAddButton />}
        {live && <Button pressed={paused} onClick={() => togglePause()}>{paused ? 'Resume' : 'Pause'}</Button>}
        {live && <Button pressed={muted} disabled={paused} onClick={() => toggleMute()}>{muted ? 'Unmute' : 'Mute'}</Button>}
        {over
          ? <Button variant="primary" onClick={() => void start(target)}>Call again</Button>
          : <Button variant="danger" onClick={() => end()}>End call</Button>}
      </div>
    </section>,
    document.body,
  );
}
