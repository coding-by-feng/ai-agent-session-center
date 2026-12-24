/**
 * useSessionCall — the terminal toolbar's 📞 (Dec 2 2026, phase 2 of session calls): a voice call with the session
 * that owns this terminal, on the computer's own microphone.
 *
 * Offered only where it can work: not on a phone (the app has its own Call this session), only on a page that may use
 * the microphone (pageCanCall), only for a running Claude Code or Codex session (sessionCallBlocker). Lite has no
 * Voice settings, so it shows the button only once this computer has an OpenAI key for calls (`/api/voice/status`).
 * The server makes the real checks.
 *
 * Not while Codex's own voice (`/voice`, 🎙) is on anywhere on this page (Dec 3 2026): both take this Mac's microphone and
 * both speak. The button then stays, dimmed, and `blockedBy` names the session to turn it off in.
 *
 * Several calls (Dec 24 2026): while this session's call is paused, the button resumes it (`paused`; the server pauses
 * the live call) instead of ending it.
 */
import { useCallback, useEffect, useState } from 'react';
import { useSessionStore } from '@/stores/sessionStore';
import { callOfSession, useVoiceCallStore } from '@/stores/voiceCallStore';
import { sessionCallBlocker } from '@/lib/voice/sessionCall';
import { sessionDisplayTitle } from '@/lib/sessionDisplayTitle';
import { pageCanCall } from '@/lib/voice/desktopCall';
import { IS_LITE } from '@/lib/edition';
import { codexVoiceSessionTitle, useAgentVoiceStore } from '@/stores/agentVoiceStore';

let configuredOnce: Promise<boolean> | null = null;

/** Has this computer an OpenAI key for calls? Asked once per page; false when it can't tell. */
function voiceConfigured(): Promise<boolean> {
  configuredOnce ??= fetch('/api/voice/status')
    .then((r) => (r.ok ? r.json() : null))
    .then((body: { data?: { configured?: unknown } } | null) => body?.data?.configured === true)
    .catch(() => false);
  return configuredOnce;
}

/** Tests only. */
export function resetVoiceConfigured(): void {
  configuredOnce = null;
}

export interface SessionCallControls {
  onCall?: () => void;
  active: boolean;
  /** The session whose Codex voice holds the microphone, while it blocks a new call; else null. */
  blockedBy: string | null;
  /** This session's call is paused: the button resumes it. */
  paused: boolean;
}

export function useSessionCall(terminalId: string | null | undefined, isPhone: boolean): SessionCallControls {
  // Primitives only: a selector that built an object would re-render on every store change.
  const sessionId = useSessionStore((st) => {
    if (!terminalId) return null;
    for (const s of st.sessions.values()) if (s.terminalId === terminalId && s.status !== 'ended') return s.sessionId;
    return null;
  });
  const title = useSessionStore((st) => {
    const s = sessionId ? st.sessions.get(sessionId) : undefined;
    return s ? sessionDisplayTitle(s) : '';
  });
  const callable = useSessionStore((st) => {
    const s = sessionId ? st.sessions.get(sessionId) : undefined;
    return !!s && sessionCallBlocker(s) === null;
  });
  const pausedKey = useVoiceCallStore((s) => {
    const call = sessionId ? callOfSession(s.calls, sessionId) : undefined;
    return call && call.phase === 'live' && call.paused ? call.key : null;
  });
  const active = useVoiceCallStore((s) => (s.phase === 'starting' || s.phase === 'live') && s.target?.sessionId === sessionId && !s.paused) && !pausedKey;
  const codexOn = useAgentVoiceStore((s) => s.codexOn);
  const codexTitle = useSessionStore((st) => codexVoiceSessionTitle(codexOn, st.sessions));
  const blockedBy = active ? null : codexTitle;
  const [liteReady, setLiteReady] = useState(false);
  const wanted = !isPhone && callable && pageCanCall();

  useEffect(() => {
    if (!IS_LITE || !wanted) return undefined;
    let live = true;
    void voiceConfigured().then((ok) => { if (live) setLiteReady(ok); });
    return () => { live = false; };
  }, [wanted]);

  const onCall = useCallback(() => {
    if (!sessionId) return;
    const store = useVoiceCallStore.getState();
    if (pausedKey) void store.switchTo(pausedKey);
    else if (active) store.end();
    else if (!blockedBy) void store.start({ sessionId, title });
  }, [active, blockedBy, pausedKey, sessionId, title]);

  const offered = wanted && (!IS_LITE || liteReady);
  return { onCall: offered || active || pausedKey ? onCall : undefined, active, blockedBy: pausedKey ? null : blockedBy, paused: pausedKey !== null };
}
