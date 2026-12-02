// voiceCallStore.ts — the desktop's voice call (Dec 2 2026, phase 2 of session calls): at most one, to one session.
//
// The audio (createCallRtc) and the requests (requestCall / requestEnd / requestProgress) are the phone app's own pure
// modules; this store runs them for a page on the computer and keeps what DesktopCallPanel draws. The WebRTC objects
// live outside the state (they are not data). The server allows one call per computer: starting one here ends any
// other, the phone's included.
import { create } from 'zustand';
import { createCallRtc, browserRtcEnv, RtcError, type CallRtc, type RtcEnv } from '../../mobile/shell/src/voiceRtc';
import {
  addCentralReplies, addTranscript, callEventEffect, requestCall, requestEnd, requestProgress, CALL_MESSAGES,
  type CallTranscriptLine, type CentralState,
} from '../../mobile/shell/src/voiceCall';
import type { HttpRequester } from '../../mobile/shell/src/http';
import { pageLine, pageRequester } from '@/lib/voice/desktopCall';

export type DesktopCallPhase = 'idle' | 'starting' | 'live' | 'ended' | 'failed';

/** How often a live call asks the server for the session's state and replies (the phone's PROGRESS_POLL_MS). */
export const DESKTOP_PROGRESS_POLL_MS = 2_000;

/** Desktop wording where the phone's says "the Mac" or "this phone". */
const DESKTOP_MESSAGES = {
  offline: 'Can’t reach AASC right now.',
  oldServer: 'This AASC has no voice calls yet. Update it.',
  failed: CALL_MESSAGES.failed,
  microphone: 'AASC can’t use the microphone. Allow it for AASC in System Settings → Privacy & Security → Microphone, then try again.',
  dropped: CALL_MESSAGES.dropped,
} as const;

function desktopMessage(phoneMessage: string): string {
  if (phoneMessage === CALL_MESSAGES.offline) return DESKTOP_MESSAGES.offline;
  if (phoneMessage === CALL_MESSAGES.oldMac) return DESKTOP_MESSAGES.oldServer;
  return phoneMessage;
}

export interface CallTarget {
  sessionId: string;
  title: string;
}

interface VoiceCallState {
  phase: DesktopCallPhase;
  target: CallTarget | null;
  callId: string | null;
  message: string | null;
  muted: boolean;
  startedAt: number | null;
  lines: readonly CallTranscriptLine[];
  /** The session's state as the server last said (working, needs you, …); null until the first read. */
  sessionState: CentralState | null;
  start(target: CallTarget): Promise<void>;
  end(): void;
  toggleMute(): void;
  /** Hides the panel of a call that is over. */
  dismiss(): void;
}

/** What the store runs on: replaced in tests, so no test reaches a real microphone, peer or server. */
export interface VoiceCallEnv {
  rtcEnv(): RtcEnv | null;
  http: HttpRequester;
  origin(): string;
  now(): number;
}

let env: VoiceCallEnv = {
  rtcEnv: browserRtcEnv,
  http: pageRequester(),
  origin: () => window.location.origin,
  now: Date.now,
};

/** Tests only. */
export function setVoiceCallEnv(next: VoiceCallEnv): void {
  env = next;
}

let rtc: CallRtc | null = null;
let poll: ReturnType<typeof setTimeout> | null = null;
let seen: readonly number[] = [];
/** Bumped by every start and end, so a slow step of an older call changes nothing. */
let gen = 0;

function stopPoll(): void {
  if (poll) clearTimeout(poll);
  poll = null;
}

function hangUp(): void {
  stopPoll();
  rtc?.close();
  rtc = null;
}

export const useVoiceCallStore = create<VoiceCallState>((set, get) => {
  const fail = (my: number, message: string): void => {
    if (my !== gen) return;
    const { callId } = get();
    hangUp();
    if (callId) void requestEnd(env.http, pageLine(env.origin()), callId);
    set({ phase: 'failed', message, callId: null });
  };

  const schedulePoll = (my: number): void => {
    stopPoll();
    poll = setTimeout(async () => {
      const { callId } = get();
      if (my !== gen || !callId) return;
      const progress = await requestProgress(env.http, pageLine(env.origin()), callId);
      if (my !== gen) return;
      if (progress) {
        const added = addCentralReplies(get().lines, seen, progress.replies);
        seen = added.seen;
        set({ lines: added.lines, sessionState: progress.central?.state ?? null });
      }
      schedulePoll(my);
    }, DESKTOP_PROGRESS_POLL_MS);
  };

  return {
    phase: 'idle',
    target: null,
    callId: null,
    message: null,
    muted: false,
    startedAt: null,
    lines: [],
    sessionState: null,

    async start(target) {
      const before = get();
      if (before.phase === 'starting' || before.phase === 'live') get().end();
      gen += 1;
      const my = gen;
      seen = [];
      set({ phase: 'starting', target, callId: null, message: null, muted: false, startedAt: null, lines: [], sessionState: null });
      const rtcEnv = env.rtcEnv();
      if (!rtcEnv) { fail(my, DESKTOP_MESSAGES.failed); return; }
      const call = createCallRtc(rtcEnv);
      rtc = call;
      call.onEvent((event) => {
        if (my !== gen) return;
        const effect = callEventEffect(event);
        if (effect?.kind === 'transcript') set({ lines: addTranscript(get().lines, effect.role, effect.delta) });
        else if (effect?.kind === 'closed') {
          hangUp();
          set({ phase: 'ended', callId: null, message: effect.reason === 'expired' ? 'The call reached its time limit.' : null });
        }
      });
      call.onDropped(() => fail(my, DESKTOP_MESSAGES.dropped));

      let offer: string;
      try {
        offer = await call.offer();
      } catch (err) {
        fail(my, err instanceof RtcError && err.code === 'microphone' ? DESKTOP_MESSAGES.microphone : DESKTOP_MESSAGES.failed);
        return;
      }
      if (my !== gen) { call.close(); return; }
      const line = pageLine(env.origin());
      const started = await requestCall(env.http, line, offer, target.sessionId);
      if (my !== gen) {
        call.close();
        if (started.ok) void requestEnd(env.http, line, started.callId);
        return;
      }
      if (!started.ok) { fail(my, desktopMessage(started.message)); return; }
      set({ callId: started.callId });
      try {
        await call.answer(started.sdp);
      } catch {
        fail(my, DESKTOP_MESSAGES.failed);
        return;
      }
      if (my !== gen) return;
      set({ phase: 'live', startedAt: env.now() });
      schedulePoll(my);
    },

    end() {
      const { callId, phase } = get();
      gen += 1;
      hangUp();
      if (callId) void requestEnd(env.http, pageLine(env.origin()), callId);
      if (phase === 'starting' || phase === 'live') set({ phase: 'ended', callId: null, message: null });
    },

    toggleMute() {
      const muted = !get().muted;
      rtc?.setMuted(muted);
      set({ muted });
    },

    dismiss() {
      if (get().phase === 'starting' || get().phase === 'live') return;
      set({ phase: 'idle', target: null, message: null, lines: [], sessionState: null });
    },
  };
});
