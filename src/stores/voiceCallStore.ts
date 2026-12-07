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
import { useAgentVoiceStore } from '@/stores/agentVoiceStore';

/** Shown when a call is asked for while Codex voice holds the microphone. */
export const CODEX_VOICE_ON_MESSAGE = "Codex voice is on. Turn it off with 🎙 to start a call.";

export type DesktopCallPhase = 'idle' | 'starting' | 'live' | 'ended' | 'failed';

/** How often a live call asks the server for the session's state and replies (the phone's PROGRESS_POLL_MS). */
export const DESKTOP_PROGRESS_POLL_MS = 2_000;

/** Lines a desktop call keeps: the CALL tab shows the whole call (Dec 3 2026), the phone's screen only its last 40. */
export const DESKTOP_TRANSCRIPT_LINES = 400;

/** A transcript line with the time it began (ms), for the CALL tab's bubbles. Stamped here, on the desktop only. */
export type DesktopCallLine = CallTranscriptLine & { at: number };

/**
 * Carries each line's time over from `prev` to `next`: a line kept as is, or the last line grown by a delta, keeps its
 * time; a new line gets `now`. The shared helpers (addTranscript, addCentralReplies) know nothing of `at`.
 */
export function stampLines(prev: readonly DesktopCallLine[], next: readonly CallTranscriptLine[], now: number): DesktopCallLine[] {
  const last = prev[prev.length - 1];
  return next.map((line) => {
    const kept = prev.find((p) => p === line);
    if (kept) return kept;
    if (last && line.role === last.role && line.text.startsWith(last.text) && next[next.length - 1] === line) {
      return { ...line, at: last.at };
    }
    return { ...line, at: now };
  });
}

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
  lines: readonly DesktopCallLine[];
  /** True while a CALL tab shows this call's transcript, so the corner panel doesn't repeat it. */
  transcriptShown: boolean;
  /** The corner panel is folded into its bot button (Dec 3 2026). Every new call, end and failure opens it again. */
  minimized: boolean;
  /** The session's state as the server last said (working, needs you, …); null until the first read. */
  sessionState: CentralState | null;
  start(target: CallTarget): Promise<void>;
  end(): void;
  toggleMute(): void;
  /** Hides the panel of a call that is over. */
  dismiss(): void;
  setTranscriptShown(shown: boolean): void;
  setMinimized(minimized: boolean): void;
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
    set({ phase: 'failed', message, callId: null, minimized: false });
  };

  const schedulePoll = (my: number): void => {
    stopPoll();
    poll = setTimeout(async () => {
      const { callId } = get();
      if (my !== gen || !callId) return;
      const progress = await requestProgress(env.http, pageLine(env.origin()), callId);
      if (my !== gen) return;
      if (progress) {
        const added = addCentralReplies(get().lines, seen, progress.replies, DESKTOP_TRANSCRIPT_LINES);
        seen = added.seen;
        set({ lines: stampLines(get().lines, added.lines, env.now()), sessionState: progress.central?.state ?? null });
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
    transcriptShown: false,
    minimized: false,
    sessionState: null,

    async start(target) {
      // One microphone: never while Codex's own voice is on (agentVoiceStore). The 📞 button is dimmed then too.
      if (Object.keys(useAgentVoiceStore.getState().codexOn).length > 0) {
        set({ phase: 'failed', target, callId: null, message: CODEX_VOICE_ON_MESSAGE, minimized: false });
        return;
      }
      const before = get();
      if (before.phase === 'starting' || before.phase === 'live') get().end();
      gen += 1;
      const my = gen;
      seen = [];
      set({ phase: 'starting', target, callId: null, message: null, muted: false, startedAt: null, lines: [], sessionState: null, minimized: false });
      const rtcEnv = env.rtcEnv();
      if (!rtcEnv) { fail(my, DESKTOP_MESSAGES.failed); return; }
      const call = createCallRtc(rtcEnv);
      rtc = call;
      call.onEvent((event) => {
        if (my !== gen) return;
        const effect = callEventEffect(event);
        if (effect?.kind === 'transcript') {
          set({ lines: stampLines(get().lines, addTranscript(get().lines, effect.role, effect.delta, DESKTOP_TRANSCRIPT_LINES), env.now()) });
        } else if (effect?.kind === 'closed') {
          hangUp();
          set({ phase: 'ended', callId: null, message: effect.reason === 'expired' ? 'The call reached its time limit.' : null, minimized: false });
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
      if (phase === 'starting' || phase === 'live') set({ phase: 'ended', callId: null, message: null, minimized: false });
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

    setMinimized(minimized) {
      if (get().minimized !== minimized) set({ minimized });
    },

    setTranscriptShown(shown) {
      if (get().transcriptShown !== shown) set({ transcriptShown: shown });
    },
  };
});
