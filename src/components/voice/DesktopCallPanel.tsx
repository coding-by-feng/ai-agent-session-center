/**
 * DesktopCallPanel — the desktop's voice call to one session (Dec 2 2026, phase 2 of session calls).
 *
 *   ┌ Call with KTS review ─────────── ✕ ┐   (✕ only once the call is over)
 *   │ Live · 1:08 · Working               │
 *   │ You  run the tests                  │   the last lines, newest at the bottom
 *   │ KTS review  All 12 tests pass.      │
 *   │                    [Mute] [End call]│
 *   └─────────────────────────────────────┘
 *
 * Fixed in the bottom-right corner and portaled to <body>, so no column or panel paints over it. Mounted (lazily)
 * only while a call exists; the store (voiceCallStore.ts) runs the call.
 *
 * The called session's agent mark (Claude, Codex, OpenCode, Antigravity: the rail card's) leads the title and
 * its own lines (Dec 5 2026); none while the session is gone or its agent unknown.
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Button from '@/components/ui/Button';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useSessionStore } from '@/stores/sessionStore';
import { detectAgentKind } from '@/lib/cliDetect';
import { launcherForKind } from '@/components/layout/cliLaunchers';
import type { AgentKind } from '@/lib/agentKinds';
import { formatDuration } from '../../../mobile/shell/src/voiceCall';
import styles from '@/styles/modules/DesktopCallPanel.module.css';

const STATE_WORDS = { working: 'Working', needs_you: 'Needs you', idle: 'Idle', offline: 'Offline' } as const;

/** Lines shown: the call is a side panel, the transcript's full text stays in the session itself. */
const LINES_SHOWN = 6;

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

function useClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export default function DesktopCallPanel() {
  const phase = useVoiceCallStore((s) => s.phase);
  const target = useVoiceCallStore((s) => s.target);
  const message = useVoiceCallStore((s) => s.message);
  const muted = useVoiceCallStore((s) => s.muted);
  const startedAt = useVoiceCallStore((s) => s.startedAt);
  const lines = useVoiceCallStore((s) => s.lines);
  const sessionState = useVoiceCallStore((s) => s.sessionState);
  const { end, toggleMute, dismiss, start } = useVoiceCallStore.getState();
  // A string or null: re-renders when the session's agent changes, not on every session update.
  const agentKind = useSessionStore((s) => {
    const session = target ? s.sessions.get(target.sessionId) : undefined;
    return session ? detectAgentKind(session) : null;
  });
  const live = phase === 'live';
  const now = useClock(live);

  if (phase === 'idle' || !target) return null;
  const over = phase === 'ended' || phase === 'failed';
  const status = phase === 'starting'
    ? 'Calling…'
    : live
      ? [muted ? 'Muted' : 'Live', formatDuration(now - (startedAt ?? now)), sessionState ? STATE_WORDS[sessionState] : null].filter(Boolean).join(' · ')
      : phase === 'failed' ? 'Call failed' : 'Call ended';

  return createPortal(
    <section className={styles.panel} aria-label={`Call with ${target.title}`} data-phase={phase}>
      <header className={styles.head}>
        <AgentMark kind={agentKind} size={16} className={styles.titleMark} />
        <h2 className={styles.title}>Call with {target.title}</h2>
        {over && (
          <button type="button" className={styles.close} onClick={dismiss} aria-label="Close call panel">✕</button>
        )}
      </header>
      {/* Not a live region while live: the clock changes every second. */}
      {/* A failure with a reason says only the reason: one message for one state. */}
      {!(phase === 'failed' && message) && <p className={styles.status} aria-live={over ? 'polite' : undefined}>{status}</p>}
      {message && <p className={styles.message} role="alert">{message}</p>}
      {live && lines.length === 0 && <p className={styles.hint}>Talk now. What you ask goes to this session, as if you typed it.</p>}
      {lines.length > 0 && (
        <ol className={styles.transcript} aria-label="Transcript">
          {lines.slice(-LINES_SHOWN).map((l, i) => (
            <li key={`${lines.length}-${i}`} className={styles.line} data-role={l.role}>
              <span className={styles.who}>
                {l.role === 'central' && <AgentMark kind={agentKind} size={11} className={styles.whoMark} />}
                <span className={styles.whoName}>{l.role === 'you' ? 'You' : l.role === 'central' ? target.title : 'AASC'}</span>
              </span>
              <span className={styles.text}>{l.text.trim()}</span>
            </li>
          ))}
        </ol>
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
