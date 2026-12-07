/**
 * Drives the agent CLI's own voice feature from the terminal toolbar (see `lib/agentVoice.ts`).
 * `hold` (Claude): start() writes Space now and at key-repeat cadence until stop().
 * `toggle` (Codex): toggle() writes `/voice`, then `/voice stop`, each followed by its own Enter. The Enter is dropped
 * if the terminal changes or Codex asks something first, and no command is typed while it asks.
 * Nobody holds a key, so a hold also ends by itself: `canTalk` turns false (Claude asks something: a Space would
 * answer it), a key is typed in the terminal, the window is hidden (its timers slow down, which reads as releases
 * and types Spaces), or CLAUDE_TALK_MAX_MS pass.
 * Switching terminal or unmounting ends a hold. A toggle is remembered per terminal (agentVoiceStore, Dec 3 2026):
 * back on a Codex still listening, 🎙 shows on and its next click stops it.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  CLAUDE_TALK_KEY,
  CLAUDE_TALK_MAX_MS,
  CLAUDE_TALK_REPEAT_MS,
  CODEX_VOICE_ENTER_MS,
  CODEX_VOICE_START,
  CODEX_VOICE_STOP,
  type AgentVoiceKind,
} from '@/lib/agentVoice';
import { useAgentVoiceStore } from '@/stores/agentVoiceStore';

export interface AgentVoiceControls {
  active: boolean;
  start: () => void;
  stop: () => void;
  toggle: () => void;
}

export function useAgentVoice(
  kind: AgentVoiceKind | null,
  terminalId: string | null,
  sendKeys: (data: string) => void,
  canTalk = true,
): AgentVoiceControls {
  const [holding, setActive] = useState(false);
  const codexOn = useAgentVoiceStore((s) => (terminalId ? s.codexOn[terminalId] === true : false));
  const active = kind === 'toggle' ? codexOn : holding;
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const enterRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The terminal whose `/voice` line waits for its Enter. */
  const pendingRef = useRef<string | null>(null);
  const sendRef = useRef(sendKeys);
  useEffect(() => {
    sendRef.current = sendKeys;
  }, [sendKeys]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const start = useCallback(() => {
    if (kind !== 'hold' || !canTalk || timerRef.current !== null) return;
    sendRef.current(CLAUDE_TALK_KEY);
    timerRef.current = setInterval(() => sendRef.current(CLAUDE_TALK_KEY), CLAUDE_TALK_REPEAT_MS);
    setActive(true);
  }, [kind, canTalk]);

  const stop = useCallback(() => {
    if (timerRef.current === null) return;
    clearTimer();
    setActive(false);
  }, [clearTimer]);

  // A layout effect, so no interval tick lands between Claude's question and the stop.
  useLayoutEffect(() => {
    if (kind !== 'hold' || !canTalk) return;
    return () => {
      if (timerRef.current === null) return;
      clearTimer();
      setActive(false);
    };
  }, [kind, canTalk, clearTimer]);

  useEffect(() => {
    if (kind !== 'hold' || !active) return;
    const onKey = (e: KeyboardEvent) => {
      const inTerminal = e.target instanceof Element && e.target.closest('.xterm') !== null;
      if (inTerminal && !e.metaKey && !['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) stop();
    };
    const onHide = () => { if (document.hidden) stop(); };
    const limit = setTimeout(stop, CLAUDE_TALK_MAX_MS);
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      clearTimeout(limit);
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, [kind, active, stop]);

  const toggle = useCallback(() => {
    if (kind !== 'toggle' || !canTalk || !terminalId || enterRef.current !== null) return;
    const voice = useAgentVoiceStore.getState();
    const on = voice.codexOn[terminalId] === true;
    sendRef.current(on ? CODEX_VOICE_STOP : CODEX_VOICE_START);
    pendingRef.current = terminalId;
    enterRef.current = setTimeout(() => {
      enterRef.current = null;
      pendingRef.current = null;
      sendRef.current('\r');
    }, CODEX_VOICE_ENTER_MS);
    voice.setCodexOn(terminalId, !on);
  }, [kind, canTalk, terminalId]);

  useLayoutEffect(() => {
    if (kind !== 'toggle' || !canTalk) return;
    return () => {
      if (enterRef.current === null) return;
      clearTimeout(enterRef.current);
      enterRef.current = null;
      // The command never ran: that terminal goes back to the state before the click.
      const id = pendingRef.current;
      pendingRef.current = null;
      if (id) {
        const voice = useAgentVoiceStore.getState();
        voice.setCodexOn(id, voice.codexOn[id] !== true);
      }
    };
  }, [kind, canTalk, terminalId]);

  // A new terminal (or CLI) ends a hold; never keep writing into one we left.
  useEffect(() => {
    return () => {
      clearTimer();
      setActive(false);
    };
  }, [terminalId, kind, clearTimer]);

  return { active, start, stop, toggle };
}
