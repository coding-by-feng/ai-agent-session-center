// useSessionCallView — one session's desktop call, for its CALL tab (Dec 24 2026, several calls): that call's own lines,
// mute, pause and timer, never another call's. Falls back to the store's flat fields (the current call) when they name
// this session, which is the same call whenever the store made it.
import { useShallow } from 'zustand/react/shallow';
import { callOfSession, useVoiceCallStore, type CallTarget, type DesktopCallLine, type DesktopCallPhase } from '@/stores/voiceCallStore';
import type { CentralState } from '../../mobile/shell/src/voiceCall';

export interface SessionCallView {
  /** The call's key in the store; null when only the flat fields describe it. */
  key: string | null;
  phase: DesktopCallPhase;
  target: CallTarget | null;
  lines: readonly DesktopCallLine[];
  muted: boolean;
  paused: boolean;
  lineDown: boolean;
  unsent: string;
  startedAt: number | null;
  sessionState: CentralState | null;
  /** It is the store's current call (the corner panel's, which takes ＋ Add). */
  isCurrent: boolean;
}

const NONE: SessionCallView = {
  key: null, phase: 'idle', target: null, lines: [], muted: false, paused: false, lineDown: false, unsent: '', startedAt: null, sessionState: null, isCurrent: false,
};

/** `sessionId` omitted: the current call (an older caller that shows whatever call is on). */
export function useSessionCallView(sessionId?: string | null): SessionCallView {
  return useVoiceCallStore(useShallow((s): SessionCallView => {
    const call = sessionId ? callOfSession(s.calls, sessionId) : s.currentKey ? s.calls[s.currentKey] : undefined;
    if (call) {
      const { key, phase, target, lines, muted, paused, lineDown = false, unsent = '', startedAt, sessionState } = call;
      return { key, phase, target, lines, muted, paused, lineDown, unsent, startedAt, sessionState, isCurrent: s.currentKey === key };
    }
    if (s.phase === 'idle' || (sessionId && s.target?.sessionId !== sessionId)) return NONE;
    return {
      key: null, phase: s.phase, target: s.target, lines: s.lines, muted: s.muted, paused: s.paused, lineDown: s.lineDown, unsent: s.unsent, startedAt: s.startedAt,
      sessionState: s.sessionState, isCurrent: true,
    };
  }));
}

/** Does this session have a call here (open, or ended with its transcript kept)? Its CALL tab shows it. */
export function useSessionHasCall(sessionId: string | null | undefined): boolean {
  return useVoiceCallStore((s) => {
    if (!sessionId) return false;
    if (callOfSession(s.calls, sessionId)) return true;
    return s.phase !== 'idle' && s.target?.sessionId === sessionId;
  });
}
