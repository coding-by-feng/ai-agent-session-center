// callStatus.ts — the one status line of a desktop voice call (Dec 3 2026), shared by the corner panel
// (DesktopCallPanel) and the session's CALL tab (CallTranscript), so both say the same thing.
import { formatDuration, type CentralState } from '../../../mobile/shell/src/voiceCall';
import type { DesktopCallPhase } from '@/stores/voiceCallStore';

const STATE_WORDS: Record<CentralState, string> = { working: 'Working', needs_you: 'Needs you', idle: 'Idle', offline: 'Offline' };

export interface CallStatusInput {
  phase: DesktopCallPhase;
  muted: boolean;
  /** Dec 8 2026: Pause leads the line, the time still runs (the call stays connected). */
  paused?: boolean;
  /** Dec 27 2026: the line to Google is down and coming back; said instead of the session's state. */
  lineDown?: boolean;
  startedAt: number | null;
  sessionState: CentralState | null;
  now: number;
}

/** "Calling…", "Live · 1:08 · Working", "Muted · 1:08", "Paused · 1:08", "Reconnecting · 1:08", "Call failed" or "Call ended". */
export function callStatusText({ phase, muted, paused = false, lineDown = false, startedAt, sessionState, now }: CallStatusInput): string {
  if (phase === 'starting') return 'Calling…';
  if (phase === 'live') {
    if (lineDown && !paused) return `Reconnecting · ${formatDuration(now - (startedAt ?? now))}`;
    return [paused ? 'Paused' : muted ? 'Muted' : 'Live', formatDuration(now - (startedAt ?? now)), sessionState ? STATE_WORDS[sessionState] : null]
      .filter(Boolean)
      .join(' · ');
  }
  return phase === 'failed' ? 'Call failed' : 'Call ended';
}

/** What decides whether a call shows the session thinking (Dec 9 2026). */
export type CallThinkingInput = Pick<CallStatusInput, 'phase' | 'muted' | 'paused' | 'lineDown' | 'sessionState'>;

/**
 * The called session is working on what was asked, and the call can show it (Dec 9 2026): live, not muted, paused or reconnecting.
 * One rule for the CALL tab's thinking bubble, the pulsing dots and the call's sounds.
 */
export function callThinking({ phase, muted, paused = false, lineDown = false, sessionState }: CallThinkingInput): boolean {
  return phase === 'live' && !muted && !paused && !lineDown && sessionState === 'working';
}

/** The session stopped working with the call still on (idle or needs you), not an end, mute or pause: the "done" chime. */
export function finishedThinking(prev: CallThinkingInput, next: CallThinkingInput): boolean {
  return callThinking(prev) && !callThinking(next) && next.phase === 'live' && !next.muted && !next.paused
    && (next.sessionState === 'idle' || next.sessionState === 'needs_you');
}

/** A line's time as the person's clock shows it, without seconds: "18:21" / "6:21 PM". */
export function callLineTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
