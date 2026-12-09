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
  startedAt: number | null;
  sessionState: CentralState | null;
  now: number;
}

/** "Calling…", "Live · 1:08 · Working", "Muted · 1:08", "Paused · 1:08", "Call failed" or "Call ended". */
export function callStatusText({ phase, muted, paused = false, startedAt, sessionState, now }: CallStatusInput): string {
  if (phase === 'starting') return 'Calling…';
  if (phase === 'live') {
    return [paused ? 'Paused' : muted ? 'Muted' : 'Live', formatDuration(now - (startedAt ?? now)), sessionState ? STATE_WORDS[sessionState] : null]
      .filter(Boolean)
      .join(' · ');
  }
  return phase === 'failed' ? 'Call failed' : 'Call ended';
}

/** A line's time as the person's clock shows it, without seconds: "18:21" / "6:21 PM". */
export function callLineTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
