// useCallThinkingSound — a desktop voice call's sounds while the called session works (Dec 9 2026).
//
//   working ─▶ a soft "tick-tock" every CALL_TICK_MS, skipped while anyone spoke in the last CALL_TICK_QUIET_MS
//              (the mic would hear it over the voices)
//   working ─▶ idle / needs you, call still on: one "done" chime
//   end, mute, pause, 🔔 off: silence at once, no chime
//
// Mounted once, by DesktopCallPanel (it exists for every call). The rule is callThinking (callStatus.ts).
import { useEffect, useRef } from 'react';
import { useVoiceCallStore } from '@/stores/voiceCallStore';
import { useCallSoundsStore } from '@/stores/callSoundsStore';
import { callThinking, finishedThinking, type CallThinkingInput } from '@/lib/voice/callStatus';
import { soundEngine, type CallCueName } from '@/lib/soundEngine';

export const CALL_TICK_MS = 4_000;
export const CALL_TICK_QUIET_MS = 2_000;

/** Replaced in tests. */
export interface CallSoundEnv {
  play(name: CallCueName): void;
  now(): number;
}

const defaultEnv: CallSoundEnv = {
  play: (name) => {
    try {
      soundEngine.playCallCue(name);
    } catch {
      // No Web Audio here (a test page, a locked-down browser): the call stays silent, the dots still show.
    }
  },
  now: () => Date.now(),
};

export function useCallThinkingSound(env: CallSoundEnv = defaultEnv): void {
  const phase = useVoiceCallStore((s) => s.phase);
  const muted = useVoiceCallStore((s) => s.muted);
  const paused = useVoiceCallStore((s) => s.paused);
  const lineDown = useVoiceCallStore((s) => s.lineDown);
  const sessionState = useVoiceCallStore((s) => s.sessionState);
  const lines = useVoiceCallStore((s) => s.lines);
  const soundsOn = useCallSoundsStore((s) => s.on);
  const envRef = useRef(env);
  const lastSpoke = useRef(0);
  const prev = useRef<CallThinkingInput>({ phase, muted, paused, lineDown, sessionState });

  useEffect(() => { envRef.current = env; }, [env]);

  // Any new or longer line counts as someone speaking.
  const last = lines[lines.length - 1];
  const tail = `${lines.length}:${last?.text.length ?? 0}`;
  useEffect(() => { lastSpoke.current = envRef.current.now(); }, [tail]);

  const thinking = callThinking({ phase, muted, paused, lineDown, sessionState });

  // The "done" chime, on the edge out of working.
  useEffect(() => {
    const next = { phase, muted, paused, lineDown, sessionState };
    if (soundsOn && finishedThinking(prev.current, next)) envRef.current.play('doneChime');
    prev.current = next;
  }, [phase, muted, paused, lineDown, sessionState, soundsOn]);

  // The tick loop while working.
  useEffect(() => {
    if (!thinking || !soundsOn) return undefined;
    const t = setInterval(() => {
      if (envRef.current.now() - lastSpoke.current < CALL_TICK_QUIET_MS) return;
      envRef.current.play('thinkTick');
    }, CALL_TICK_MS);
    return () => clearInterval(t);
  }, [thinking, soundsOn]);
}
