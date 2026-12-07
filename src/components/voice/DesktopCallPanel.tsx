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
 * – folds it into a round bot button (BotLogo, the app's logo) in the same corner: a ring that pulses while live,
 * red while muted, and the call time beside it; a click opens it again (Dec 3 2026). An end or failure opens it too.
 *
 * The called session's agent mark (Claude, Codex, OpenCode, Antigravity: the rail card's) leads the title and
 * its own lines (Dec 5 2026); none while the session is gone or its agent unknown.
 *
 * Fixed in the bottom-right corner and portaled to <body>, so no column or panel paints over it. Mounted (lazily)
 * only while a call exists; the store (voiceCallStore.ts) runs the call.
 */
import { createPortal } from 'react-dom';
import Button from '@/components/ui/Button';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useCallClock } from '@/hooks/useCallClock';
import { callStatusText } from '@/lib/voice/callStatus';
import { openSessionPanel } from '@/lib/liveSession';
import { isPopoutWindow } from '@/lib/windowRole';
import { formatDuration } from '../../../mobile/shell/src/voiceCall';
import BotLogo from '@/components/ui/BotLogo';
import { useSessionStore } from '@/stores/sessionStore';
import { detectAgentKind } from '@/lib/cliDetect';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import type { AgentKind } from '@/lib/agentKinds';
import styles from '@/styles/modules/DesktopCallPanel.module.css';

/** Opens the called session's panel on its CALL tab (DetailTabs). */
function openTranscript(sessionId: string): void {
  openSessionPanel(sessionId);
  document.dispatchEvent(new CustomEvent('detailTabs:switchTab', { detail: { tabId: 'call' } }));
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
  const startedAt = useVoiceCallStore((s) => s.startedAt);
  const lines = useVoiceCallStore((s) => s.lines);
  const sessionState = useVoiceCallStore((s) => s.sessionState);
  const transcriptShown = useVoiceCallStore((s) => s.transcriptShown);
  const minimized = useVoiceCallStore((s) => s.minimized);
  const { end, toggleMute, dismiss, start, setMinimized } = useVoiceCallStore.getState();
  // A string or null: re-renders when the session's agent changes, not on every session update.
  const agentKind = useSessionStore((s) => {
    const session = target ? s.sessions.get(target.sessionId) : undefined;
    return session ? detectAgentKind(session) : null;
  });
  const live = phase === 'live';
  const now = useCallClock(live);

  if (phase === 'idle' || !target) return null;
  const over = phase === 'ended' || phase === 'failed';
  const status = callStatusText({ phase, muted, startedAt, sessionState, now });
  // A pop-out window has no session tabs, so no CALL tab to open.
  const canOpenTranscript = !transcriptShown && !isPopoutWindow();
  const latest = transcriptShown ? undefined : lines[lines.length - 1];

  if (minimized && !over) {
    const time = live ? formatDuration(now - (startedAt ?? now)) : null;
    return createPortal(
      <button
        type="button"
        className={styles.bot}
        data-phase={phase}
        data-muted={muted || undefined}
        onClick={() => setMinimized(false)}
        aria-label={`Call with ${target.title} · ${status} · Open call panel`}
        title={`Call with ${target.title} · ${status}`}
      >
        {time && <span className={styles.botTime} aria-hidden="true">{time}</span>}
        <span className={styles.botFace}>
          <BotLogo />
          {muted && <span className={styles.botMuted} aria-hidden="true" />}
        </span>
      </button>,
      document.body,
    );
  }

  return createPortal(
    <section className={styles.panel} aria-label={`Call with ${target.title}`} data-phase={phase}>
      <header className={styles.head}>
        <AgentMark kind={agentKind} size={16} className={styles.titleMark} />
        <h2 className={styles.title}>Call with {target.title}</h2>
        {over ? (
          <button type="button" className={styles.close} onClick={dismiss} aria-label="Close call panel">✕</button>
        ) : (
          <button type="button" className={styles.close} onClick={() => setMinimized(true)} aria-label="Minimize call panel" title="Minimize">–</button>
        )}
      </header>
      {/* Not a live region while live: the clock changes every second. */}
      {/* A failure with a reason says only the reason: one message for one state. */}
      {!(phase === 'failed' && message) && <p className={styles.status} aria-live={over ? 'polite' : undefined}>{status}</p>}
      {message && <p className={styles.message} role="alert">{message}</p>}
      {live && lines.length === 0 && !transcriptShown && <p className={styles.hint}>Talk now. What you ask goes to this session, as if you typed it.</p>}
      {latest && (
        <p className={styles.line} data-role={latest.role} aria-label="Latest line">
          <span className={styles.who}>
            {latest.role === 'central' && <AgentMark kind={agentKind} size={11} className={styles.whoMark} />}
            <span className={styles.whoName}>{latest.role === 'you' ? 'You' : latest.role === 'central' ? target.title : 'AASC'}</span>
          </span>
          <span className={styles.text}>{latest.text.trim()}</span>
        </p>
      )}
      {canOpenTranscript && lines.length > 0 && (
        <button type="button" className={styles.openLink} onClick={() => openTranscript(target.sessionId)}>
          Open transcript ›
        </button>
      )}
      <div className={styles.actions}>
        {live && <Button pressed={muted} onClick={toggleMute}>{muted ? 'Unmute' : 'Mute'}</Button>}
        {over
          ? <Button variant="primary" onClick={() => void start(target)}>Call again</Button>
          : <Button variant="danger" onClick={end}>End call</Button>}
      </div>
    </section>,
    document.body,
  );
}
